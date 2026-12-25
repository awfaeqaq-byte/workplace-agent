import {spawn} from 'node:child_process'
import {open,readFile,access,mkdir,unlink,stat} from 'node:fs/promises'
import {resolve,join} from 'node:path'
import {createServer} from 'node:net'
import {setTimeout as delay} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'
import {serviceOwner} from './service-identity.mjs'

export const root=fileURLToPath(new URL('../',import.meta.url))
const profile=resolve(root,process.env.NEXUS_DATA_DIR || '.local/dev')
const runFile=join(profile,'service.json')
const lockFile=join(profile,'launcher.lock')
const logFile=join(profile,'service.log')
const url=port=>`http://127.0.0.1:${port}/`
const entryUrl=run=>run.href+(process.argv.includes('--assistant')?'#/assistant':'')
const validPort=p=>Number.isInteger(p)&&p>=1024&&p<=65535
async function current(){
  let run
  try{
    run=JSON.parse(await readFile(runFile,'utf8'))
    if(!validPort(run.port)|| !/^[a-f0-9]{32}$/.test(run.instance) || !/^[a-f0-9]{64}$/.test(run.secret))return
  }catch{return}
  if(run.owner!==await serviceOwner(profile))throw Error('服务记录不属于当前目录。请使用原目录启停，或完整解压一份未启动的演示包。')
  try{
    const r=await fetch(url(run.port)+'v1/health',{redirect:'error',signal:AbortSignal.timeout(1500)})
    const data=await r.json()
    if(data.application==='nexus-workbench' && data.instance===run.instance)
      return {...run,workers:data.workers,href:url(run.port)}
  }catch{}
}
async function available(){
  const first=Number(process.env.NEXUS_PORT || 4321)
  if(!validPort(first))throw Error('Invalid local port')
  for(let port=first;port<=Math.min(first+(process.env.NEXUS_PORT?0:20),65535);port++){
    const server=createServer()
    const ok=await new Promise(done=>server.once('error',()=>done(false)).listen(port,'127.0.0.1',()=>done(true)))
    if(ok){await new Promise(done=>server.close(done));return port}
  }
  throw Error('未找到可用的本机端口。可设置 NEXUS_PORT 另选端口。')
}
async function gate(){
  await mkdir(profile,{recursive:true,mode:0o700})
  for(let n=0;n<480;n++){
    try{
      const fd=await open(lockFile,'wx',0o600)
      await fd.writeFile(String(process.pid))
      await fd.close()
      return
    }catch(err){
      if(err.code!=='EEXIST')throw err
      const info=await stat(lockFile).catch(()=>null)
      if(info && Date.now()-info.mtimeMs>2000){
        const owner=Number(await readFile(lockFile,'utf8').catch(()=>''))
        if(Number.isInteger(owner)&&owner>0)try{process.kill(owner,0)}catch(e){if(e.code==='ESRCH')await unlink(lockFile).catch(()=>{})}
        if(!owner&&Date.now()-info.mtimeMs>120000)await unlink(lockFile).catch(()=>{})
      }
      await delay(250)
    }
  }
  throw Error('另一个启动操作尚未完成。请稍后重试。')
}
async function start(){
  let run=await current()
  if(run?.workers===2)return run
  let child,err
  if(!run){
    await access(join(root,'dist','index.html'))
    await access(join(root,'node_modules','fastify','package.json'))
    const port=await available()
    const log=await open(logFile,'a',0o600)
    try{
      child=spawn(process.execPath,['server/main.ts'],{cwd:root,detached:true,windowsHide:true,
        env:{...process.env,NEXUS_PORT:String(port),NEXUS_DATA_DIR:profile},
        stdio:['ignore',log.fd,log.fd]})
      child.on('error',e=>{err=e})
      child.unref()
    }finally{await log.close()}
  }
  const startTime=Date.now()
  while(Date.now()-startTime<110000){
    await delay(220)
    run=await current()
    if(run?.workers===2)return run
    if(err)throw err
    if(child && child.exitCode!==null)break
  }
  throw Error('Nexus 未完成启动，请查看日志 '+logFile)
}
async function stop(){
  const run=await current()
  if(!run){console.log('此目录没有正在运行的 Nexus 服务。');return}
  const res=await fetch(run.href+'v1/local/shutdown',{method:'POST',redirect:'error',signal:AbortSignal.timeout(5000),
    headers:{'x-nexus-control':run.secret,'content-type':'application/json'},body:'{}'})
  if(!res.ok)throw Error('停止请求未确认。请核对正在运行的工作目录。')
  const startTime=Date.now()
  while(Date.now()-startTime<40000){
    const next=await readFile(runFile,'utf8').catch(()=>'')
    if(!next.includes(run.instance)){console.log('已停止本目录的 Nexus 和本地数据库。');return}
    await delay(175)
  }
  throw Error('请检查服务日志，数据库还在关闭。')
}
async function main(){
  if(process.argv.includes('--status')){
    const run=await current()
    console.log(run?`${entryUrl(run)}  PostgreSQL  Worker × ${run.workers}`:'当前未运行')
    if(!run)process.exitCode=1
    return
  }
  await gate()
  try{
    if(process.argv.includes('--stop'))return await stop()
    console.log('正在启动 Nexus，首次初始化本地数据库可能需要一些时间…')
    const href=entryUrl(await start())
    console.log('Nexus 就绪  '+href+'  ·  两个后台进程在线')
    if(!process.argv.includes('--no-open')&&process.platform==='win32'){
      const openBrowser=spawn('explorer.exe',[href],{windowsHide:true,stdio:'ignore',detached:true})
      openBrowser.on('error',()=>console.log('请在浏览器中打开 '+href))
      openBrowser.unref()
    }
  }finally{await unlink(lockFile).catch(()=>{})}
}
if(resolve(process.argv[1]??'.')===fileURLToPath(import.meta.url)){
  main().catch(e=>{console.error(e.message);process.exitCode=1})
}
