// No launchd/systemd interaction. Every child and PG cluster is owned by this
// test and lives under a fresh private directory, on a loopback port.
import assert from 'node:assert/strict'
import {spawn,execFile} from 'node:child_process'
import {access,mkdtempDisposable,readFile,readdir,stat,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createServer} from 'node:net'
import {once} from 'node:events'
import {promisify} from 'node:util'
import {setTimeout as wait} from 'node:timers/promises'
import {randomBytes} from 'node:crypto'
import pg from 'pg'
import {classify,createLog} from '../scripts/service-config.mjs'
import {serviceHealth,temporaryServiceError} from '../scripts/service-http.mjs'

if(!['darwin','linux'].includes(process.platform))throw Error('This foreground smoke test requires macOS or Linux.')
const exec=promisify(execFile)
await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-ops & local-'))
const profile=join(dir.path,'数据 & Work')
const canary=randomBytes(32).toString('hex')
const probe=createServer()
probe.listen(0,'127.0.0.1')
await once(probe,'listening')
const port=probe.address().port
assert.notEqual(port,4321)
const site='http://127.0.0.1:'+port
const ui=process.env.NEXUS_UI_DIR||'dist'
await access(join(ui,'index.html'))
const env={...process.env,NEXUS_DATA_DIR:profile,NEXUS_PORT:String(port),NEXUS_UI_DIR:ui,
  NEXUS_BRIDGE_TEST_TOKEN:canary,NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LIVE_MODEL:'0'}
for(const key of ['NEXUS_PUBLIC_ORIGIN','NEXUS_PUBLIC_PROXY','NEXUS_BRIDGE_CONFIG','NEXUS_FORM_CONFIG','NEXUS_LOCAL_REVIEW'])delete env[key]
const cli='scripts/service.mjs'
const run=async(command,overrides={},expected=0)=>{
  const result=await exec(process.execPath,[cli,command],{env:{...env,...overrides},timeout:80000}).catch(e=>e)
  assert.equal(result.code??0,expected,'command '+command+' '+result.stdout.slice(0,100))
  assert(!result.stdout.includes(canary))
  return result.stdout
}
const forever=async(test,limit=50000,interval=220)=>{
  const end=Date.now()+limit
  while(Date.now()<end){if(await test())return;await wait(interval)}
  assert.fail('timeout')
}
let supervisor,pool,output='',closed
const launch=async(first=false)=>{
  let duringInit=0
  const offset=output.length
  supervisor=spawn(process.execPath,[cli,'run'],{env,stdio:['ignore','pipe','pipe']})
  closed=once(supervisor,'close')
  supervisor.stdout.on('data',c=>output+=c)
  supervisor.stderr.on('data',c=>output+=c)
  await forever(async()=>{
    if(supervisor.exitCode!==null)throw Error(output.slice(-200))
    // Deliberately poll immediately, including while the startup port guard is
    // active. A guard retaining unread HTTP connections used to block forever.
    const health=await serviceHealth(port,{timeout:900}).catch(e=>{
      if(!temporaryServiceError(e))throw e
      if(['ECONNRESET','ECONNABORTED','EPIPE'].includes(e.code))duringInit++
      return null
    })
    return health?.workers===2
  },30000,35)
  if(first)assert(duringInit>0,'never probed the temporary startup listener')
  assert.match(await run('check'),/READY.*PostgreSQL.*2\/2/)
  await forever(async()=>output.slice(offset).includes('READY '),8000)
}
let cookie
const api=async(path,body)=>{
  const result=await fetch(site+'/v1/'+path,{method:body?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(5000),
    headers:{...(cookie?{cookie}:{}),'x-session-revision':'1','content-type':'application/json'},
    body:body?JSON.stringify(body):undefined})
  if(!cookie)cookie=result.headers.getSetCookie()[0].split(';')[0]
  assert.equal(result.status,200,path)
  return result.json()
}
try{
  const xml=await run('launchd')
  assert.match(xml,/数据 &amp; Work/)
  assert.match(xml,/SuccessfulExit/)
  assert.match(xml,/ProgramArguments/)
  assert(!xml.includes(canary))
  const unit=await run('systemd')
  assert.match(unit,/Restart=on-failure/)
  assert.match(unit,/KillMode=mixed/)
  assert(!unit.includes(canary))
  const path=join(dir.path,'example.plist')
  await writeFile(path,xml)
  if(process.platform==='darwin')await exec('/usr/bin/plutil',['-lint',path])
  await assert.rejects(access(profile))
  const event=createLog(dir.path,260)
  for(let i=0;i<50;i++)event(classify('private SQL '+canary))
  for(const f of ['operations.log','operations.log.1']){
    assert((await stat(join(dir.path,f))).size<=260)
    assert.equal((await stat(join(dir.path,f))).mode&0o077,0)
    assert(!String(await readFile(join(dir.path,f))).includes(canary))
  }
  console.log('PASS 仅生成文本定义，未安装或注册。白名单日志脱敏与滚动通过。')
  assert.match(await run('run',{},1),/PORT/)
  await new Promise(resolve=>probe.close(resolve))
  await launch(true)
  console.log('PASS 启动期间反复请求健康接口，临时监听器拒绝早到探测后可正常交接。')
  const info=await api('session')
  assert.equal(info.actor,'director')
  const first=await api('health')
  assert.match(await run('run',{},1),/DB_LOCK/)
  const other=port===65535?port-1:port+1
  assert.match(await run('stop',{NEXUS_PORT:String(other)},1),/MISMATCH/)
  assert.equal((await api('health')).instance,first.instance)
  console.log('PASS 端口冲突异常退出后普通子进程重试成功。同目录双启和错误端口停机被阻止。')
  process.env.NEXUS_DATA_DIR=profile
  const {connection}=await import('../server/postgres.ts')
  const {WorkFiles}=await import('../server/agent/files.ts')
  pool=new pg.Pool(await connection())
  const {rows:[{tenant}]}=await pool.query("SELECT id AS tenant FROM sessions WHERE actor='director'")
  const files=new WorkFiles(pool,{tenant,actor:'director',rev:1})
  const [file]=await files.put('Nexus-检查.md',Buffer.from('本机重启测试 '+canary))
  await pool.end();pool=undefined
  const reviewAt=new Date(Date.now()+7000).toISOString()
  await api('live',{op:'create',input:{goal:'核对停机期间报告',urls:[],query:'',notes:'设备换线前需审核。',reviewAt,everyMinutes:1440}})
  await forever(async()=>(await api('live')).jobs[0].status==='active',5000)
  const job=(await api('live')).jobs[0]
  assert(!job.reviewedAt)
  supervisor.kill('SIGTERM')
  assert.equal((await closed)[0],0)
  const postmaster=join(profile,'pgdata','postmaster.pid')
  await assert.rejects(access(postmaster))
  await assert.rejects(access(join(profile,'service.json')))
  assert.match(await run('check',{},1),/MISSING/)
  await wait(Math.max(0,Date.parse(reviewAt)-Date.now()+100))
  await launch()
  assert.notEqual((await api('health')).instance,first.instance)
  pool=new pg.Pool(await connection())
  const stats=await pool.query('SELECT deadlocks FROM pg_stat_database WHERE datname=current_database()')
  assert.equal(Number(stats.rows[0].deadlocks),0)
  await pool.end();pool=undefined
  assert.equal((await api('bridge/reports')).files[0].version,file.version)
  const report=await api('bridge/reports',{name:file.name,version:file.version})
  assert.equal(report.text,'本机重启测试 '+canary)
  await forever(async()=>(await api('live')).jobs[0].reviewedAt===reviewAt,15000).catch(async e=>{
    const {status,nextAt,reviewAt:due,reviewedAt,rev}= (await api('live')).jobs[0]
    console.warn('review state',{status,nextAt,due,reviewedAt,rev,expected:reviewAt,now:new Date().toISOString()},output)
    throw e
  })
  const current=(await api('live')).jobs[0]
  assert.equal(current.id,job.id)
  assert.equal(current.runs.length,job.runs.length+1)
  assert(Date.parse(current.pendingDue?.at)>=Date.parse(reviewAt))
  assert.match(current.pendingDue.text,/约定复查/)
  console.log('PASS SIGTERM 安全停止 PostgreSQL。重启保留同一角色、报告版本和职责，停机期间到点的提醒补查一次。')
  assert.match(await run('stop'),/STOPPED/)
  assert.equal((await closed)[0],0)
  await assert.rejects(access(postmaster))
  const logs=(await readdir(profile)).filter(n=>n.endsWith('.log'))
  assert.deepEqual(logs,['operations.log'])
  const log=String(await readFile(join(profile,'operations.log')))
  assert(!log.includes(canary)&&!output.includes(canary))
  assert.match(log,/READY/)
  assert.match(log,/END/)
  assert(!log.includes('SELECT')&&!log.includes('PGPASSWORD'))
  console.log('PASS 按目录、端口和实例核实后停机，未输出原始日志、会话凭据或业务资料。')
}finally{
  if(probe.listening)probe.close()
  await pool?.end()
  if(supervisor&&supervisor.exitCode===null&&!supervisor.signalCode){supervisor.kill('SIGTERM');await closed}
}
