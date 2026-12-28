// Do not exercise the user's own runtime, browser or model.
import assert from 'node:assert/strict'
import {mkdtempDisposable,readFile,access} from 'node:fs/promises'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {createServer} from 'node:net'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {serviceHealth} from '../scripts/service-http.mjs'
import pg from 'pg'

await using profile=await mkdtempDisposable(join(tmpdir(),'nx-boot-'))
process.env.NEXUS_DATA_DIR=profile.path
const {localRoot,connection,openCluster}=await import('../server/postgres.ts')
assert.equal(localRoot,profile.path)
const record=join(profile.path,'service.json'),pid=join(profile.path,'pgdata','postmaster.pid')
const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith('NEXUS_')||k==='NEXUS_UI_DIR'))
const reserve=createServer()
reserve.listen(0,'127.0.0.1')
await once(reserve,'listening')
const port=reserve.address().port
await new Promise(ok=>reserve.close(ok))
Object.assign(env,{NEXUS_PORT:String(port),NEXUS_DATA_DIR:profile.path,NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LIVE_MODEL:'0'})
async function run(args,work){
  const child=spawn(process.execPath,[...args,'server/main.ts'],{env,stdio:['ignore','ignore','inherit']})
  const exited=once(child,'close')
  const forced=setTimeout(()=>child.kill('SIGKILL'),35000)
  try{
    await work?.(child)
    return await exited
  }finally{
    if(child.exitCode===null&&child.signalCode===null)child.kill('SIGTERM')
    await exited
    clearTimeout(forced)
  }
}
const missing=async file=>assert.rejects(access(file),{code:'ENOENT'})
async function ready(child){
  const deadline=Date.now()+20000
  while(child.exitCode===null&&Date.now()<deadline){
    const info=await serviceHealth(port,{timeout:800}).catch(()=>undefined)
    if(info?.workers===2&&info.runtime==='ready'){
      assert.equal(JSON.parse(await readFile(record,'utf8')).instance,info.instance)
      return info.instance
    }
    await wait(80)
  }
  throw Error('未能启动测试服务')
}
try{
  if(process.platform!=='win32'){
    env.NEXUS_TEST_STARTUP=profile.path
    const result=await run(['--import','./test/fixtures/stop-during-startup.mjs'])
    delete env.NEXUS_TEST_STARTUP
    assert.equal(await readFile(join(profile.path,'sent'),'utf8'),'term')
    await missing(record)
    await missing(pid)
    assert.deepEqual(result,[0,null])
    console.log('PASS 启动期终止后服务未发布，数据库已正常关闭')
  }
  let initial
  const lost=await run([],async child=>{
    initial=await ready(child)
    const db=new pg.Client(await connection())
    db.on('error',()=>{})
    await db.connect()
    try{
      const {rows}=await db.query("SELECT pid FROM pg_locks WHERE locktype='advisory' AND granted AND classid=0 AND objid=692014")
      assert.equal(rows.length,1)
      await db.query('SELECT pg_terminate_backend($1)',[rows[0].pid])
    }finally{await db.end().catch(()=>{})}
  })
  assert.deepEqual(lost,[1,null])
  await missing(record)
  await missing(pid)
  console.log('PASS 原实例失去独占连接后退出，不继续分配任务')
  const final=await run([],async child=>{
    assert.notEqual(await ready(child),initial)
    if(process.platform==='win32'){
      const {serviceShutdown}=await import('../scripts/service-http.mjs')
      await serviceShutdown(port,JSON.parse(await readFile(record,'utf8')).secret)
    }else child.kill('SIGTERM')
  })
  assert.deepEqual(final,[0,null])
  await missing(record)
  await missing(pid)
  console.log('PASS 同一工作区再次启动与正常关停')
}finally{
  if(await access(pid).then(()=>true,()=>false)){
    const cleanup=await openCluster()
    await cleanup.stop()
  }
}
