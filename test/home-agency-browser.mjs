// Build first. Default is fully isolated. --real sends only the synthetic
// examples below through the personal assistant's configured model.
import assert from 'node:assert/strict'
import {mkdtempDisposable,mkdir} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {chromium} from 'playwright'
import {execFileSync} from 'node:child_process'

await using temp=await mkdtempDisposable(join(tmpdir(),'nexus-home-e2e-'))
for(const name of Object.keys(process.env))if(name.startsWith('NEXUS_')&&name!=='NEXUS_UI_DIR')delete process.env[name]
process.env.NEXUS_UI_DIR??='dist'
Object.assign(process.env,{NEXUS_DATA_DIR:temp.path,NEXUS_PRIVATE_LOG:'1',NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LIVE_MODEL:'0',NEXUS_DSH_CHAT:'1'})
const {openCluster,localRoot}=await import('../server/postgres.ts')
const {initSchema}=await import('../server/store.ts')
const {createApi}=await import('../server/api.ts')
const {runtimeFor}=await import('../server/agency/runtime.ts')
const {workOnce}=await import('../server/runner.ts')
const real=process.argv.includes('--real')
const calls=[],captures=[],external=[],errors=[]
const title='Nexus · DSH'
const calc='请用计算工具核对模拟订单，单价 18 元，订 12 件，打九折。只回复折后总额。'
const follow='数量改成 25 件，其他条件不变。请重新核算。'
const answer1='194.4 元',answer2='405 元'
const steps=[{op:'read_context'},{op:'calculate',expression:'18*12*90%'},{op:'reply',text:answer1},
  {op:'read_context'},{op:'calculate',expression:'18*25*90%'},{op:'reply',text:answer2}]
const model=Object.assign(async(messages,_signal,schema)=>{
  calls.push(messages)
  if(schema?.properties?.verdict)return JSON.stringify({facts:['已核算'],recalculated:{},checks:[{finding:'一致',status:'supported'}],verdict:'accept'})
  const action=steps.shift()
  assert.ok(action)
  return JSON.stringify({criteria:['给出总额'],pending:[],basis:action.op==='reply'?[{event:3,quote:action.text.split(' ')[0]}]:[],expected:'核对金额',action})
},{profile:'e2e-home',title:'本地验收模型'})
assert.equal(localRoot,temp.path)
const db=await openCluster()
let app,browser,page
async function snapshot(name){
  const dimensions=await page.evaluate(()=>[document.documentElement.scrollWidth,innerWidth])
  assert.ok(dimensions[0]<=dimensions[1]+1,name+' 横向溢出 '+dimensions)
  if(process.argv.includes('--snapshots')){
    await mkdir('.local/home-e2e',{recursive:true})
    await page.screenshot({path:'.local/home-e2e/'+name+'.png'})
  }
}
try{
  assert.equal(db.reused,false)
  await initSchema(db.pool)
  app=await createApi(db.pool,0,undefined,undefined,undefined,real?undefined:{model,runtime:runtimeFor('fixture')})
  const base=await app.listen({host:'127.0.0.1',port:0})
  browser=await chromium.launch({channel:'chrome'}).catch(()=>chromium.launch())
  const context=await browser.newContext({locale:'zh-CN',permissions:[],serviceWorkers:'block',viewport:{width:1360,height:850}})
  await context.route('**/*',route=>{
    const req=route.request(),url=new URL(req.url())
    if(url.origin!==base){external.push(url.hostname);return route.abort()}
    if(req.method()==='POST')captures.push({path:url.pathname,body:req.postDataJSON()})
    return route.continue()
  })
  page=await context.newPage()
  page.on('pageerror',err=>errors.push(err.message))
  page.setDefaultTimeout(20000)
  await page.goto(base+'/#/home')
  const input=page.getByRole('textbox',{name:'给管家发消息'})
  const button=page.getByRole('button',{name:'发送消息',exact:true})
  await input.waitFor()
  await page.locator('.nx-engine').getByText(title,{exact:true}).waitFor()
  for(let n=0;n<6;n++)if(!await workOnce(db.pool,'Home test'))break
  await snapshot('home')
  const read=async path=>(await context.request.get(base+'/v1/'+path)).json()
  const before=await read('chat')
  assert.equal(before.engine.provider,'agency')
  assert.equal(before.turns.length,0)
  for(const [q,expected] of [[calc,/194[.]4/],[follow,/405/]]){
    await input.fill(q)
    await button.waitFor()
    assert.ok(await button.isEnabled())
    const response=page.waitForResponse(r=>r.url()===base+'/v1/chat/send',{timeout:30000})
    await button.click()
    const r=await response
    assert.equal(r.status(),200)
    // The app releases its NDJSON reader immediately after the done event.
    // Verify the rendered answer and its persisted record independently.
    await page.locator('.nx-turn').last().locator('.nx-answer').filter({hasText:expected}).waitFor({timeout:95000})
    const t=(await read('chat')).turns.at(-1)
    assert.equal(t.agency.profile,before.engine.profile)
    assert.ok(t.agency.reviewed)
    assert.ok(t.steps.some(s=>s.title==='核算结果'))
    assert.match(t.output,expected)
    assert.equal(new URL(page.url()).hash,'#/home')
    console.log('已从主页完成',t.model,t.agency.calls,'次请求',t.agency.actions,'个动作',t.output.slice(0,55))
  }
  await snapshot('answered')
  await page.setViewportSize({width:390,height:810})
  await snapshot('mobile')
  assert.equal((await read('chat')).turns.length,2)
  assert.equal((await db.pool.query('SELECT count(*) FROM live_jobs')).rows[0].count,'0')
  assert.equal((await db.pool.query('SELECT count(*) FROM agency_live')).rows[0].count,'0')
  assert.equal(captures.filter(p=>p.path==='/v1/chat/send'&&p.body.agency?.profile===before.engine.profile).length,2)
  assert.equal(captures.some(p=>['/v1/live','/v1/agency','/v1/chat/save'].includes(p.path)),false)
  if(!real){
    assert.equal(steps.length,0)
    assert.match(JSON.stringify(calls.at(-1)),/194[.]4/)
  }
  if(real&&process.argv.includes('--xlsx')){
    const file=join(temp.path,'simulated.xlsx')
    const python=process.platform==='win32'?'.local/home-readers/Scripts/python.exe':'.local/home-readers/bin/python'
    execFileSync(python,['-I','-B','-X','utf8','-c',[
      'import sys','from openpyxl import Workbook','w=Workbook()','t=w.active','t.title="签收汇总"',
      'for r in [["班组","件数"],["南组",8],["北组",5],["南组",13]]: t.append(r)',
      'u=w.create_sheet("旧表")','u.append(["班组","件数"])','u.append(["南组",666])',
      'h=w.create_sheet("隐藏表")','h.append(["隐藏内容不可出现在对话"])','h.sheet_state="hidden"','w.save(sys.argv[1])',
    ].join('\n'),file],{windowsHide:true})
    const chooser=page.waitForEvent('filechooser')
    await page.getByRole('button',{name:'添加附件'}).click()
    await (await chooser).setFiles(file)
    const remove=page.getByRole('button',{name:'移除附件 simulated.xlsx'})
    await remove.waitFor()
    assert.equal(await page.getByLabel('选择资料来源').inputValue(),'general')
    await input.fill('请用表格统计工具，只计算「签收汇总」表中南组的件数合计。仅回复合计件数。')
    await snapshot('attachment')
    await button.click()
    await page.locator('.nx-turn').last().locator('.nx-answer').filter({hasText:/21/}).waitFor({timeout:90000})
    const current=await read('chat')
    const t=current.turns.at(-1)
    assert.ok(t.agency.reviewed&&t.steps.some(s=>s.title==='统计数据'))
    assert.equal(t.agency.files[0].name,'simulated.xlsx')
    assert.doesNotMatch(JSON.stringify(current),/隐藏内容不可出现在对话|666 件|UEsDBBQ/)
    await snapshot('spreadsheet')
    await remove.click()
    assert.equal(await remove.count(),0)
    console.log('主页 XLSX 指定工作表筛选汇总通过',t.output.slice(0,70))
  }
  const outgoing=()=>captures.filter(p=>p.path==='/v1/chat/send').length
  const n=outgoing()
  await input.fill('请记住我喜欢回答先给结论再解释')
  await page.getByRole('button',{name:'确认偏好'}).click()
  const dialog=page.getByRole('dialog',{name:'记住这条偏好？'})
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button',{name:'记住 30 天'}).click()
  await dialog.waitFor({state:'hidden'})
  assert.equal(outgoing(),n,'记住指令不得发送给模型')
  await input.fill('给我一句出发前的提醒')
  const consent=page.getByRole('checkbox',{name:/本轮普通对话使用偏好.*先给结论/})
  await consent.waitFor()
  assert.equal(await consent.isChecked(),false)
  await consent.check()
  await snapshot('preference')
  await input.fill('换个问题')
  assert.equal(await consent.isChecked(),false)
  assert.deepEqual(errors,[])
  assert.deepEqual(external,[])
  console.log('主页直发、多轮工具调用、独立复核、桌面及移动版面均已检查，无新增职责。')
}catch(e){
  if(page)console.error((await page.locator('body').innerText().catch(()=>'' )).slice(-680))
  throw e
}finally{
  await browser?.close()
  await app?.close()
  await db.stop()
}
