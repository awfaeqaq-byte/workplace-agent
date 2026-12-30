// Separate local profile, no model downloads and no inherited team integrations.
import {spawn} from 'node:child_process'
import {existsSync} from 'node:fs'
import {randomBytes} from 'node:crypto'
import {copyFile,mkdir,lstat,readFile,writeFile,readdir,unlink} from 'node:fs/promises'
import {join} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {setTimeout as wait} from 'node:timers/promises'
import {serviceOwner} from './service-identity.mjs'
import {serviceEntry,serviceHealth,serviceReadiness,schedulerLabel,temporaryServiceError} from './service-http.mjs'
import {codeRevision,edition,withLaunchLock} from './codex-startup.mjs'
import {createServer} from 'node:net'

const root=fileURLToPath(new URL('../',import.meta.url))
const preview=process.argv.includes('--preview')
const selected=edition(preview,process.env.NEXUS_PREVIEW_PORT)
const {ui,port}=selected
const profile=join(root,selected.profile)
const label=preview?'独立预览':'本机 Codex 工作区'
export const home='http://127.0.0.1:'+port
async function online(expectedPid){
  const conflict='端口 '+port+' 已有其他服务，未修改或停止它。'
  const health=await serviceHealth(port,{timeout:1200}).catch(error=>{
    if(temporaryServiceError(error))return
    if(error.code==='ERR_NEXUS_RESPONSE')throw Error(conflict)
    throw error
  })
  if(!health)return false
  let record
  try{record=JSON.parse(await readFile(join(profile,'service.json'),'utf8'))}
  catch(error){
    // app.listen completes immediately before the new record is published.
    if(expectedPid&&(error.code==='ENOENT'||error instanceof SyntaxError))return false
    throw Error(conflict)
  }
  if(expectedPid&&record?.pid!==expectedPid)return false
  if(health.instance!==record?.instance||record.port!==port||record.owner!==await serviceOwner(profile))throw Error(conflict)
  if(health.workers===2){
    try{await serviceEntry(port,{timeout:1800})}
    catch{throw Error(label+'的首页或入口资源不可用。请在任务结束后关闭原启动窗口，重新启动同一工作区。')}
  }
  return {workers:health.workers,runtime:health.runtime,build:record.build,pid:record.pid,
    pairingInstance:health.codexPairing==='instance'?health.instance:undefined}
}
export async function chatLink(meetings=false,peers=false){
  const current=await online()
  if(!current||current.workers!==2)throw Error('后台服务尚未就绪，请稍后打开。')
  for(const file of await readdir(profile)){
    if(!/^\.codex-pair-(?:[a-f0-9]{32}-)?[a-f0-9]{48}$/.test(file))continue
    const path=join(profile,file)
    const info=await lstat(path).catch(()=>null)
    if(info?.isFile()&&Date.now()-info.mtimeMs>90_000)await unlink(path).catch(()=>{})
  }
  const id=randomBytes(24).toString('hex')
  // Retain the old filename only for a previously launched service that
  // predates instance-bound pairing. New instances never read that format.
  const prefix=current.pairingInstance?current.pairingInstance+'-':''
  await writeFile(join(profile,'.codex-pair-'+prefix+id),'',{mode:0o600,flag:'wx'})
  return home+'/codex-pair/'+id+(meetings?'?to=meetings':peers?'?to=peers':'?to=home')
}

async function free(){
  // A slow or unrelated process must not cause a rebuild over a live UI.
  const socket=createServer(peer=>peer.destroy())
  await new Promise((resolve,reject)=>{
    socket.once('error',()=>reject(Error('端口 '+port+' 忙或尚未响应，原工作区保持不变。')))
    socket.listen(port,'127.0.0.1',()=>socket.close(resolve))
  })
}
async function waitForWorkers(service){
  const deadline=Date.now()+(service?55_000:15_000)
  do{
    if(service&&(service.exitCode!==null||service.signalCode))break
    const current=await online(service?.pid)
    if(current?.workers===2)return current
    await wait(250)
  }while(Date.now()<deadline)
  throw Error('后台进程未就绪。请检查启动窗口和本机数据库，稍后重试。')
}
async function ensureRunning(){
  const previous=await online()
  if(previous)return previous.workers===2?previous:waitForWorkers()
  await free()
  const {build}=await import('vite')
  const revision=await codeRevision(root)
  const dir=await lstat(join(root,ui)).catch(e=>{if(e.code!=='ENOENT')throw e})
  if(dir&&!dir.isDirectory())throw Error('前端构建位置必须是本机独立目录。')
  await build({envDir:false,build:{outDir:ui,emptyOutDir:true},logLevel:'warn',
    define:{'import.meta.env.NEXUS_PREVIEW_BUILD':JSON.stringify(preview?revision.slice(0,10):''),
      'import.meta.env.NEXUS_UI_BUILD':JSON.stringify(revision)}})
  // Bookmarks from the desktop preview must use the same hashed assets as /.
  if(preview){
    await mkdir(join(ui,'cloud'))
    await copyFile(join(ui,'index.html'),join(ui,'cloud','index.html'))
  }
  if(revision!==await codeRevision(root))throw Error('构建期间源码已更新，请重新启动获取一致的版本。')
  await free()
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>
    ['PATH','HOME','USER','LOGNAME','LANG','LC_ALL','TMPDIR','CODEX_HOME','SSL_CERT_FILE','SSL_CERT_DIR','NEXUS_CODEX_BIN','NEXUS_LIVEKIT_BIN','NEXUS_PEER_ORIGIN',
      'NEXUS_DESKTOP_MAX_STEPS','NEXUS_DESKTOP_VISION_PORT','NEXUS_DESKTOP_VISION_MODEL','NEXUS_FEISHU_APP_ID','NEXUS_FEISHU_APP_SECRET'].includes(k)))
  // A checkout can opt in once. No public endpoint is built into the app.
  if(env.NEXUS_PEER_ORIGIN===undefined){
    const local=await readFile(join(root,'.local','peer-origin'),'utf8').catch(e=>{
      if(e.code!=='ENOENT')throw e
    })
    if(local?.trim())env.NEXUS_PEER_ORIGIN=local.trim()
  }
  const service=spawn(process.execPath,['server/main.ts'],{cwd:root,stdio:'inherit',env:{
    ...env,NEXUS_CODEX_CHAT:'1',NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LIVE_MODEL:'0',NEXUS_BUILD_ID:revision,
    NEXUS_UI_DIR:ui,NEXUS_DATA_DIR:profile,NEXUS_PORT:String(port),
  }})
  for(const sig of ['SIGINT','SIGTERM'])process.once(sig,()=>{service.kill('SIGTERM')})
  try{
    const active=await waitForWorkers(service)
    console.log('保持本窗口运行。按 Ctrl+C 可停止本次工作台。')
    return active
  }catch(error){
    if(service.exitCode===null&&!service.signalCode)service.kill('SIGTERM')
    throw error
  }
}
async function describe(current){
  if(!current){console.log(label+'未运行 · '+home);return false}
  const valid=typeof current.build==='string'&&/^[a-f0-9]{64}$/.test(current.build)
  const match=valid&&current.build===await codeRevision(root)
  console.log(label+' · '+home+' · 后台 '+current.workers+'/2 · '+schedulerLabel(current.runtime)+' · '+(valid?'版本 '+current.build.slice(0,10):'未登记版本'))
  if(!match)console.log((valid?'运行版本与现有源码不同。':'这个进程没有可核对的构建记录。')+
    '原进程继续运行。请在结束任务后关闭原启动窗口再重开。'+(preview?'':'也可用 npm run codex:preview 打开独立新版。'))
  return serviceReadiness(current)==='READY'&&match
}
async function start(){
  process.umask(0o077)
  process.chdir(root)
  if(process.argv.includes('--status')){
    if(!await describe(await online()))process.exitCode=1
    return
  }
  await mkdir(profile,{recursive:true,mode:0o700})
  const stat=await lstat(profile)
  if(!stat.isDirectory()||stat.uid!==process.getuid?.()||stat.mode&0o077)throw Error('请检查独立工作区的权限。')
  const current=await withLaunchLock(profile,ensureRunning)
  await describe(current)
  if(preview)console.log('预览数据独立保存，不会导入原工作区的对话、文件或授权。')
  const meetings=process.argv.includes('--meetings')
  console.log(meetings?'会议管家已就绪。默认本机提炼纪要，单独确认后才向 Codex 发送本次原文。':'Nexus 已开启 Codex 对话模式。主动发送给模型的内容将联网处理并消耗账号额度。')
  if(!process.argv.includes('--no-open')){
    const url=await chatLink(meetings,process.argv.includes('--peers'))
    const chrome=meetings&&process.platform==='darwin'&&existsSync('/Applications/Google Chrome.app')
    const browser=spawn(process.platform==='darwin'?'/usr/bin/open':'xdg-open',chrome?['-a','Google Chrome',url]:[url],{stdio:'ignore'})
    browser.on('error',()=>console.error('无法打开浏览器，请检查系统默认浏览器。'))
  }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{await start()}catch(e){console.error(e.message);process.exitCode=1}
}
