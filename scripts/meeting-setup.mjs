// Only install downloads public artifacts. Verification uses disposable services,
// synthetic speech and test doubles for the user microphone, app audio and CLI.
import {spawn,execFileSync} from 'node:child_process'
import {existsSync} from 'node:fs'
import {readdir} from 'node:fs/promises'
import {isAbsolute,dirname} from 'node:path'
import {localLiveKit,liveKitVersion} from './install-livekit.mjs'

process.chdir(dirname(import.meta.dirname))
const [mode,...flags]=process.argv.slice(2)
const mac=process.platform==='darwin'
function nativeSupported(){
  if(!mac||flags.includes('--skip-native'))return false
  const [major,minor]=execFileSync('/usr/bin/sw_vers',['-productVersion'],{encoding:'utf8'}).split('.').map(Number)
  return major>14||major===14&&minor>=2
}
const binary=process.env.NEXUS_LIVEKIT_BIN||localLiveKit
const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^NEXUS_|^PG[A-Z]+$|^DATABASE_URL$|^OPENAI_|^ANTHROPIC_|^OLLAMA_|^AZURE_OPENAI_/i.test(key)))
Object.assign(env,{NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LIVE_MODEL:'0',NEXUS_UI_DIR:'.local/meeting-verify-dist',NEXUS_LIVEKIT_BIN:binary})
async function run(...args){
  console.log('\n→ node '+args.join(' '))
  await new Promise((ok,fail)=>{
    const proc=spawn(process.execPath,args,{env,stdio:'inherit'})
    proc.on('error',fail)
    proc.on('exit',(code,signal)=>code===0?ok():fail(Error('检查未通过，停止在 '+args[0]+' ('+(signal||code)+')')))
  })
}
async function check(){
  if(!['install','check','verify'].includes(mode)||flags.some(f=>f!=='--skip-native'&&!(mode==='install'&&f==='--mirror')))
    throw Error('用法 npm run meetings:install [-- --mirror]、meetings:check 或 meetings:verify。可加 -- --skip-native 跳过可选的 Mac 应用听会。')
  if(!isAbsolute(binary))throw Error('请使用 LiveKit Server 的绝对路径。')
  const native=nativeSupported()
  if(mode==='install'){
    await run('scripts/meeting-speech.mjs','install','--accurate','--punctuation',...flags.filter(f=>f==='--mirror'))
    if(!process.env.NEXUS_LIVEKIT_BIN&&!existsSync(binary))await run('scripts/install-livekit.mjs')
    if(native)await run('scripts/meeting-mac.mjs','install')
  }else await run('scripts/meeting-speech.mjs','check')
  if(!existsSync(binary))throw Error('未找到本机会议室组件。请运行 node scripts/install-livekit.mjs 或设置 NEXUS_LIVEKIT_BIN。')
  const version=execFileSync(binary,['--version'],{encoding:'utf8',timeout:5000,env}).trim()
  if(!version.split(/\s+/).includes(liveKitVersion))throw Error('验收使用 LiveKit Server '+liveKitVersion+'，请核对本机版本。')
  console.log('本机会议室已就绪 · '+version)
  if(native&&mode!=='install')await run('scripts/meeting-mac.mjs','check')
  if(!native)console.log('跳过 Mac 应用听会。其他方式可单独使用。')
  if(mode!=='verify')return
  const list=(await readdir('test')).filter(n=>/^(?:meeting-|mac-dual-|mac-silence|livekit|vexa-|local-web).*\.test\.ts$/.test(n)).sort()
  await run('--test','--test-concurrency=1',...list.map(n=>'test/'+n))
  await run('node_modules/vite/bin/vite.js','build','--outDir',env.NEXUS_UI_DIR,'--emptyOutDir','--logLevel','warn')
  const suites=['meeting-room-browser','meeting-triage-browser','meeting-minutes-browser','meeting-minutes-migration','meeting-minutes-followup','meeting-followup-browser','meeting-minutes-corrections','meeting-recovery-browser','meeting-deadline-browser','meeting-entry-browser','meeting-transcript-only-browser','meeting-guests-browser','meeting-leave-browser','livekit-browser','livekit-lifecycle','meeting-leave-livekit']
  if(mac)suites.push('meeting-audio-browser','meeting-speech-dual-browser','meeting-livekit-e2e')
  if(native)suites.push('meeting-mac-browser','mac-dual-browser')
  for(const id of suites)await run('test/'+id+'.mjs')
  console.log('\n会议检查通过 · '+list.length+' 组单元及接口测试、'+suites.length+' 组集成回放。')
  if(!mac)console.log('中文合成音频端到端回放限 macOS，已跳过。')
}
try{await check()}catch(error){
  console.error(error.message)
  process.exitCode=1
}
