// Local, model-free release gate. New profiles and disposable protocol peers
// let the suite run independently of a developer's open workbench and accounts.
import {spawn} from 'node:child_process'
import {createWriteStream} from 'node:fs'
import {mkdir,readFile,readdir,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {once} from 'node:events'

const root=fileURLToPath(new URL('../',import.meta.url))
process.chdir(root)
const [major,minor]=process.versions.node.split('.').map(Number)
if(major<24||major===24&&minor<4)throw Error('验收脚本依赖临时目录自动清理功能，请使用 Node.js 24.4 或更新版本。')
const target=join(root,'.local','acceptance')
await mkdir(target,{recursive:true,mode:0o700})
const npm=process.env.npm_execpath
if(!npm)throw Error('请用 npm run acceptance 启动验收。')
const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^NEXUS_|^PG[A-Z]+$|^DATABASE_URL$|^OPENAI_|^ANTHROPIC_|^OLLAMA_|^AZURE_OPENAI_/i.test(k)))
Object.assign(env,{NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LIVE_MODEL:'0',NEXUS_UI_DIR:'dist',NEXUS_LOCAL_REVIEW:'0',NEXUS_LOCAL_EVAL:'0'})
const files=(await readdir('test')).filter(n=>n.endsWith('.test.ts')).sort().map(n=>'test/'+n)
const tasks=[
  ...['typecheck','lint','build'].map(id=>[id,[npm,'run',id]]),
  ['unit',['--test','--test-concurrency=1','--test-reporter=tap','--experimental-test-coverage',
    '--test-coverage-exclude=**/node_modules/**','--test-coverage-exclude=test/**','--test-coverage-lines=80',...files]],
  ['replay',['scripts/replay.mjs','all']],
  ...[
    'chatux-recovery','screenui-interactions','entry-quickfind','peerux-browser','taskux-browser','meetingux-recovery-browser',
    'browser','workbench-browser','workbench-routing','review-feed-browser','briefing-browser','briefing-entry-browser','chat-ui','workspace-ui','agent-frame-browser','local-web-review','live-agency-local','codex-live-check','codex-studio-audit','codex-studio-browser','codex-privacy-audit',
    'codex-deployment-audit','codex-load-audit','codex-recovery-audit','codex-reconnect-audit','codex-live-reconnect','codex-team-audit','codex-ops-audit','codex-watch-audit',
    'codex-research-audit','codex-research-crm-browser','codex-research-crm-region-browser','codex-research-policy-pages','codex-research-bid','companion-browser','companion-duty-browser','companion-evidence-browser','team-browser','agency-live-browser',
    'live-work-source-browser','live-local-browser','studio-start','draft-files','workbook-browser','sheet-drafts','live-calendar-browser','meeting-followup-browser','meeting-progress-browser','meeting-calendar-browser',
    'studio-references','studio-followup','studio-live-review','live-discovery-quotes-browser','live-equipment-browser','equipment-quote-browser','equipment-repair-browser','live-inspection-browser','meeting-minutes-corrections',
    ...(process.platform==='win32'?[]:['codex-preview','chat-web-entry','agency-codex-browser','chat-selection','home-investigation']),
    'meeting-room-browser','meeting-preparation-browser','mac-dual-browser','meeting-subtitles-browser','meeting-triage-browser','meeting-minutes-browser','meeting-minutes-migration','meeting-minutes-followup','meeting-recovery-browser','meeting-deadline-browser','meeting-entry-browser','meeting-transcript-only-browser','meeting-guests-browser','meeting-leave-browser','team-handoff-browser','live-policy-browser',
    'computer-form','computer-report','computer-workspace','bridge-web','service-http','service-check','service-workers','service-lifecycle','runtime-database-recovery',
    'runtime-dispatch-load','runtime-health-browser','runtime-changes-browser','runtime-overview-browser','runtime-details-browser','runtime-receipt-browser','runtime-calculation-browser','runtime-invitation-browser','continuity-browser','home-browser',
    'home-meeting-browser','notices-browser','notices-volume-browser','peer-chat','peer-pair','peer-autonomy-browser','peer-reconnect-browser','peer-contacts-browser','peer-enrollment',
    ...(process.platform==='darwin'?['agency-desktop-entry','desktop-dialogue','chat-autonomy','desktop-browse','desktop-gpt-vision','desktop-model-choice','codex-companion-browser','desktop-agent-options','desktop-readonly','desktop-feed','desktop-screen','desktop-tasks','desktop-workbench']:[]),
    'live-scheduler-crash','live-scheduler-wall-clock','live-source-wall-clock','live-source-browser','live-feed-wall-clock','kernel-watch-wall-clock'
  ].map(id=>[id,['test/'+id+'.mjs']])
]
const selection=new Set(process.argv.slice(2))
for(const key of selection)if(!tasks.some(([id])=>id===key))throw Error('未知验收项 '+key)
const steps=tasks.filter(([id])=>!selection.size||selection.has(id))
const at=()=>new Date().toISOString()
const summary={version:JSON.parse(await readFile('package.json','utf8')).version,started:at(),node:process.versions.node,
  platform:process.platform+'-'+process.arch,mode:selection.size?'partial':'full',total:steps.length,finished:null,steps:[]}
const save=()=>writeFile(join(target,selection.size?'partial.json':'summary.json'),JSON.stringify(summary,null,2)+'\n',{mode:0o600})
let active
let interrupted=false
function interrupt(){interrupted=true;active?.kill('SIGTERM')}
process.once('SIGTERM',interrupt)
process.once('SIGINT',interrupt)
await save()
for(const [id,args] of steps){
  if(interrupted)break
  const start=Date.now()
  const file=join(target,id+'.log')
  const log=createWriteStream(file,{mode:0o600})
  await once(log,'open')
  console.log('['+(summary.steps.length+1)+'/'+steps.length+'] '+id)
  active=spawn(process.execPath,args,{cwd:root,env,windowsHide:true,stdio:['ignore',log,log]})
  const [exitCode,signal]=await once(active,'close')
  active=undefined
  log.end()
  await once(log,'close')
  const result={id,ok:exitCode===0,seconds:Math.round((Date.now()-start)/100)/10}
  if(id==='unit'){
    const text=await readFile(file,'utf8')
    for(const field of ['tests','pass','fail','skipped','cancelled','todo'])result[field]=Number(text.match(new RegExp('^# '+field+' (\\d+)','m'))?.[1]??0)
    const coverage=text.split('\n').find(v=>/^#\s*all files\s*\|/i.test(v))
    if(coverage)result.coverage=coverage.split('|').slice(1,4).map(v=>parseFloat(v))
    result.ok&&=result.tests>0&&result.pass>0&&!result.fail&&!result.cancelled&&result.coverage?.[0]>=80
  }
  if(signal)result.signal=signal
  summary.steps.push(result)
  console.log((result.ok?'  PASS ':'  FAIL ')+result.seconds+' s · .local/acceptance/'+id+'.log')
  await save()
  if(!result.ok){
    console.error((await readFile(file,'utf8')).slice(-850))
    if(id==='build')break // Never give an old bundle credit for a failed build.
  }
}
summary.finished=at()
summary.success=summary.steps.length===steps.length&&summary.steps.every(item=>item.ok)&&!interrupted
await save()
console.log((summary.success?'通过':'未通过')+' · '+summary.steps.filter(i=>i.ok).length+'/'+steps.length+' 组 · '+(selection.size?'所选项目':'完整验收'))
if(!summary.success)process.exitCode=1
