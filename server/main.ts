import { fork, type ChildProcess } from 'node:child_process'
import { writeFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { createServer } from 'node:net'
import { randomBytes } from 'node:crypto'
import { openCluster, localRoot } from './postgres.ts'
import { initSchema } from './store.ts'
import { createApi } from './api.ts'
import { serviceOwner } from '../scripts/service-identity.mjs'
import { setTimeout as wait } from 'node:timers/promises'

const port=Number(process.env.NEXUS_PORT??4321)
if(!Number.isInteger(port)||port<1024||port>65535)throw Error('无效的本机端口')
// The startup reservation is not an HTTP server. Reject early probes so that
// unread requests cannot keep guard.close() pending during the handover.
const guard=createServer(socket=>socket.destroy())
await new Promise<void>((ok,fail)=>guard.once('error',fail).listen(port,'127.0.0.1',ok))
const db=await openCluster()
const workers=new Map<string,ChildProcess>()
const live=new Set<string>()
let ending=false
let app:Awaited<ReturnType<typeof createApi>>|undefined
const runfile=join(localRoot,'service.json')
const secret=randomBytes(32).toString('hex')
const instance=randomBytes(16).toString('hex')
const bringUp=(id:string)=>{
  if(ending)return
  const child=fork(new URL('./worker.ts',import.meta.url),[],{
    env:{...process.env,NEXUS_WORKER_ID:id},windowsHide:true,stdio:['ignore','inherit','inherit','ipc']
  })
  workers.set(id,child)
  child.on('message',msg=>{if(msg==='ready')live.add(id)})
  child.once('exit',()=>{
    workers.delete(id);live.delete(id)
    if(!ending)setTimeout(()=>bringUp(id),1200)
  })
}
async function close(){
  if(ending)return
  ending=true
  if(guard.listening)guard.close()
  await app?.close().catch(()=>{})
  await Promise.all([...workers.values()].map(async child=>{
    if(!child.connected)return
    const exited=new Promise<void>(ok=>child.once('exit',()=>ok()))
    child.send('stop')
    await Promise.race([exited,wait(3500,undefined,{ref:false})])
    if(child.exitCode===null && child.connected)child.kill('SIGTERM')
  }))
  await db.stop()
  await unlink(runfile).catch(()=>{})
}
for(const sig of ['SIGINT','SIGTERM','SIGHUP','SIGBREAK'] as const)process.on(sig,()=>void close())
try{
  await initSchema(db.pool)
  const owner=await serviceOwner(localRoot)
  bringUp('A')
  bringUp('B')
  app=await createApi(db.pool,port,()=>live.size,instance,owner)
  app.post('/v1/local/shutdown',async(req,reply)=>{
    if(req.headers['x-nexus-control']!==secret)return reply.code(404).send({})
    setTimeout(()=>void close(),80)
    return {closing:true}
  })
  await new Promise<void>(ok=>guard.close(()=>ok()))
  await app.listen({host:'127.0.0.1',port})
  const buildId=process.env.NEXUS_BUILD_ID
  // A local launcher can tell which sources its running process was built from.
  // This marker is informational only and is never a session or shutdown key.
  const build=buildId&&/^[a-f0-9]{64}$/.test(buildId)?buildId:undefined
  await writeFile(runfile,JSON.stringify({pid:process.pid,port,secret,instance,owner,build}),{mode:0o600})
  console.log(`Nexus 企业 AI 管家  ·  http://127.0.0.1:${port}  ·  主动调查与演示工作台`)
}catch(e){
  console.error(e)
  await close()
  process.exitCode=1
}
