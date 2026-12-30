// npm run build && node test/team-handoff-browser.mjs
// Exercise the deployed UI, direct API and role revocation against disposable data only.
import assert from 'node:assert/strict'
import {mkdtempDisposable} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as wait} from 'node:timers/promises'
import {chromium} from 'playwright'
import {checkHandoffFlow} from './handoff-flow.mjs'
import {checkHandoffBasis} from './handoff-basis.mjs'
import {crossDeadline} from './fixtures/live-deadline.ts'

await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-team-handoff-'))
for(const key of Object.keys(process.env))if(key.startsWith('NEXUS_')&&key!=='NEXUS_UI_DIR')delete process.env[key]
process.env.NEXUS_UI_DIR??='dist'
Object.assign(process.env,{NEXUS_DATA_DIR:dir.path,NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LIVE_MODEL:'0'})
const {openCluster,localRoot}=await import('../server/postgres.ts')
const {initSchema}=await import('../server/store.ts')
const {createApi}=await import('../server/api.ts')
assert.equal(localRoot,dir.path)
const db=await openCluster()
assert.equal(db.reused,false)
let app,browser,base
const errors=[],external=[]
async function client(){
  const context=await browser.newContext({locale:'zh-CN',permissions:[],serviceWorkers:'block',viewport:{width:390,height:840}})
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
  const handoff=(cmd,status)=>api('live/handoffs',cmd,status)
  const guests=(cmd,status)=>api('meetings/guests',cmd,status)
  await api('session')
  return {api,login,handoff,guests,context}
}
const send=preview=>({op:'send',id:preview.id,rev:preview.rev,confirmed:true})
try{
  await initSchema(db.pool)
  app=await createApi(db.pool,0)
  base=await app.listen({host:'127.0.0.1',port:0})
  assert.notEqual(new URL(base).port,'4321')
  browser=await chromium.launch({channel:'chrome'}).catch(()=>chromium.launch())
  const a=await client(),b=await client(),spare=await client(),outside=await client()
  await outside.login({op:'create',actor:'legal',name:'相邻团队',label:'另一组织法务'})
  const owner=await a.login({op:'create',actor:'lin',name:'岗位协作校验',label:'销售电脑'})
  const input={goal:'跟进采购条款',notes:'仅供销售核实。合同编号 HT-92',urls:[],query:'',everyMinutes:1440}
  await a.api('live',{op:'create',input})
  let job
  for(let i=0;i<120;i++){
    job=(await a.api('live')).jobs[0]
    if(job?.status==='active')break
    await wait(100)
  }
  assert.equal(job?.status,'active')
  const question='请核实第一批合同约定的处置时限。'
  const preview=recipient=>({op:'preview',job:job.id,revision:job.rev,recipient,hours:24,question,excerpt:'合同编号 HT-92'})
  const {room}=await a.api('meetings',{op:'invite',grant:{auto:false,share:true,consent:true}})
  await a.api('meetings',{op:'caption',id:room.id,rev:room.rev,eventId:crypto.randomUUID(),text:'销售：请核对附件。'})
  const {stage}=await a.guests()
  const offer=role=>({op:'offer',request:crypto.randomUUID(),id:stage.id,rev:stage.rev,role,minutes:5,lines:[stage.lines[0].id],confirmed:true})
  const empty=async()=>{
    assert.deepEqual((await a.handoff()).recipients,[])
    assert.deepEqual((await a.guests()).roles,[])
    await a.handoff(preview('legal'),422)
    await a.guests(offer('legal'),422)
  }
  await empty()
  for(const role of ['director','lin','guest']){
    await a.handoff(preview(role),422)
    await a.guests(offer(role),422)
  }
  const grant=await a.api('team',{op:'invite',actor:'legal'})
  await empty()
  assert.equal((await a.api('today')).counts.waiting,0)
  assert.equal((await db.pool.query('SELECT id FROM live_handoffs')).rowCount,0)
  const page=await a.context.newPage()
  page.setDefaultTimeout(14000)
  page.on('pageerror',e=>errors.push(e.message))
  await page.goto(base+'/#/handoff?job='+job.id)
  const select=page.getByLabel('接收岗位',{exact:true})
  const button=name=>page.getByRole('button',{name,exact:true})
  await select.waitFor()
  assert.ok(await select.isDisabled())
  assert.deepEqual(await select.locator('option').allTextContents(),['暂无可接收岗位'])
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
  console.log('PASS 其他团队同岗、未建岗、仅有邀请码、演示员和自己均无法接收，空选择器禁用，未留工单')
  const legal=await b.login({op:'join',label:'法务主机',code:grant.code})
  const pair=await b.api('team',{op:'pair'})
  const other=await spare.login({op:'join',label:'法务第二设备',code:pair.code})
  const tab=await spare.context.newPage()
  await tab.goto(base+'/#/handoff')
  await tab.getByText('暂无待查阅的工单').waitFor()
  await tab.close()
  assert.equal(spare.context.pages().length,0)
  assert.deepEqual((await a.handoff()).recipients,['legal'])
  assert.deepEqual((await a.guests()).roles,['legal'])
  await button('刷新').click()
  await select.selectOption('legal')
  assert.deepEqual(await select.locator('option').allTextContents(),['请选择','法务经办人'])
  const ready=async()=>{
    await select.selectOption('legal')
    await page.getByLabel('要请对方核实什么？').fill(question)
    const hook=page.waitForResponse(r=>r.url()===base+'/v1/live/handoffs'&&r.request().method()==='POST')
    await button('预览对方可见内容').click()
    const result=await hook
    assert.equal(result.status(),200)
    await button('确认发送').waitFor()
    return (await result.json()).preview
  }
  const closing=await ready()
  const rejected=await crossDeadline(db.pool,['preview',closing.id],['ticket',closing.id],async lock=>{
    await lock()
    const posted=page.waitForResponse(r=>r.url()===base+'/v1/live/handoffs'&&r.request().method()==='POST')
    await button('确认发送').click()
    return (await posted).status()
  })
  assert.equal(rejected,404)
  await page.getByRole('alert').filter({hasText:'记录已过期'}).waitFor()
  assert.deepEqual((await spare.handoff()).tickets,[])
  await button('刷新').click()
  await select.waitFor()
  assert.equal(await button('确认发送').count(),0)
  assert.equal(await page.getByLabel('关联我的职责').inputValue(),job.id)
  assert.equal(await select.inputValue(),'')
  console.log('PASS 等锁期间预览到期，旧确认没有发给对方。刷新只保留原职责，需要重新选择岗位并预览')
  const first=await ready()
  await a.api('team',{op:'revoke',id:legal.team.device})
  assert.deepEqual((await a.handoff()).recipients,['legal'])
  assert.deepEqual((await a.guests()).roles,['legal'])
  await button('确认发送').click()
  await page.getByText('待受理',{exact:true}).waitFor()
  const incoming=await spare.handoff()
  assert.equal(incoming.tickets.length,1)
  assert.equal(incoming.tickets[0].id,first.id)
  assert.equal(incoming.tickets[0].question,question)
  assert.ok(!JSON.stringify(incoming).includes('仅供销售核实'))
  assert.deepEqual((await outside.handoff()).tickets,[])
  await b.handoff(undefined,401)
  console.log('PASS 同岗两台设备只显示一个岗位，撤销一台后可向关闭网页的另一台投递')
  const stale=await ready()
  await a.api('team',{op:'revoke',id:other.team.device})
  await a.handoff(send(stale),409)
  await empty()
  await select.waitFor()
  assert.ok(await select.isDisabled())
  assert.equal(await button('确认发送').count(),0)
  assert.equal((await a.handoff()).tickets.length,1)
  assert.equal((await a.api('today')).counts.waiting,1)
  console.log('PASS 撤销最后一台设备后旧预览被拒，页面自动回到空选项，没有新增待受理委托')
  const restored=await client()
  const restore=await a.api('team',{op:'invite',actor:'legal',restore:true})
  const same=await restored.login({op:'join',label:'原法务重新加入',code:restore.code})
  await button('刷新').click()
  await select.selectOption('legal')
  assert.equal(await page.getByLabel('要请对方核实什么？').inputValue(),'')
  await page.getByLabel('要请对方核实什么？').fill('原设备失效后不可恢复的草稿')
  await select.selectOption('')
  const current=(await a.handoff(preview('legal'))).preview
  await db.pool.query("UPDATE team_devices SET expires_at=clock_timestamp()-interval '1 minute' WHERE id=$1",[same.team.device])
  await a.handoff(send(current),409)
  await empty()
  await button('刷新').click()
  await select.locator('option',{hasText:'暂无可接收岗位'}).waitFor({state:'attached'})
  await restored.handoff(undefined,401)
  console.log('PASS 设备到期后同时拒绝跨岗发送、会议分享和旧设备查阅')
  const back=await client()
  const renewed=await a.api('team',{op:'invite',actor:'legal',restore:true})
  await back.login({op:'join',label:'法务续期',code:renewed.code})
  await button('刷新').click()
  await select.selectOption('legal')
  assert.equal(await page.getByLabel('要请对方核实什么？').inputValue(),'')
  const {tickets:[taken]}=await back.handoff({op:'accept',id:first.id,rev:incoming.tickets[0].rev})
  assert.equal(taken.status,'accepted')
  const recipientPage=await back.context.newPage()
  recipientPage.setDefaultTimeout(8000)
  await recipientPage.goto(base+'/#/handoff')
  const compose=recipientPage.getByLabel('可披露的核查意见')
  const click=label=>recipientPage.getByRole('button',{name:label,exact:true}).click()
  const localReply='本岗未发出的核查意见，仅作断线恢复试验。'
  await compose.fill(localReply)
  await click('我发起的')
  await click('收到的核查')
  assert.equal(await compose.inputValue(),localReply)
  await click('预览答复')
  let offline=true
  await recipientPage.route('**/v1/live/handoffs',r=>offline&&r.request().method()==='GET'?r.abort():r.fallback())
  await click('刷新')
  await recipientPage.getByText(/暂时无法核验访问权限/).waitFor()
  assert.ok(!(await recipientPage.locator('body').innerText()).includes(localReply))
  offline=false
  await click('刷新')
  assert.equal(await compose.inputValue(),localReply)
  assert.equal(await recipientPage.getByRole('button',{name:'确认答复'}).count(),0)
  assert.equal((await back.handoff()).tickets[0].reply,'')
  await click('撤回受理')
  await click('受理核查')
  assert.equal(await compose.inputValue(),'')
  const retaken=(await back.handoff()).tickets[0]
  await recipientPage.close()
  console.log('PASS 切换列表及短暂断线仅恢复同一版核查意见，需重新预览。撤回后再次受理不会带入旧稿')
  await db.pool.query("UPDATE team_devices SET expires_at=clock_timestamp()-interval '1 minute' WHERE id=$1",[owner.team.device])
  await back.handoff({op:'reply',id:retaken.id,rev:retaken.rev,reply:'待双方再次确认',confirmed:true},409)
  const held=await back.handoff()
  assert.deepEqual(held.recipients,[])
  assert.equal(held.tickets[0].status,'accepted')
  assert.equal(held.tickets[0].reply,'')
  await checkHandoffFlow(client,base,errors)
  await checkHandoffBasis(client,base,errors,db.pool)
  await checkRelay()
  assert.deepEqual(errors,[])
  assert.deepEqual(external,[])
  console.log('PASS 发起人失效时答复不回传，未覆写原状态，浏览器无外部请求或脚本错误')
}finally{
  await browser?.close()
  await app?.close()
  await db.stop()
}

async function checkRelay(){
  const sales=await client(),buyer=await client(),other=await client()
  await sales.login({op:'create',actor:'lin',name:'管家互通校验',label:'销售'})
  await other.login({op:'create',actor:'lin',name:'另一团队',label:'销售'})
  const invite=await sales.api('team',{op:'invite',actor:'buyer'})
  const owner=await buyer.login({op:'join',code:invite.code,label:'采购设备'})
  await sales.api('live',{op:'create',input:{goal:'设备换新',notes:'仅销售可读',query:'',urls:[],everyMinutes:1440}})
  const question='A3 报价是否含安装？',reply='含首次安装，不含后续维保。'
  const p=await buyer.context.newPage(),s=await sales.context.newPage()
  for(const page of [p,s]){
    page.setDefaultTimeout(12000)
    page.on('pageerror',e=>errors.push(e.message))
  }
  const press=(page,name)=>page.getByRole('button',{name,exact:true}).click()
  await p.goto(base+'/#/handoff')
  await p.locator('.ho-relay summary').click()
  await p.getByLabel('允许哪个岗位提问').selectOption('lin')
  await p.getByLabel('对方可见的问题').fill(question)
  await p.getByLabel('允许管家回传的答复').fill(reply)
  await press(p,'预览授权')
  assert.deepEqual((await sales.handoff()).offers,[])
  await press(p,'确认授权一次')
  await p.getByRole('button',{name:'撤销授权',exact:true}).waitFor()
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
  await p.close()
  assert.deepEqual((await other.handoff()).offers,[])
  assert.ok(!JSON.stringify(await sales.handoff()).includes(reply))
  const job=(await sales.handoff()).jobs[0]
  await s.goto(base+'/#/handoff?job='+job.id)
  await s.getByLabel('接收岗位',{exact:true}).selectOption('buyer')
  const manual=s.getByLabel('要请对方核实什么？'),excerpt=s.getByLabel('获准摘录')
  const privateQuestion='仅用于尚未发送的人工草稿'
  await manual.fill(privateQuestion)
  await excerpt.fill('仅销售可读')
  await press(s,question)
  await press(s,'改为人工核查')
  assert.equal(await manual.inputValue(),privateQuestion)
  assert.equal(await excerpt.inputValue(),'仅销售可读')
  await press(s,question)
  await press(s,'预览对方可见内容')
  const visible=s.getByRole('region',{name:'接收岗位可见范围'})
  await visible.waitFor()
  assert.match(await visible.innerText(),/未附摘录/)
  assert.doesNotMatch(await visible.innerText(),/仅销售可读|人工草稿/)
  assert.deepEqual((await buyer.handoff()).tickets,[])
  await press(s,'确认发送')
  await s.getByText('管家已自动答复',{exact:true}).waitFor()
  await s.getByLabel('接收岗位',{exact:true}).selectOption('buyer')
  assert.equal(await manual.inputValue(),'')
  assert.equal(await excerpt.inputValue(),'')
  await s.locator('.ho-review.done').waitFor()
  assert.ok((await s.locator('.ho-item').innerText()).includes(reply))
  assert.ok(!JSON.stringify(await buyer.handoff()).includes('仅销售可读'))
  assert.deepEqual((await sales.handoff()).offers,[])
  await buyer.api('live',{op:'create',input:{goal:'采购内部进度',notes:'私有底稿 814',query:'',urls:[],everyMinutes:1440}})
  for(let i=0;i<60&&!(await buyer.handoff()).progressJobs.length;i++)await wait(100)
  const progressPage=await buyer.context.newPage()
  progressPage.setDefaultTimeout(12000)
  await progressPage.goto(base+'/#/handoff')
  await progressPage.locator('.ho-relay summary').click()
  await progressPage.getByLabel('允许哪个岗位提问').selectOption('lin')
  const ask='报价核对进度如何？'
  await progressPage.getByLabel('对方可见的问题').fill(ask)
  await progressPage.getByLabel('答复方式').selectOption({label:'查询复查进度 · 采购内部进度'})
  await press(progressPage,'预览授权')
  await press(progressPage,'确认授权一次')
  await progressPage.getByRole('button',{name:'撤销授权',exact:true}).waitFor()
  await progressPage.close()
  await press(s,'刷新')
  await s.getByLabel('接收岗位',{exact:true}).selectOption('buyer')
  await press(s,ask)
  await press(s,'预览对方可见内容')
  await press(s,'确认发送')
  await s.getByText(/最近检查时间/).waitFor()
  assert.doesNotMatch(JSON.stringify(await sales.handoff()),/采购内部进度|私有底稿/)
  await s.close()
  // One device in the same role remains present, but it did not grant the answer.
  const spare=await client(),pair=await buyer.api('team',{op:'pair'})
  await spare.login({op:'join',code:pair.code,label:'采购备用设备'})
  const {offers:[offer]}=await buyer.handoff({op:'offer',asker:'lin',question,reply,confirmed:true})
  const latest=(await sales.handoff()).jobs[0]
  const {preview}=await sales.handoff({op:'preview',job:latest.id,revision:latest.rev,recipient:'buyer',
    question,excerpt:'',hours:1,offer:offer.id})
  await sales.api('team',{op:'revoke',id:owner.team.device})
  await sales.handoff(send(preview))
  for(let i=0;i<50&&(await sales.handoff()).tickets.some(t=>t.id===preview.id&&t.automatic);i++)await wait(100)
  const held=(await sales.handoff()).tickets.find(t=>t.id===preview.id)
  assert.ok(held.status==='pending'&&!held.automatic&&!held.reply)
  console.log('PASS 管家互通 · 关闭采购页面后销售仍可取得一次授权答复，本岗复核完成，撤销授权设备后不再自动发送')
}
