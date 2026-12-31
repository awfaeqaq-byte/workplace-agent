// Product path, not a test-side data transfer. The UI chooses one line twice.
// Preparation and concurrent updates go through the normal per-role WorkFiles service.
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {access,mkdtempDisposable,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {chromium} from 'playwright'
import {openTicketService} from '../scripts/ticket-bridge.mjs'
import {nxSelectOption} from './nexus-select.mjs'

process.env.NEXUS_UI_DIR??='dist'
process.env.NEXUS_DISABLE_LOCAL_MODEL='1'
for(const key of ['NEXUS_BRIDGE_CONFIG','NEXUS_INTEGRATIONS','NEXUS_FORM_CONFIG','NEXUS_LOCAL_REVIEW','NEXUS_PUBLIC_ORIGIN','NEXUS_PUBLIC_PROXY'])delete process.env[key]
await access(join(process.env.NEXUS_UI_DIR,'index.html'))
await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-computer-report-'))
for(const key of ['NEXUS_FORM_CONFIG','NEXUS_LOCAL_REVIEW','NEXUS_PUBLIC_ORIGIN','NEXUS_LOCAL_EVAL'])delete process.env[key]
Object.assign(process.env,{NEXUS_DATA_DIR:dir.path,NEXUS_LIVE_MODEL:'0',
  NEXUS_BRIDGE_TEST_TOKEN:randomBytes(32).toString('hex'),NEXUS_BRIDGE_CONFIG:join(dir.path,'local.json')})
const fixture=await openTicketService({secret:process.env.NEXUS_BRIDGE_TEST_TOKEN})
let app,db,browser,desk,b
const errors=[]
try{
  await writeFile(process.env.NEXUS_BRIDGE_CONFIG,JSON.stringify({base:fixture.base,name:'本机工单',actors:['director'],
    kinds:['ticket_note'],tokenEnv:'NEXUS_BRIDGE_TEST_TOKEN',timeoutMs:1250}))
  const {openCluster,localRoot}=await import('../server/postgres.ts')
  const {initSchema}=await import('../server/store.ts')
  const {createApi}=await import('../server/api.ts')
  const {WorkFiles}=await import('../server/agent/files.ts')
  const {engineStatus}=await import('../server/chat/engine.ts')
  assert.equal(localRoot,dir.path)
  db=await openCluster()
  await initSchema(db.pool)
  app=await createApi(db.pool,0)
  const site=await app.listen({host:'127.0.0.1',port:0})
  browser=await chromium.launch({headless:true}).catch(()=>chromium.launch({channel:'chrome',headless:true}))
  const c=await browser.newContext({viewport:{width:1290,height:910},serviceWorkers:'block'})
  c.setDefaultTimeout(22000)
  await c.route('**/*',r=>{
    if(new URL(r.request().url()).origin!==site){errors.push('outbound');return r.abort()}
    return r.continue()
  })
  c.on('page',p=>p.on('pageerror',e=>errors.push(e.name)))
  desk=await c.newPage()
  b=await c.newPage()
  const siteSession=await (await c.request.get(site+'/v1/session')).json()
  const {rows:[{tenant}]}=await db.pool.query("SELECT id AS tenant FROM sessions WHERE actor='director'")
  const files=new WorkFiles(db.pool,{tenant,actor:siteSession.actor,rev:siteSession.rev})
  const name='Nexus-返工分析.md'
  const report=Buffer.from('# 机组返工成本\n北线返工合计 528 元，请核实工时。联系人 qa@example.invalid\n南线 72 元 · 机密代号 S-1982')
  const memo='北线返工合计 528 元，请核实工时。联系人 [邮箱已隐去]'
  const [old]=await files.put(name,report)
  const headers={'x-session-revision':String(siteSession.rev)}
  const foreign=await browser.newContext()
  await foreign.request.get(site+'/v1/session')
  assert.deepEqual((await (await foreign.request.get(site+'/v1/bridge/reports',{headers})).json()).files,[])
  const unowned=await foreign.request.post(site+'/v1/bridge/reports',{headers,data:{name,version:old.version}})
  assert.equal(unowned.status(),404)
  await foreign.close()
  const receipts=async()=>Number((await db.pool.query('SELECT count(*) AS n FROM work_form_receipts')).rows[0].n)
  const click=(p,name)=>p.getByRole('button',{name,exact:true}).click()
  const pick=async(p,fromLink=false)=>{
    await p.getByText('从工作区选取报告片段',{exact:true}).click()
    if(!fromLink){
      await nxSelectOption(p.getByLabel('选择工作区报告'),{label:name})
      await nxSelectOption(p.getByLabel('选择报告行'),'2')
    }
    await p.locator('.cr-clip p').filter({hasText:memo}).waitFor()
    assert.equal(await p.locator('.cr-clip p').innerText(),memo)
    await click(p,'填入所选片段')
    const value=await p.getByRole('textbox',{name:p===desk?'登记说明':'允许披露的内容',exact:true}).inputValue()
    assert.equal(value,memo)
  }
  const previewForm=async()=>{
    await pick(desk)
    await desk.getByLabel('业务编号',{exact:true}).fill('MAINT-Q77')
    await click(desk,'填写并预览')
    await desk.getByText('memo　'+memo,{exact:true}).waitFor()
    assert.doesNotMatch(await desk.locator('.cform-summary').innerText(),/南线|qa@example|S-1982/)
  }
  const previewTicket=async(fromLink=false)=>{
    await b.getByLabel('工单编号').fill('MAINT-Q77')
    await pick(b,fromLink)
    await click(b,'生成预览，不发送')
    await b.getByRole('button',{name:'核对并批准'}).waitFor()
    assert.doesNotMatch(await b.locator('.br-entry').first().innerText(),/南线|qa@example|S-1982/)
    assert.equal(fixture.calls.length,0)
  }
  await desk.goto(site+'/#/desk')
  await click(desk,'表单')
  await previewForm()
  await b.goto(site+'/#/bridge')
  await previewTicket()
  assert.equal(await receipts(),0)
  console.log('PASS 取一行自动遮盖邮箱，两处独立预览，未触发业务请求，其他身份不可见。')
  const [fresh]=await files.update(name,old.version,Buffer.concat([report,Buffer.from('\n更新补充说明')]))
  assert.notEqual(old.version,fresh.version)
  const approve=async(p,expected)=>{
    const form=p===desk
    const route=site+'/v1/'+(form?'workspace/form':'bridge')
    await click(p,form?'核对离线登记':'核对并批准')
    const response=p.waitForResponse(r=>r.url()===route&&r.request().method()==='POST'&&r.request().postDataJSON().op==='approve')
    await click(p,form?'确认离线登记':'确认提交一次')
    const r=await response
    assert.equal(r.status(),expected)
    if(expected===409)assert.match((await r.json()).message,/报告/)
  }
  await approve(desk,409)
  await approve(b,409)
  assert.equal(await receipts(),0)
  assert.equal(fixture.calls.length,0)
  console.log('PASS 非选中行发生改变，表单和工单旧审批均返回 409，无本机登记和工单写入。')
  await click(desk,'清除摘录和绑定')
  await b.getByText('已作废',{exact:true}).waitFor()
  await previewForm()
  await approve(desk,200)
  await desk.getByText(/核实回执.*LOCAL/).waitFor()
  assert.equal(await receipts(),1)
  assert.equal(fixture.calls.length,0)
  const link=desk.getByRole('link',{name:/从同一行另办工单/})
  const dest=await link.getAttribute('href')
  assert.equal(dest,'#/bridge?report='+fresh.version+'&line=2')
  await b.close()
  b=desk
  await link.click()
  desk=undefined
  await previewTicket(true)
  const ids=(await (await c.request.get(site+'/v1/bridge',{headers})).json()).outbox
  assert.equal(ids.filter(x=>x.status==='preview').length,1)
  assert.equal(ids.filter(x=>x.status==='cancelled').length,1)
  assert.equal(ids[0].report.version,fresh.version)
  await approve(b,200)
  await b.getByText('回执已核实',{exact:true}).waitFor()
  assert.equal(fixture.calls.length,1)
  const body=fixture.actions.get(ids[0].id).body
  assert.deepEqual(Object.keys(body).sort(),['digest','id','kind','message','target'])
  assert.equal(body.message,memo)
  assert.equal(body.target,'MAINT-Q77')
  assert.equal(await receipts(),1)
  assert.deepEqual(errors,[])
  assert(['cold','missing'].includes(engineStatus().state))
  console.log('PASS 从领取本机回执的表单直达同一版报告行，另行授权，工单服务只收到一次脱敏业务字段，不含文件名、版本或未选行。')
}catch(e){
  console.error(e)
  for(const page of [desk,b])if(page&&!page.isClosed())console.error((await page.locator('body').innerText()).slice(-650))
  process.exitCode=1
}finally{
  await browser?.close()
  await app?.close()
  await db?.stop()
  await fixture.close()
}
