import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {mkdtemp,rm,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as delay} from 'node:timers/promises'
import {openTicketService} from '../scripts/ticket-bridge.mjs'
import {initSchema} from '../server/store.ts'
import {redact,type BridgeState,type ActionView} from '../shared/bridge.ts'
import type {LiveJob} from '../shared/live.ts'

test('企业连接 · 真回调、原号核验、权限、幂等、超时和进程恢复',{timeout:90_000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'nexus-bridge-'))
  process.env.NEXUS_DATA_DIR=dir
  process.env.NEXUS_BRIDGE_TOKEN=randomBytes(32).toString('hex')
  process.env.NEXUS_BRIDGE_CONFIG=join(dir,'enterprise-bridge.json')
  process.env.NEXUS_LIVE_MODEL='0'
  const fixture=await openTicketService({secret:process.env.NEXUS_BRIDGE_TOKEN})
  t.after(async()=>fixture.close())
  await writeFile(process.env.NEXUS_BRIDGE_CONFIG,JSON.stringify({name:'本机参考工单服务',actors:['director'],base:fixture.base,
    timeoutMs:300,tokenEnv:'NEXUS_BRIDGE_TOKEN',kinds:['ticket_note','crm_followup']}))
  const {openCluster,localRoot}=await import('../server/postgres.ts')
  const {createApi}=await import('../server/api.ts')
  assert.equal(localRoot,dir)
  const db=await openCluster()
  await initSchema(db.pool)
  let app=await createApi(db.pool,0)
  t.after(async()=>{await app.close();await db.stop();await rm(dir,{recursive:true,maxRetries:3})})
  const origin=await app.listen({host:'127.0.0.1',port:0})
  const getCookie=async()=>{
    const c=(await app.inject({method:'GET',url:'/v1/session'})).cookies[0]
    return {[c.name]:c.value}
  }
  const own=await getCookie(),other=await getCookie()
  const call=async(payload?:object,code=200,path='bridge',cookies=own,rev=1)=>{
    const response=await app.inject({method:payload?'POST':'GET',url:'/v1/'+path,payload,cookies,
      headers:{'x-session-revision':String(rev)}})
    assert.equal(response.statusCode,code,response.body)
    return response.json()
  }
  const state=async():Promise<BridgeState>=>call()
  const live=async():Promise<LiveJob>=>(await call(undefined,200,'live')).jobs[0]
  const waitFor=async(p:()=>Promise<boolean>)=>{
    for(let i=0;i<180;i++){
      if(await p())return
      await delay(50)
    }
    assert.fail('等待状态变化超时')
  }
  const input={goal:'核对生产情况',notes:'严禁外发的原始资料。',query:'',urls:[],everyMinutes:1440}
  await call({op:'create',input},200,'live')
  await waitFor(async()=>(await live()).status==='active')
  const target='T-138'
  const job=(await live()).id
  const token=async()=> (await call({op:'issue',job,target,rev:(await live()).rev,confirmed:true})).issued
  const first=await token(),key=await token()
  const incoming={event:'ev-02',version:2,target,state:'blocked'}
  const push=async(body:object,status=200,secret=key.secret)=>{
    const result=await fetch(origin+'/v1/bridge/events',{method:'POST',headers:{authorization:'Bearer '+secret,'content-type':'application/json'},
      body:JSON.stringify(body)})
    const text=await result.text()
    assert.equal(result.status,status,text)
    return JSON.parse(text).status
  }
  await push(incoming,401,first.secret)
  await push({...incoming,target:'OTHER'},403)
  await push({...incoming,extra:'禁止原文'},400)
  assert.equal(await push(incoming),'accepted')
  assert.equal(await push(incoming),'duplicate')
  await push({...incoming,state:'resolved'},409)
  await push({...incoming,event:'ev-same'},409)
  assert.equal(await push({...incoming,event:'ev-01',version:1}),'stale')
  await waitFor(async()=>(await state()).inbox[0]?.processed)
  const checked=await live()
  assert.match(checked.runs[0].findings.join(''),/T-138 处理受阻/)
  assert.equal(checked.runs.length,2)
  assert.equal((await state()).inbox.length,1)
  assert(!JSON.stringify(await state()).includes(key.secret))
  assert(!JSON.stringify(await state()).includes('严禁外发'))
  assert.equal((await call(undefined,200,'bridge',other)).inbox.length,0)
  await call(undefined,409,'bridge',own,2)
  assert.equal(redact('电话 13900000000 test@desk.com'),'电话 [号码已隐去] [邮箱已隐去]')
  const preview=async(message:string,kind='ticket_note',code=200)=>(
    await call({op:'preview',rev:(await live()).rev,job,target,kind,message},code)).outbox?.[0] as ActionView
  const action=(op:string,a:ActionView)=>({op,id:a.id,rev:a.rev,...op==='approve'?{confirmed:true}:{}})
  await preview('电话 13900000000','ticket_note',400)
  const p=await preview('请核对最近一次停机原因。')
  const detailPath='bridge/receipt?id='+p.id
  const item=await call(undefined,200,detailPath)
  assert.deepEqual(Object.keys(item).sort(),['entry','origin','service'])
  assert.equal(item.service,'本机参考工单服务')
  assert.equal(item.entry.id,p.id)
  assert.equal(item.entry.previewReady,true)
  assert.equal(item.entry.message,p.message)
  assert.deepEqual(item.origin,{id:job,paused:false})
  assert.doesNotMatch(JSON.stringify(item),/严禁外发|"digest"|"endpoint"|"tenant"|"jobs"|"inbox"|"cases"|"secret"/)
  await call(undefined,404,detailPath,other)
  await call(undefined,409,detailPath,own,2)
  await call(undefined,400,detailPath+'&all=true')
  await call(undefined,400,'bridge/receipt?id=bad')
  await call({op:'preview',job,target,kind:'ticket_note',rev:(await live()).rev,message:p.message},400,'bridge/receipt')
  await call({...action('approve',p),confirmed:false},400,'bridge/receipt')
  await call(action('approve',p),404,'bridge/receipt',other)
  assert.equal((await state()).outbox[0].currentService,true)
  assert.equal((await state()).outbox[0].previewReady,true)
  assert.equal((await state()).jobs[0].paused,false)
  assert.equal((await state()).reports,process.platform==='darwin'||process.platform==='linux')
  assert.equal(fixture.calls.length,0)
  await call(action('approve',p),404,'bridge',other)
  await call({...action('approve',p),confirmed:false},400)
  await call({...action('approve',p),message:'替换内容'},400)
  const requests=await Promise.all(['bridge','bridge/receipt'].map(path=>app.inject({method:'POST',url:'/v1/'+path,
    cookies:own,headers:{'x-session-revision':'1'},payload:action('approve',p)})))
  assert.deepEqual(requests.map(result=>result.statusCode).sort(),[200,409])
  assert.equal((await call(undefined,200,detailPath)).entry.status,'confirmed')
  await call(action('approve',p),409,'bridge/receipt')
  assert.equal(fixture.calls.filter(c=>c.method==='POST').length,1)
  assert.equal((await state()).outbox[0].status,'confirmed')
  assert.equal(fixture.tickets.get(target)?.length,1)
  const data=fixture.actions.get(p.id).body
  assert.deepEqual(Object.keys(data).sort(),['digest','id','kind','message','target'])
  assert(!JSON.stringify(data).includes(job))
  await preview(p.message,'ticket_note',409)
  const crm=await preview('请登记回访时间。','crm_followup')
  await call(action('approve',crm))
  assert.equal(fixture.customers.get(target)?.length,1)
  fixture.state.mode='wrong'
  const wrong=await preview('核对最近一次维护成本。')
  await call(action('approve',wrong))
  const unknown=(await state()).outbox[0]
  assert.equal(unknown.status,'unknown')
  fixture.state.mode='normal'
  const verified=await call(action('check',unknown),200,'bridge/receipt')
  assert.equal(verified.entry.status,'confirmed')
  assert.equal(verified.entry.id,unknown.id)
  assert.ok(!JSON.stringify(verified).includes(p.id))
  assert.equal((await state()).outbox[0].status,'confirmed')
  fixture.state.mode='redirect'
  const redirect=await preview('不能跟随重定向。')
  await call(action('approve',redirect))
  assert.equal((await state()).outbox[0].status,'unknown')
  assert(!fixture.calls.some(x=>x.path==='/forbidden'))
  fixture.state.mode='timeout'
  const lost=await preview('请核对处理记录。')
  await call(action('approve',lost))
  assert.equal((await state()).outbox[0].status,'unknown')
  const writes=()=>fixture.calls.filter(x=>x.method==='POST').length
  const before=writes()
  await app.close()
  fixture.state.mode='normal'
  app=await createApi(db.pool,0)
  await waitFor(async()=>(await state()).outbox.find(item=>item.id===lost.id)?.status==='confirmed')
  assert.equal(writes(),before)
  assert.ok(fixture.calls.some(x=>x.path==='/actions/'+lost.id&&x.method==='GET'))
  const stale=await preview('暂停应立即撤销预览。')
  // Same permissions and same public display name, but a different local
  // destination. Neither the old address nor the service key should be exposed.
  const replacement=await openTicketService({secret:process.env.NEXUS_BRIDGE_TOKEN})
  t.after(async()=>replacement.close())
  await app.close()
  await writeFile(process.env.NEXUS_BRIDGE_CONFIG,JSON.stringify({name:'本机参考工单服务',actors:['director'],base:replacement.base,
    timeoutMs:300,tokenEnv:'NEXUS_BRIDGE_TOKEN',kinds:['ticket_note','crm_followup']}))
  app=await createApi(db.pool,0)
  const switched=await state()
  assert.ok(switched.service?.kinds.includes('ticket_note'))
  assert.ok(switched.outbox.every(a=>!a.currentService&&!a.previewReady))
  const replaced=await call(undefined,200,'bridge/receipt?id='+stale.id)
  assert.equal(replaced.service,undefined)
  assert.equal(replaced.entry.previewReady,false)
  await call(action('approve',stale),403,'bridge/receipt')
  for(const secret of [replacement.base,fixture.base,process.env.NEXUS_BRIDGE_TOKEN,'source_rev','endpoint'])
    assert.equal(JSON.stringify(switched).includes(secret),false)
  await call(action('approve',stale),403)
  assert.equal(replacement.calls.length,0)
  await call({op:'pause',id:job,rev:(await live()).rev},200,'live')
  assert.equal((await state()).jobs[0].paused,true)
  await call(action('approve',stale),409)
  await call({op:'revoke',id:key.id})
  await call({op:'revoke',id:job,rev:(await live()).rev},200,'live')
  await call(undefined,404,detailPath)
  const snapshot=await state()
  assert.equal(snapshot.inbox.length,0)
  assert.equal(snapshot.keys.length,0)
  assert(snapshot.outbox.every(item=>!item.message))
  assert(snapshot.audit.some(a=>a.detail.includes('冲突')))
  assert.equal(writes(),before)
})
