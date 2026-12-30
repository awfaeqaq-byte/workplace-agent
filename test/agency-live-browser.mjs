// npm run build && node test/agency-live-browser.mjs
// Exercise a real team workspace, with isolated DB, fixed model and no real delivery.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempDisposable,mkdir} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as wait} from 'node:timers/promises'
import {chromium} from 'playwright'

await using temp=await mkdtempDisposable(join(tmpdir(),'nexus-agency-e2e-'))
for(const key of Object.keys(process.env))if(key.startsWith('NEXUS_')&&key!=='NEXUS_UI_DIR')delete process.env[key]
process.env.NEXUS_UI_DIR??='dist'
Object.assign(process.env,{NEXUS_DATA_DIR:temp.path,NEXUS_PRIVATE_LOG:'1',NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LIVE_MODEL:'0'})
const {openCluster,localRoot}=await import('../server/postgres.ts')
const {initSchema}=await import('../server/store.ts')
const {createApi}=await import('../server/api.ts')
assert.equal(localRoot,temp.path)
const db=await openCluster()
assert.equal(db.reused,false)
let app,browser,base,page
const errors=[],external=[],traces=[],requests=[]
const title='核实在途凭证'
const question='请问编号 R-405 的入账凭证是否已齐？'
const duty='今天先核对本批收款，必要时向财务核实。'
let evidence='R-405'
const choices=[
  {op:'read_source'},
  {op:'prepare_handoff',question},
  {op:'deliver',body:'R-405 的入账凭证尚待核实，财务有答复，请在协作页查看。',outcome:'partial'},
]
const model=Object.assign(async (messages,_signal,schema)=>{
  requests.push(messages)
  if(schema?.properties?.verdict)return JSON.stringify({facts:['已核对'],recalculated:{},checks:[{finding:'符合',status:'supported'}],verdict:'accept'})
  const action=choices.shift()
  assert.ok(action,'模型请求超过预期')
  return JSON.stringify({criteria:['核实凭证并交付'],pending:[],basis:['read_source','sleep'].includes(action.op)?[]:[{event:2,quote:evidence}],
    expected:'得到当前可核实结果',action})
},{title:'本次浏览器验收模型',profile:'browser'})
async function client(){
  const context=await browser.newContext({locale:'zh-CN',permissions:[],serviceWorkers:'block',viewport:{width:1280,height:900}})
  await context.route('**/*',route=>{
    if(new URL(route.request().url()).origin===base)return route.continue()
    external.push(route.request().resourceType())
    return route.abort()
  })
  let rev=1
  const api=async(path,data,status=200)=>{
    const r=await context.request.fetch(base+'/v1/'+path,{method:data?'POST':'GET',data,maxRedirects:0,
      headers:{'x-session-revision':String(rev)}})
    assert.equal(r.status(),status,path+' '+(data?.op??'读取'))
    const result=await r.json()
    if(path==='session')rev=result.rev
    return result
  }
  const login=async cmd=>{await api('team',cmd);return api('session')}
  await api('session')
  return {api,login,context}
}
async function inspect(name,root){
  await root.scrollIntoViewIfNeeded()
  const size=await page.evaluate(()=>({w:document.documentElement.scrollWidth,screen:window.innerWidth}))
  assert.ok(size.w<=size.screen+1,name+' 整页横向溢出')
  const overflow=await root.evaluate(el=>[...el.querySelectorAll('button,select,textarea,p,h2,strong')].filter(x=>x.clientWidth&&x.scrollWidth>x.clientWidth+2).map(x=>x.tagName))
  assert.deepEqual(overflow,[],name+' 控件横向溢出')
  if(process.argv.includes('--snapshots')){
    await mkdir('.local/agency-snapshots',{recursive:true})
    await root.screenshot({path:'.local/agency-snapshots/'+name+'.png'})
  }
}
try{
  await initSchema(db.pool)
  app=await createApi(db.pool,0,undefined,undefined,undefined,{model,onTrace:t=>traces.push(t)})
  base=await app.listen({host:'127.0.0.1',port:0})
  browser=await chromium.launch({channel:'chrome'}).catch(()=>chromium.launch())
  const owner=await client(),finance=await client()
  await owner.login({op:'create',actor:'lin',name:'助理验收',label:'经办设备'})
  const invite=await owner.api('team',{op:'invite',actor:'finance'})
  const peer=await finance.login({op:'join',code:invite.code,label:'财务电脑'})
  await owner.api('sales',undefined,404)
  const text='我喜欢回答先给结论再解释'
  let inbox=await owner.api('companion')
  inbox=await owner.api('companion',{op:'add',rev:inbox.rev,text})
  inbox=await owner.api('companion',{op:'save',rev:inbox.rev,id:inbox.addedId,text,expiresAt:new Date(Date.now()+3600000).toISOString()})
  await owner.api('companion',{op:'configure',rev:inbox.rev,settings:{...inbox.settings,recall:true}})
  assert.equal((await finance.api('agency')).presentation,undefined)
  await owner.api('live',{op:'create',input:{goal:title,notes:'收款记录 R-405，内部金额 6301。',
    query:'',urls:[],everyMinutes:60}})
  for(let i=0;i<50;i++){
    if((await owner.api('live')).jobs[0].status==='active')break
    await wait(150)
  }
  assert.equal((await owner.api('agency/sources')).sources.length,1)
  page=await owner.context.newPage()
  page.on('pageerror',err=>errors.push(err.message))
  page.setDefaultTimeout(45000)
  await page.goto(base+'/#/assistant')
  await page.getByRole('textbox',{name:'给管家发消息'}).fill(duty)
  await page.getByRole('button',{name:'用已有职责办理'}).click()
  await page.getByRole('dialog').getByRole('button',{name:title}).click()
  const scope=page.getByRole('region',{name:'交给个人助理'})
  await scope.getByText('本次浏览器验收模型',{exact:false}).waitFor()
  assert.equal(await scope.getByRole('textbox',{name:'助理委托目标'}).inputValue(),duty)
  const confirm=scope.getByRole('button',{name:'确认委托'})
  assert.equal(await confirm.isDisabled(),true)
  const consent=scope.getByRole('checkbox',{name:/我有权使用/})
  const style=scope.getByRole('checkbox',{name:/本次允许模型参考/})
  assert.equal(await style.isChecked(),false)
  await consent.check()
  await style.check()
  assert.equal(await consent.isChecked(),false,'个人偏好改变须重新确认')
  await scope.getByText(/本次另向模型提供「先给结论」/).waitFor()
  assert.doesNotMatch(await scope.innerText(),/再解释/)
  await page.setViewportSize({width:340,height:780})
  await inspect('preference-mobile',scope)
  await page.setViewportSize({width:1280,height:900})
  await consent.check()
  await scope.getByRole('combobox').selectOption('finance')
  assert.equal(await style.count(),0)
  assert.equal(await consent.isChecked(),false,'接收方变化必须重新确认')
  assert.equal(requests.length,0)
  await scope.getByRole('checkbox',{name:/前台活动区间/}).check()
  await consent.check()
  await inspect('grant',scope)
  await confirm.click()
  const task=page.getByRole('region',{name:'个人助理委托'})
  await task.getByText(question,{exact:true}).waitFor()
  await task.scrollIntoViewIfNeeded()
  await wait(550)
  await page.goto(base+'/#/today')
  const home=page.getByRole('region',{name:'个人助理事项'})
  await home.getByText('1 项需要你决定').waitFor()
  for(let i=0;i<10&&!(await owner.api('agency')).attention.byKind.decision;i++)await wait(100)
  assert.ok((await owner.api('agency')).attention.byKind.decision>0,'已同意的前台决定面板计时进入汇总')
  await home.getByRole('link').click()
  await task.getByRole('button',{name:'核对发送预览'}).click()
  const send=task.getByRole('button',{name:'确认本次发送'})
  await send.waitFor()
  assert.equal((await finance.api('live/handoffs')).tickets.length,0)
  assert.equal((await finance.api('agency')).tasks.length,0)
  const {snapshotTeams}=await import('../server/team/snapshot.ts')
  assert.equal((await snapshotTeams(db.pool)).data.live_handoffs.length,0,'未发送的问题不得出现在团队快照')
  for(const width of [1280,390,340]){
    await page.setViewportSize({width,height:860})
    await inspect('preview-'+width,task)
  }
  await send.click()
  await task.getByText(/本人已确认发送/).waitFor()
  let item=(await finance.api('live/handoffs')).tickets[0]
  assert.equal((await snapshotTeams(db.pool)).data.live_handoffs.length,1,'保留已发送的核查记录')
  assert.equal(item.question,question)
  assert.equal(item.excerpt,'')
  assert.doesNotMatch(JSON.stringify(item),/6301/)
  item=(await finance.api('live/handoffs',{op:'accept',id:item.id,rev:item.rev})).tickets[0]
  await finance.api('live/handoffs',{op:'reply',id:item.id,rev:item.rev,confirmed:true,reply:'财务专属答复 9916。'})
  await task.getByText(/已核实部分与缺口/).waitFor()
  await task.getByText('核查依据与交付回执').click()
  assert.doesNotMatch(JSON.stringify(requests),/9916/)
  assert.deepEqual(traces.map(t=>t.operation),['read_source','prepare_handoff','deliver'])
  assert.equal((await owner.api('agency')).tasks[0].handoff.status,'answered')
  await inspect('result-mobile',task)
  await task.getByRole('button',{name:'停止并清除委托'}).click()
  await page.getByRole('dialog').getByRole('button',{name:'停止并清除'}).click()
  await task.waitFor({state:'hidden'})
  assert.equal((await owner.api('agency')).tasks.length,0)
  assert.equal((await owner.api('agency')).attention.activeMs,0)
  // Retiring the only receiving device after preview must make a previously
  // acknowledged role choice unusable, including a replay from an old tab.
  const source=(await owner.api('agency/sources')).sources[0]
  const id=randomUUID()
  choices.push({op:'read_source'},{op:'prepare_handoff',question})
  await owner.api('agency',{op:'start',id,job:source.job,revision:source.revision,profile:'browser',
    goal:duty,recipient:'finance',dueAt:new Date(Date.now()+3600_000).toISOString(),
    updates:false,measure:false,confirmed:true})
  for(let i=0;i<60&&(await owner.api('agency')).tasks[0]?.status!=='decision';i++)await wait(150)
  const second=(await owner.api('agency')).tasks[0]
  assert.equal(second.status,'decision')
  const card=(await owner.api('agency',{op:'preview',id,rev:second.rev})).tasks[0]
  assert.ok(card.preview)
  await owner.api('team',{op:'revoke',id:peer.team.device})
  await owner.api('agency',{op:'send',id,rev:card.rev,preview:card.preview.id,confirmed:true},409)
  const hidden=(await owner.api('agency')).tasks[0]
  assert.equal(hidden.preview,undefined)
  await owner.api('agency',{op:'cancel',id,rev:hidden.rev})
  assert.equal((await db.pool.query('SELECT 1 FROM live_handoffs WHERE agency_preview=$1',[id])).rowCount,0)

  // The owner opts in twice. File updates do not imply permission to retain
  // the answer or decide that a particular sentence is an ongoing rule.
  const name='批次记录.txt'
  const original=(await owner.api('studio/files',{op:'new',name,text:'第一批 P-614，尚待确认。'})).file
  const goal='核对批次的登记顺序'
  await owner.api('live',{op:'create',input:{goal,notes:'',query:'',urls:[],everyMinutes:60,
    workFile:{name,version:original.version,confirmed:true},onFileChange:true}})
  const find=async()=>(await owner.api('agency/sources')).sources.find(s=>s.title===goal)
  for(let i=0;i<60&&!await find();i++)await wait(150)
  const fileJob=await find()
  assert.ok(fileJob,'已批准并核对的新文件应出现')
  await page.goto(base+'/#/live?job='+fileJob.job)
  await scope.getByRole('button',{name:/交给个人助理/}).click()
  await scope.getByRole('checkbox',{name:/后续更新/}).check()
  await consent.check()
  evidence='P-614'
  choices.push({op:'read_source'},{op:'ask',question:'第一批按什么口径整理？'},{op:'sleep'})
  await confirm.click()
  await task.getByText('第一批按什么口径整理？').waitFor()
  const answer=task.getByRole('textbox',{name:'补充核查口径'})
  const mode=task.getByRole('combobox',{name:/后续版本/})
  const ruleInput=task.getByRole('textbox',{name:'跨版核对口径'})
  const remember=task.getByRole('checkbox',{name:/同意模型在本次委托/})
  const submit=task.getByRole('button',{name:'确认将答复交给模型核对'})
  assert.equal(await mode.inputValue(),'version')
  assert.equal(await ruleInput.count(),0)
  await answer.fill('本版补充信息 E-372。')
  await mode.selectOption('replace')
  assert.equal(await ruleInput.inputValue(),'')
  await ruleInput.fill('按行号排序。')
  assert.equal(await submit.isDisabled(),true)
  await remember.check()
  await ruleInput.fill('按登记日期排序。')
  assert.equal(await remember.isChecked(),false)
  await remember.check()
  await inspect('rule-confirm-mobile',task)
  await submit.click()
  const shown=task.getByRole('region',{name:'当前跨版核对口径'})
  await shown.getByText('按登记日期排序。').waitFor()
  await task.getByText('等待复查',{exact:true}).waitFor()
  assert.equal(await find(),undefined,'已办理的文件不应再次作为新委托候选')
  const prior=requests.length
  evidence='P-928'
  choices.push({op:'read_source'},{op:'ask',question:'第二批是否变更整理方式？'})
  await owner.api('studio/files',{op:'edit',name,version:original.version,confirmed:true,text:'第二批 P-928，已核实。'})
  await task.getByText('第二批是否变更整理方式？').waitFor({timeout:45000})
  await shown.getByText('按登记日期排序。').waitFor()
  assert.match(JSON.stringify(requests.slice(prior)),/按登记日期排序/)
  assert.doesNotMatch(JSON.stringify(requests.slice(prior)),/P-614|E-372/)
  await answer.fill('新口径从本版生效。')
  await mode.selectOption('replace')
  await ruleInput.fill('按验收日期排序。')
  await remember.check()
  choices.push({op:'read_source'},{op:'sleep'})
  await submit.click()
  await shown.getByText('按验收日期排序。').waitFor()
  await task.getByText('等待复查',{exact:true}).waitFor()
  assert.doesNotMatch(JSON.stringify(requests.at(-1)),/按登记日期排序/)
  await inspect('rule-scope-mobile',task)
  const cursor=requests.length
  choices.push({op:'read_source'},{op:'deliver',body:'P-928 已核实。',outcome:'complete'})
  await shown.getByRole('button',{name:'撤回口径并重新核对'}).click()
  await page.getByRole('dialog').getByRole('button',{name:'撤回并重新核对'}).click()
  await task.getByText('P-928 已核实。').waitFor()
  assert.equal(await shown.count(),0)
  assert.doesNotMatch(JSON.stringify(requests.slice(cursor)),/按验收日期排序|按登记日期排序|ownerRule/)
  assert.equal(choices.length,0)
  assert.doesNotMatch(JSON.stringify(requests),/先给结论|再解释/)
  assert.deepEqual(errors,[])
  assert.deepEqual(external,[])
  console.log('已检查私人对话、资料授权、前台计时、今日决策、跨岗确认、回复隔离、本人交付、清除、接收方撤权及口径跨版确认、替换和撤回。未访问站外页面。')
}catch(e){
  if(page)console.error((await page.locator('body').innerText().catch(()=>'' )).slice(-1200))
  throw e
}finally{
  await browser?.close()
  await app?.close()
  await db.stop()
}
