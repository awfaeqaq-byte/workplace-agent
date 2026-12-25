// Isolated, disposable processes only. Exercise a real abandoned lease, and
// the difference between revoking the authorizing device and removing a file.
// Neither the application database nor the wall clock is patched.
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {mkdir,mkdtempDisposable,access,writeFile} from 'node:fs/promises'
import {once} from 'node:events'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {randomUUID} from 'node:crypto'
import {createServer} from 'node:net'
import {createServer as httpServer} from 'node:http'
import {setTimeout as wait} from 'node:timers/promises'
import {request} from 'playwright'
import pg from 'pg'

const only=process.argv[2]
if(only&&!['--crash-only','--device-only'].includes(only))throw Error('仅支持 --crash-only 或 --device-only')
const ui=process.env.NEXUS_UI_DIR??'dist'
await access(join(ui,'index.html'))
await mkdir('.local',{recursive:true})
await using temp=await mkdtempDisposable(join(tmpdir(),'nexus-recovery-owned-'))
const sock=createServer()
sock.listen(0,'127.0.0.1')
await once(sock,'listening')
const port=sock.address().port
assert.notEqual(port,4321)
await new Promise(done=>sock.close(done))
const root='http://127.0.0.1:'+port
for(const key of ['NEXUS_PUBLIC_ORIGIN','NEXUS_PUBLIC_PROXY','NEXUS_LOCAL_REVIEW','NEXUS_BRIDGE_CONFIG','NEXUS_FORM_CONFIG','NEXUS_INTEGRATIONS'])delete process.env[key]
Object.assign(process.env,{NEXUS_PORT:String(port),NEXUS_DATA_DIR:temp.path,NEXUS_UI_DIR:ui,NEXUS_DISABLE_LOCAL_MODEL:'1',
  NEXUS_LIVE_MODEL:'0',NEXUS_PRIVATE_LOG:'1'})
const configPath=join(temp.path,'local-only.json')
await writeFile(configPath,'{}',{mode:0o600})
process.env.NEXUS_INTEGRATIONS=configPath
const {localRoot,connection,openCluster}=await import('../server/postgres.ts')
assert.equal(localRoot,temp.path)
const lines=[],contexts=[]
const note=s=>{lines.push(s);console.log('PASS',s)}
let child,end,stage=''
async function closeService(){
  if(child&&child.exitCode===null&&!child.signalCode){
    child.disconnect()
    child.kill('SIGTERM')
    await end
  }
}
async function until(f,max=20000){
  const limit=Date.now()+max
  while(Date.now()<limit){if(await f())return;await wait(120)}
  throw Error('等待超时 '+stage)
}
async function start(){
  // The one test hook is an IPC exit in a child owned by this file. No
  // external PID is accepted. Main and the two workers run their usual code.
  const program="process.execArgv=[];process.on('message',m=>{if(m==='end-test-child')process.exit(71)});import('./server/main.ts')"
  child=spawn(process.execPath,['-e',program],{stdio:['ignore','ignore','ignore','ipc']})
  end=once(child,'exit')
  await until(async()=>{
    if(child.exitCode!==null)throw Error('测试服务启动失败')
    return (await fetch(root+'/v1/health',{signal:AbortSignal.timeout(900),redirect:'error'}).then(r=>r.json()).catch(()=>null))?.workers===2
  },50000)
}
async function device(){
  const ctx=await request.newContext({timeout:8000,maxRedirects:0})
  contexts.push(ctx)
  const auth=async()=> (await ctx.get(root+'/v1/session')).json()
  const call=async(path='studio',body)=>{
    const rev=(await auth()).rev
    const r=await ctx.fetch(root+'/v1/'+path,{method:body?'POST':'GET',headers:{'x-session-revision':String(rev)},data:body})
    assert.equal(r.status(),200,path)
    return r.json()
  }
  return {ctx,auth,call}
}
async function seed(user){
  const api=user.call
  const name='工时核对.csv'
  const {file}=await api('studio/files',{op:'new',name,text:'车间,工时\n甲,5\n乙,1'})
  await api('studio',{op:'create',key:randomUUID(),input:{goal:'按车间汇总工时',mode:'author',model:'rules',
    source:{kind:'file',name,version:file.version}}})
  await until(async()=> (await api()).runs[0].status==='done')
  const run=(await api()).runs[0]
  assert(!run.modelCalls)
  await api('studio',{op:'save',title:'总工时核算',description:'',id:run.id,rev:run.rev})
  const skill=(await api()).skills[0]
  await api('studio/watch',{op:'track',key:randomUUID(),name,version:file.version,skill:skill.id,skillRev:skill.rev,interval:15,confirmed:true})
  const watch=async()=>(await api()).watches[0]
  await until(async()=>(await watch()).checked===1)
  const before=await watch()
  assert.equal(before.status,'waiting')
  const edit=(writer,hours)=>writer.call('studio/files',{op:'edit',name,version:file.version,text:'车间,工时\n甲,'+hours+'\n乙,1',confirmed:true})
  return {skill,watch,before,edit}
}
async function crashCheck(){
  stage='运行中断与租约恢复'
  const user=await device()
  const {skill,before,watch,edit}=await seed(user)
  const pool=new pg.Pool(await connection())
  let lock,leaseEnd
  try{
    lock=await pool.connect()
    // Delay reading one skill so even a fast CPU reaches the same crash point.
    // This transaction never changes column values or scheduler metadata.
    await lock.query('BEGIN')
    await lock.query('SELECT id FROM studio_skills WHERE id=$1 FOR UPDATE',[skill.id])
    await edit(user,76)
    await until(async()=>{
      const q=await lock.query("SELECT lease,next_at FROM studio_watches WHERE id=$1 AND body->>'status'='running'",[before.id])
      const row=q.rows[0]
      if(!row?.lease)return false
      leaseEnd=row.next_at.getTime()
      return true
    },7000)
    child.send('end-test-child')
    assert.equal((await end)[0],71)
  }finally{
    if(lock){await lock.query('ROLLBACK');lock.release()}
    await pool.end()
  }
  note('工时从 5 改为 76。测试专用子进程已领取任务，在读取工具之前模拟异常退出，退出码 71。数据库中的租约尚余 '+(leaseEnd-Date.now())+' 毫秒。')
  await start()
  assert.equal((await watch()).checked,1)
  assert.equal((await watch()).status,'running')
  await until(async()=>(await watch()).checked===2,55000)
  const after=await watch()
  assert.equal(after.status,'waiting')
  assert.equal(after.changed,1)
  assert.equal(after.history[0].trigger,'file')
  assert(after.unread)
  assert.equal(JSON.parse(after.output).find(item=>item.组==='甲').合计,76)
  const late=Date.parse(after.history[0].at)-leaseEnd
  assert(late>=0)
  await wait(5500)
  assert.equal((await watch()).checked,2)
  note('应用重启后未抢占有效租约。原租约到期后 '+late+' 毫秒完成一次复算，结果为 76。再等两个扫描周期没有重复写入。')
}
// Hold the outbound reply and a second preflight separately. This reproduces
// the before-send and after-send revocation windows without changing product code.
async function peerFor(tenant){
  const released=Promise.withResolvers()
  const calls=[]
  let hold=false,blocked=0
  const server=httpServer(async(req,res)=>{
    if(req.method!=='POST'||req.url!=='/mcp'){res.writeHead(405).end();return}
    const parts=[]
    for await(const chunk of req)parts.push(chunk)
    const {method,id,params}=JSON.parse(Buffer.concat(parts).toString())
    const send=result=>res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({jsonrpc:'2.0',id,result}))
    if(method==='initialize')return send({protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'stock',version:'1.0'}})
    if(method==='notifications/initialized'){res.writeHead(202).end();return}
    if(method==='tools/list'){
      if(hold){blocked++;await released.promise}
      return send({tools:[{name:'inventory',description:'隔离库存查询',
        inputSchema:{type:'object',properties:{sku:{type:'string'}},required:['sku'],additionalProperties:false}}]})
    }
    if(method==='tools/call'){
      calls.push(params.arguments.sku)
      await released.promise
      return send({content:[{type:'text',text:'实际库存 17，凭据 TEST-17'}]})
    }
    res.writeHead(405).end()
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const endpoint='http://127.0.0.1:'+server.address().port+'/mcp'
  await writeFile(configPath,JSON.stringify({mcp:[{id:'stock',tenant,title:'回环库存服务',actors:['lin'],tools:['inventory'],endpoint}]}))
  return {calls,release:released.resolve,block:()=>{hold=true},blocked:()=>blocked,
    async close(){released.resolve();server.closeAllConnections();await new Promise(done=>server.close(done))}}
}
async function previews(user,peer){
  const {tools}=await user.call('studio',{op:'inspect',service:'stock'})
  const rows=async()=> (await user.call()).runs
  const create=async sku=>{
    const {id}=await user.call('studio',{op:'create',key:randomUUID(),input:{mode:'mcp',model:'rules',goal:'核查库存',
      source:{kind:'note',text:''},remote:{service:'stock',tool:'inventory',schema:tools[0].fingerprint,arguments:JSON.stringify({sku})}}})
    const item=(await rows()).find(r=>r.id===id)
    assert.equal(item.status,'approval')
    return {op:'approve',id,rev:item.rev}
  }
  const sent=await create('SENT-01'),preflight=await create('HOLD-02'),queued=await create('QUEUE-03'),unapproved=await create('WAIT-04')
  assert.deepEqual(peer.calls,[])
  await user.call('studio',sent)
  await until(()=>peer.calls.length===1,5000)
  peer.block()
  await user.call('studio',preflight)
  await until(()=>peer.blocked()>0,5000)
  await user.call('studio',queued)
  const items=await rows()
  assert.equal(items.find(r=>r.id===preflight.id).status,'running')
  assert.equal(items.find(r=>r.id===queued.id).status,'queued')
  assert.deepEqual(peer.calls,['SENT-01'])
  return {sent,unsent:[preflight,queued,unapproved]}
}
async function deviceCheck(){
  stage='组织设备撤权与同岗隔离'
  const owner=await device(),employee=await device(),other=await device()
  await owner.call('team',{op:'create',actor:'boss',name:'测试设备团队',label:'管理员'})
  const invite=await owner.call('team',{op:'invite',actor:'lin'})
  await employee.call('team',{op:'join',code:invite.code,label:'第一台'})
  const pair=await employee.call('team',{op:'pair'})
  await other.call('team',{op:'join',code:pair.code,label:'第二台'})
  const auth=await employee.auth()
  const {before,edit}=await seed(employee)
  const peer=await peerFor((await owner.call('team')).tenant)
  try{
    await revokeAndCheck({peer,owner,employee,other,before,edit,auth})
  }finally{await peer.close()}
}
async function revokeAndCheck({peer,owner,employee,other,before,edit,auth}){
  const {sent,unsent}=await previews(employee,peer)
  await owner.call('team',{op:'revoke',id:auth.team.device})
  const denied=await employee.ctx.get(root+'/v1/studio',{headers:{'x-session-revision':String(auth.rev)}})
  assert.equal(denied.status(),401)
  const read=async()=>(await other.call()).watches[0]
  const immediate=await read()
  assert.equal(immediate.id,before.id)
  assert(['stopped','paused'].includes(immediate.status),'撤权后仍显示 '+immediate.status)
  assert(!immediate.next&&!immediate.output)
  note('管理员撤销第一台员工设备，旧设备读取返回 401。未等到文件变化或下次复算，第二台同岗位设备已经看不到旧结果和下次运行时间。')
  const item=async cmd=>(await other.call()).runs.find(r=>r.id===cmd.id)
  for(const command of unsent)assert.equal((await item(command)).status,'cancelled')
  peer.release()
  await until(async()=> (await item(sent)).status==='unknown',7000)
  assert.deepEqual(peer.calls,['SENT-01'])
  assert(!(await item(sent)).computed)
  note('四次库存核查各停在不同阶段。待确认、已批准排队、工具目录核对中三项均已取消，只有已发出的那一项到达回环服务。撤权后迟到的回执没有写回。')
  await edit(other,87)
  await wait(6000)
  const after=await read()
  assert.equal(after.checked,1)
  assert.equal(after.status,immediate.status)
  assert(!after.output&&!after.next)
  note('同一岗位的第二台合法设备将文件改为 87。六秒后仍只有原始基准一次，旧授权没有继续读取。')
  await closeService()
  await start()
  for(const command of unsent)assert.equal((await item(command)).status,'cancelled')
  const pending=await item(sent)
  assert.equal(pending.status,'unknown')
  assert.deepEqual(peer.calls,['SENT-01'])
  const evidence='在隔离库存服务查到 SENT-01 的原记录，编号 TEST-17。'
  await other.call('studio',{op:'verify',id:pending.id,rev:pending.rev,outcome:'recorded',evidence})
  const reviewed=await item(sent)
  assert.equal(reviewed.status,'reviewed')
  assert.equal(reviewed.verification.evidence,evidence)
  assert.deepEqual(peer.calls,['SENT-01'])
  note('服务重启后未重发。已发请求保留“待核实”，从回环端查到原记录后由同岗位设备手工核实，状态转为已核对。')
}
try{
  stage='启动独立本机环境'
  await start()
  if(only!=='--device-only')await crashCheck()
  if(only!=='--crash-only')await deviceCheck()
}catch(e){
  console.error('FAIL',stage,e.message)
  process.exitCode=1
}finally{
  for(const c of contexts)await c.dispose()
  await closeService()
  if(await access(join(temp.path,'pgdata/postmaster.pid')).then(()=>true,()=>false)){
    const ephemeral=await openCluster()
    await ephemeral.stop()
  }
  const section=only==='--crash-only'?'crash':only==='--device-only'?'device':'recovery'
  await writeFile('.local/qa-codex-'+section+'.md',['# Codex 运行恢复与设备撤权验收','',
    new Date().toISOString()+' · '+(only||'完整路径')+' · '+(process.exitCode?'待复核 '+stage:'通过'),'',
    ...lines.map((s,i)=>(i+1)+'. '+s),'',
    '使用真实本机服务、Playwright 的隔离 HTTP 会话和临时 PostgreSQL。应用操作走正式接口。故障模拟只对测试自身启动的子进程生效，数据库中只额外使用临时行锁和只读查询。未改时钟、未启动模型、未连接外部服务。',
    '', '复测运行 node test/codex-recovery-audit.mjs'+(only?' '+only:'')+'。',''].join('\n'))
}
