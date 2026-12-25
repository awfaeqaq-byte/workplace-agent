// Build with npm run build before this test.
// Uses a separate database, a random port and a clean browser context.
import assert from 'node:assert/strict'
import {mkdtemp,rm,access} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {chromium} from 'playwright'
delete process.env.NEXUS_FORM_CONFIG
process.env.NEXUS_UI_DIR??='dist'
process.env.NEXUS_DISABLE_LOCAL_MODEL='1'
for(const key of ['NEXUS_BRIDGE_CONFIG','NEXUS_INTEGRATIONS','NEXUS_FORM_CONFIG','NEXUS_LOCAL_REVIEW','NEXUS_PUBLIC_ORIGIN','NEXUS_PUBLIC_PROXY'])delete process.env[key]
await access(join(process.env.NEXUS_UI_DIR,'index.html'))
const dir=await mkdtemp(join(tmpdir(),'nexus-computer-ui-'))
process.env.NEXUS_DATA_DIR=dir
process.env.NEXUS_LIVE_MODEL='0'
let app,db,browser,p
try{
  const {openCluster,localRoot}=await import('../server/postgres.ts')
  const {initSchema}=await import('../server/store.ts')
  const {createApi}=await import('../server/api.ts')
  assert.equal(localRoot,dir)
  db=await openCluster()
  await initSchema(db.pool)
  app=await createApi(db.pool,0)
  const site=await app.listen({host:'127.0.0.1',port:0})
  browser=await chromium.launch({headless:true}).catch(()=>chromium.launch({channel:'chrome',headless:true}))
  p=await browser.newPage({viewport:{width:1336,height:912}})
  const errors=[]
  p.on('pageerror',e=>errors.push(e.message))
  p.setDefaultTimeout(16_000)
  await p.goto(site+'/#/desk')
  const click=name=>p.getByRole('button',{name,exact:true}).click()
  await click('表单')
  const fill=async()=>{
    await p.getByLabel('业务编号',{exact:true}).fill('T-138')
    await p.getByLabel('登记说明',{exact:true}).fill('请核实下周到货时间。')
    await click('填写并预览')
  }
  const requests=[]
  let client
  p.on('request',req=>{
    if(req.url()===site+'/v1/workspace/form'){
      client=req.headers()['x-workspace-client']
      requests.push(req.postDataJSON())
    }
  })
  await fill()
  await click('停止')
  await p.getByRole('button',{name:'填写并预览'}).waitFor()
  await fill()
  await p.getByText('reference　T-138',{exact:true}).waitFor()
  const headers={'x-session-revision':'1','x-workspace-client':client}
  const state=async()=>(await (await p.request.get(site+'/v1/workspace/state',{headers})).json())
  const first=await state()
  console.log('before approval',first.url,first.steps.map(s=>s.title))
  assert.equal(first.url,'https://forms.nexus.test/new')
  assert.equal(first.form.preview.reference,'T-138')
  assert.equal(first.form.preview.memo,'请核实下周到货时间。')
  assert(first.steps.some(s=>s.title==='已读登记规则'))
  assert(first.steps.some(s=>s.title==='返回上一页'))
  assert.equal(first.steps.filter(s=>s.title.startsWith('输入文字')).length,2)
  assert.equal((await db.pool.query('SELECT * FROM work_form_receipts')).rowCount,0)
  const stale={op:'approve',id:first.id,epoch:first.epoch,preview:first.form.preview.id,confirmed:true}
  const approve=(data,client)=>p.request.post(site+'/v1/workspace/form',{headers:client?{...headers,'x-workspace-client':client}:headers,data})
  assert.equal((await approve(stale,crypto.randomUUID())).status(),409)
  assert.equal((await approve({...stale,memo:'篡改'})).status(),400)
  await click('接管')
  await click('交还管家')
  assert.equal((await approve(stale)).status(),409)
  await click('回读当前表单')
  await p.getByText('reference　T-138',{exact:true}).waitFor()
  const renewed=await state()
  assert.notEqual(renewed.form.preview.id,stale.preview)
  assert.equal((await approve({...stale,epoch:renewed.epoch})).status(),409)
  await p.setViewportSize({width:390,height:844})
  assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
  await p.setViewportSize({width:1336,height:912})
  await click('核对离线登记')
  await click('确认离线登记')
  await p.getByText(/核实回执.*LOCAL/).waitFor()
  const confirmed=await state()
  assert.match(confirmed.form.receipt,/^LOCAL-/)
  assert.equal((await approve(requests.find(r=>r.op==='approve'))).status(),409)
  assert.equal((await db.pool.query('SELECT * FROM work_form_receipts')).rowCount,1)
  console.log('after approval',confirmed.url,confirmed.form.receipt)
  await fill()
  await click('核对离线登记')
  await click('确认离线登记')
  await p.getByText(/未重复提交/).waitFor()
  assert.equal((await db.pool.query('SELECT * FROM work_form_receipts')).rowCount,1)
  assert.deepEqual(errors,[])
  console.log('PASS real Chromium, visible links, rules, back, 2 fields, preview, stop, takeover, approval and no duplicate')
}catch(e){
  console.error(e,p?await p.locator('body').innerText().catch(()=>''):'')
  process.exitCode=1
}finally{
  await browser?.close()
  await app?.close()
  await db?.stop()
  await rm(dir,{recursive:true})
}
