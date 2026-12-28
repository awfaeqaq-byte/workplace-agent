// A worker with a healthy PID and an unresponsive event loop must not be
// counted forever. No stop signals are sent outside the private test tree.
import assert from 'node:assert/strict'
import {mkdtempDisposable,readFile,writeFile} from 'node:fs/promises'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {createServer} from 'node:net'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as wait} from 'node:timers/promises'
import {serviceHealth} from '../scripts/service-http.mjs'

await using profile=await mkdtempDisposable(join(tmpdir(),'nx-supervision-'))
const server=createServer()
server.listen(0,'127.0.0.1')
await once(server,'listening')
const port=server.address().port
await new Promise(done=>server.close(done))
const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith('NEXUS_')||k==='NEXUS_UI_DIR'))
Object.assign(env,{NEXUS_DATA_DIR:profile.path,NEXUS_TEST_STALL:profile.path,NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LIVE_MODEL:'0',NEXUS_PORT:String(port)})
const app=spawn(process.execPath,['--import','./test/fixtures/stalled-worker.mjs','server/main.ts'],{env,stdio:['ignore','ignore','inherit']})
const exit=once(app,'close')
const ready=async(count,ms,instance)=>{
  const until=Date.now()+ms
  while(app.exitCode===null&&Date.now()<until){
    const reply=await serviceHealth(port,{timeout:1000}).catch(()=>undefined)
    if(reply&&instance)assert.equal(reply.instance,instance)
    if(reply?.workers===count)return reply.instance
    await wait(100)
  }
  assert.fail('后台未在 '+ms+' ms 内进入 '+count+'/2')
}
const starts=async()=>readFile(join(profile.path,'started.log'),'utf8')
try{
  const instance=await ready(2,30000)
  assert.equal(await starts(),'A\n')
  await writeFile(join(profile.path,'stall.next'),'')
  const start=Date.now()
  await ready(1,12000,instance)
  await ready(2,15000,instance)
  assert.equal(await starts(),'A\nA\n')
  assert.ok(Date.now()-start<27000)
  console.log('PASS 实际后台进程失去响应，健康状态降级后新进程就绪，API 保持原实例')
}finally{
  if(app.exitCode===null)app.kill('SIGTERM')
  const [code]=await exit
  assert.equal(code,0)
}
