import {fork} from 'node:child_process'
import {superviseWorkers} from './runtime/workers.ts'
import { readFile, rename, writeFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { createServer } from 'node:net'
import { randomBytes } from 'node:crypto'
import { openCluster, localRoot } from './postgres.ts'
import { initSchema } from './store.ts'
import { createApi } from './api.ts'
import { serviceOwner } from '../scripts/service-identity.mjs'

const port=Number(process.env.NEXUS_PORT??4321)
if(!Number.isInteger(port)||port<1024||port>65535)throw Error('无效的本机端口')
// The startup reservation is not an HTTP server. Reject early probes so that
// unread requests cannot keep guard.close() pending during the handover.
const guard=createServer(socket=>socket.destroy())
const workers=superviseWorkers(id=>fork(new URL('./worker.ts',import.meta.url),[],{
  env:{...process.env,NEXUS_WORKER_ID:id},windowsHide:true,stdio:['ignore','inherit','inherit','ipc']
}))
const runfile=join(localRoot,'service.json')
const secret=randomBytes(32).toString('hex')
const instance=randomBytes(16).toString('hex')
let db:Awaited<ReturnType<typeof openCluster>>|undefined
let app:Awaited<ReturnType<typeof createApi>>|undefined
const finished=Promise.withResolvers<void>()
let stopping=false
function stop(){stopping=true;finished.resolve()}
function lost(){
  console.error('本地服务锁连接中断，工作台正在停止。')
  process.exitCode=1
  stop()
}
// Install before initdb. Signals request one ordered shutdown, never a second
// flow racing an unfinished startup or a newer process in the same directory.
for(const signal of ['SIGINT','SIGTERM','SIGHUP','SIGBREAK'] as const)process.on(signal,stop)
async function clearRecord(){
  const data=await readFile(runfile,'utf8').catch((error:NodeJS.ErrnoException)=>{
    if(error.code!=='ENOENT')throw error
  })
  if(!data)return
  const record=JSON.parse(data)
  if(record.instance===instance&&record.pid===process.pid)await unlink(runfile)
}
async function start(){
  await new Promise<void>((ok,fail)=>guard.once('error',fail).listen(port,'127.0.0.1',ok))
  if(stopping)return
  db=await openCluster({onStopped:clearRecord})
  if(db.lost.aborted)return lost()
  db.lost.addEventListener('abort',lost,{once:true})
  if(stopping)return
  await initSchema(db.pool)
  const owner=await serviceOwner(localRoot)
  if(stopping)return
  app=await createApi(db.pool,port,workers.count,instance,owner)
  app.post('/v1/local/shutdown',async(req,reply)=>{
    if(req.headers['x-nexus-control']!==secret)return reply.code(404).send({})
    setTimeout(stop,80)
    return {closing:true}
  })
  await new Promise<void>(ok=>guard.close(()=>ok()))
  if(stopping)return
  await app.listen({host:'127.0.0.1',port})
  if(stopping)return
  workers.start()
  const buildId=process.env.NEXUS_BUILD_ID
  const build=buildId&&/^[a-f0-9]{64}$/.test(buildId)?buildId:undefined
  const pending=runfile+'.'+instance+'.pending'
  try{
    await writeFile(pending,JSON.stringify({pid:process.pid,port,secret,instance,owner,build}),{mode:0o600,flag:'wx'})
    if(stopping)return
    await rename(pending,runfile)
  }finally{await unlink(pending).catch(()=>{})}
  console.log(`Nexus 企业 AI 管家  ·  http://127.0.0.1:${port}  ·  主动调查与演示工作台`)
}
try{
  await start()
  await finished.promise
}catch(error){
  console.error(error)
  process.exitCode=1
}finally{
  stopping=true
  if(guard.listening)guard.close()
  const drained=await Promise.allSettled([app?.close(),workers.close()])
  if(drained.some(result=>result.status==='rejected')){
    console.error('部分后台服务未能完成停机。')
    process.exitCode=1
  }
  try{await db?.stop()}catch{
    console.error('数据库或运行记录清理未完成，请检查工作区状态。')
    process.exitCode=1
  }
}
