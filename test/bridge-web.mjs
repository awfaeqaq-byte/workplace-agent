// npm run build
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {mkdtemp,rm,writeFile,access} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {chromium} from 'playwright'
import {openTicketService} from '../scripts/ticket-bridge.mjs'
process.env.NEXUS_UI_DIR??='dist'
process.env.NEXUS_DISABLE_LOCAL_MODEL='1'
for(const key of ['NEXUS_BRIDGE_CONFIG','NEXUS_INTEGRATIONS','NEXUS_FORM_CONFIG','NEXUS_LOCAL_REVIEW','NEXUS_PUBLIC_ORIGIN','NEXUS_PUBLIC_PROXY'])delete process.env[key]
await access(join(process.env.NEXUS_UI_DIR,'index.html'))
const dir=await mkdtemp(join(tmpdir(),'nexus-bridge-ui-'))
process.env.NEXUS_DATA_DIR=dir
process.env.NEXUS_LIVE_MODEL='0'
process.env.NEXUS_BRIDGE_TOKEN=randomBytes(32).toString('hex')
process.env.NEXUS_BRIDGE_CONFIG=join(dir,'bridge.json')
let app,db,b,p
const fixture=await openTicketService({secret:process.env.NEXUS_BRIDGE_TOKEN})
try{
  await writeFile(process.env.NEXUS_BRIDGE_CONFIG,JSON.stringify({name:'本机工单',actors:['director'],base:fixture.base,
    timeoutMs:500,tokenEnv:'NEXUS_BRIDGE_TOKEN',kinds:['ticket_note','crm_followup']}))
  const {openCluster,localRoot}=await import('../server/postgres.ts')
  const {initSchema}=await import('../server/store.ts')
  const {createApi}=await import('../server/api.ts')
  assert.equal(localRoot,dir)
  db=await openCluster()
  await initSchema(db.pool)
  app=await createApi(db.pool,0)
  const site=await app.listen({host:'127.0.0.1',port:0})
  b=await chromium.launch({headless:true}).catch(()=>chromium.launch({channel:'chrome',headless:true}))
  p=await b.newPage({viewport:{width:1340,height:890}})
  const errors=[]
  p.on('pageerror',e=>errors.push(e.message))
  p.setDefaultTimeout(15000)
  const req=p.request
  await req.get(site+'/v1/session')
  const created=await req.post(site+'/v1/live',{headers:{'x-session-revision':'1'},
    data:{op:'create',input:{goal:'核实设备停机',notes:'本岗位内部材料不得外发',query:'',urls:[],everyMinutes:90}}})
  assert.equal(created.status(),200)
  const {id}=(await created.json()).jobs[0]
  await p.goto(site+'/#/bridge?job='+id)
  const button=name=>p.getByRole('button',{name,exact:true}).click()
  await p.getByText('本机工单',{exact:true}).waitFor()
  await button('接收回调')
  await p.getByLabel('允许接收的业务编号').fill('T-138')
  await button('生成接收令牌')
  await button('确认签发')
  const token=await p.getByLabel('本机回调令牌').inputValue()
  await button('我已保存，隐藏')
  const sent=await fetch(site+'/v1/bridge/events',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},
    body:JSON.stringify({target:'T-138',event:'v1',version:1,state:'blocked'})})
  assert.equal(sent.status,200)
  await p.getByText('已复查',{exact:true}).waitFor()
  await button('业务办理')
  await p.getByLabel('工单编号').fill('T-138')
  await p.getByLabel('允许披露的内容').fill('请核实停机时间，联系 admin@example.invalid')
  await button('生成预览，不发送')
  await button('核对并批准')
  assert.equal(fixture.calls.length,0)
  assert(!(await p.locator('body').innerText()).includes('本岗位内部材料'))
  fixture.state.mode='timeout'
  await button('确认提交一次')
  await p.getByText('待核对',{exact:true}).waitFor()
  assert.equal(fixture.tickets.get('T-138')[0].message,'请核实停机时间，联系 [邮箱已隐去]')
  fixture.state.mode='normal'
  await button('按原号核对')
  await p.getByText('回执已核实',{exact:true}).waitFor()
  assert.equal(fixture.calls.filter(c=>c.method==='POST').length,1)
  await p.setViewportSize({width:390,height:844})
  assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
  await button('审计记录')
  await p.getByText('本人要求按原动作号核对',{exact:true}).waitFor()
  assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
  assert.deepEqual(errors,[])
  console.log('PASS bridge receipt, callback, redaction, approval, reconciliation, mobile layout')
}catch(e){
  console.error(e)
  process.exitCode=1
}finally{
  await b?.close()
  await app?.close()
  await fixture.close()
  await db?.stop()
  await rm(dir,{recursive:true})
}
