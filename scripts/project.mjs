import {readFile} from 'node:fs/promises'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {edition} from './codex-startup.mjs'

// Only this checkout's interactive entry points opt in. Service processes,
// other checkouts and explicit server settings retain their own profiles.
export function projectLaunch(mode,args,env,configuredPort=''){
  const server=['NEXUS_DATA_DIR','NEXUS_UI_DIR','NEXUS_PORT','NEXUS_PUBLIC_ORIGIN',
    'NEXUS_PUBLIC_PROXY','NEXUS_WORKER_ID','NEXUS_CODEX_CHAT','CI'].some(key=>!!env[key])
  const desktop=!server&&configuredPort?edition(true,env.NEXUS_PREVIEW_PORT??configuredPort):undefined
  if(mode==='status'||mode==='stop')
    return {entry:'local',args:['--'+mode],profile:desktop?.profile}
  if(desktop)return {entry:'codex',args:['--preview',...args],port:desktop.port}
  if(mode==='workbench'||mode==='mac')
    return {entry:'local',build:true,args:['--today',...(mode==='workbench'?['--no-open']:[]),...args]}
  return {entry:'server',args:mode==='dev'?['--dev',...args]:args}
}

async function run(){
  const root=new URL('../',import.meta.url)
  process.chdir(fileURLToPath(root))
  const local=await readFile(new URL('.local/desktop-port',root),'utf8').catch(error=>{
    if(error.code!=='ENOENT')throw error
  })
  const plan=projectLaunch(process.argv[2],process.argv.slice(3),process.env,local?.trim())
  if(plan.profile)process.env.NEXUS_DATA_DIR=plan.profile
  if(plan.port)process.env.NEXUS_PREVIEW_PORT=String(plan.port)
  if(plan.build)await (await import('vite')).build()
  // Delegate in this process so Ctrl+C still reaches the original launcher
  // and its normal cleanup. Each CLI checks argv[1] before it starts.
  const target=new URL({codex:'scripts/codex-chat.mjs',local:'scripts/local.mjs',server:'server/main.ts'}[plan.entry],root)
  process.argv=[process.execPath,fileURLToPath(target),...plan.args]
  await import(target.href)
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  try{await run()}catch(error){console.error(error.message);process.exitCode=1}
}
