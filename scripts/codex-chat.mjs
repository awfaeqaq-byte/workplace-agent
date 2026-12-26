// Separate local profile, no model downloads and no inherited team integrations.
import {spawn} from 'node:child_process'
import {existsSync} from 'node:fs'
import {randomBytes} from 'node:crypto'
import {mkdir,lstat,readFile,writeFile,readdir,unlink} from 'node:fs/promises'
import {join} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {setTimeout as wait} from 'node:timers/promises'
import {serviceOwner} from './service-identity.mjs'
import {serviceHealth,temporaryServiceError} from './service-http.mjs'

const root=fileURLToPath(new URL('../',import.meta.url))
const ui='.local/codex-dist'
const profile=join(root,'.local/codex-profile')
const port=4322
export const home='http://127.0.0.1:'+port
async function online(expectedPid){
  const conflict='端口 4322 已有其他服务，请检查。'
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
  return true
}
export async function chatLink(meetings=false){
  if(!await online())throw Error('Nexus Codex 尚未启动。')
  for(const file of await readdir(profile)){
    if(!/^\.codex-pair-[a-f0-9]{48}$/.test(file))continue
    const path=join(profile,file)
    const info=await lstat(path).catch(()=>null)
    if(info?.isFile()&&Date.now()-info.mtimeMs>90_000)await unlink(path).catch(()=>{})
  }
  const id=randomBytes(24).toString('hex')
  await writeFile(join(profile,'.codex-pair-'+id),'',{mode:0o600,flag:'wx'})
  return home+'/codex-pair/'+id+(meetings?'?to=meetings':'')
}

async function start(){
  process.umask(0o077)
  process.chdir(root)
  await mkdir(profile,{recursive:true,mode:0o700})
  const stat=await lstat(profile)
  if(!stat.isDirectory()||stat.uid!==process.getuid?.()||stat.mode&0o077)throw Error('请检查独立工作区的权限。')
  if(!await online()){
    const {build}=await import('vite')
    await build({build:{outDir:ui,emptyOutDir:true},logLevel:'warn'})
    const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>
      ['PATH','HOME','USER','LOGNAME','LANG','LC_ALL','TMPDIR','CODEX_HOME','SSL_CERT_FILE','SSL_CERT_DIR','NEXUS_CODEX_BIN','NEXUS_LIVEKIT_BIN'].includes(k)))
    const service=spawn(process.execPath,['server/main.ts'],{cwd:root,stdio:'inherit',env:{
      ...env,NEXUS_CODEX_CHAT:'1',NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LIVE_MODEL:'0',
      NEXUS_UI_DIR:ui,NEXUS_DATA_DIR:profile,NEXUS_PORT:String(port),
    }})
    for(const sig of ['SIGINT','SIGTERM'])process.once(sig,()=>{service.kill('SIGTERM')})
    let ready=false
    for(let n=0;n<180;n++){
      await wait(250)
      if(service.exitCode!==null||service.signalCode)break
      if(await online(service.pid)){ready=true;break}
    }
    if(!ready){service.kill('SIGTERM');throw Error('启动失败，请检查本机端口和数据库。')}
    console.log('保持本窗口运行。按 Ctrl+C 可停止本次工作台。')
  }
  const meetings=process.argv.includes('--meetings')
  console.log(meetings?'会议管家已就绪。默认本机提炼纪要，单独确认后才向 Codex 发送本次原文。':'Nexus 已开启 Codex 对话模式。主动发送给模型的内容将联网处理并消耗账号额度。')
  if(!process.argv.includes('--no-open')){
    const url=await chatLink(meetings)
    const chrome=meetings&&process.platform==='darwin'&&existsSync('/Applications/Google Chrome.app')
    const browser=spawn(process.platform==='darwin'?'/usr/bin/open':'xdg-open',chrome?['-a','Google Chrome',url]:[url],{stdio:'ignore'})
    browser.on('error',()=>console.error('无法打开浏览器，请检查系统默认浏览器。'))
  }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await start()
