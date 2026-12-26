// Exercise the real launcher, isolated PostgreSQL, two workers and Chromium.
// A disposable copy means even a failed test cannot restart a user's service.
import {mkdtempDisposable,mkdir,symlink,cp,copyFile,readFile,readdir,appendFile,access} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {resolve,join} from 'node:path'
import {createServer} from 'node:net'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {setTimeout as delay} from 'node:timers/promises'
import {chromium} from 'playwright'
import assert from 'node:assert/strict'
import {edition} from '../scripts/codex-startup.mjs'
import {serviceHealth} from '../scripts/service-http.mjs'

await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-standalone-'))
const root=dir.path
for(const f of ['index.html','package.json','package-lock.json','vite.config.ts','tsconfig.json'])
  await copyFile(f,join(root,f))
await mkdir(join(root,'docs','examples'),{recursive:true})
await copyFile('docs/examples/equipment-inspection.csv',join(root,'docs','examples','equipment-inspection.csv'))
for(const f of ['src','shared','public','server'])
  await cp(f,join(root,f),{recursive:true,filter:path=>!path.split(/[\\/]/).some(s=>s.startsWith('.')||s==='node_modules')})
await mkdir(join(root,'scripts'))
for(const f of await readdir('scripts'))if(f.endsWith('.mjs'))await copyFile(join('scripts',f),join(root,'scripts',f))
await symlink(resolve('node_modules'),join(root,'node_modules'),'junction')
const reserve=createServer()
reserve.listen(0,'127.0.0.1')
await once(reserve,'listening')
const port=reserve.address().port,home='http://127.0.0.1:'+port
const {ui,profile}=edition(true,String(port))
const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^NEXUS_|^PG[A-Z]|^DATABASE_URL$|^OPENAI_|^ANTHROPIC_/i.test(key)))
Object.assign(env,{NEXUS_PREVIEW_PORT:String(port),NEXUS_CODEX_BIN:join(root,'no-external-engine')})
const running=[]
function run(args,script=false){
  const child=spawn(process.execPath,script?args:['scripts/codex-chat.mjs','--preview','--no-open',...args],{cwd:root,env,stdio:['ignore','pipe','pipe']})
  const task={child,log:'',exited:once(child,'close')}
  running.push(task)
  child.stdout.on('data',chunk=>task.log+=chunk)
  child.stderr.on('data',chunk=>task.log+=chunk)
  return task
}
async function until(task,ready,ms=54000){
  const end=Date.now()+ms
  while(Date.now()<end){
    if(ready())return
    if(task.child.exitCode!==null)break
    await delay(80)
  }
  throw Error('预览未达到预期状态。'+task.log.replace(/[a-f0-9]{32,}/g,'[omitted]').slice(-440))
}
let browser
try{
  // An unrelated service must keep ownership. No build, no launcher ticket.
  reserve.on('connection',s=>s.once('data',()=>s.end('HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n')))
  const occupied=run([])
  assert.equal((await occupied.exited)[0],1)
  assert.match(occupied.log,/其他服务|原工作区保持不变/)
  await assert.rejects(access(join(root,ui,'index.html')))
  assert.equal((await readdir(join(root,profile))).length,0)
  await new Promise(resolve=>reserve.close(resolve))
  const first=run([]),second=run([])
  const started=()=>[first,second].every(t=>t.log.includes('后台 2/2'))
  await until(first,()=>first.log.includes('后台 2/2'))
  await until(second,started)
  assert.equal([first,second].filter(t=>t.log.includes('保持本窗口运行')).length,1)
  const main=[first,second].find(t=>t.log.includes('保持本窗口运行'))
  const other=main===first?second:first
  assert.equal((await other.exited)[0],0)
  const health=await serviceHealth(port)
  assert.equal(health.workers,2)
  const index=await readFile(join(root,ui,'index.html'),'utf8')
  const status=run(['--status'])
  assert.equal((await status.exited)[0],0)
  assert.match(status.log,/独立预览.*后台 2\/2.*版本 [a-f0-9]{10}/)
  await assert.rejects(access(join(root,'.local','codex-profile')))
  console.log('PASS 端口占用时没有构建和配对。并发启动只生成一份构建和一套服务，两个后台进程就绪，原工作区没有被创建。')
  browser=await chromium.launch().catch(()=>chromium.launch({channel:'chrome',headless:true}))
  const p=await browser.newPage({viewport:{width:1440,height:920},serviceWorkers:'block',locale:'zh-CN'})
  const errors=[]
  p.on('pageerror',e=>errors.push(e.message))
  await p.route('**/*',route=>{
    if(new URL(route.request().url()).origin===home)return route.continue()
    errors.push('unexpected origin')
    return route.abort()
  })
  await p.goto(home+'/#/today')
  await p.getByText('独立预览',{exact:true}).first().waitFor({timeout:10000})
  await p.getByLabel('交代新任务',{exact:true}).waitFor({timeout:10000})
  assert.match(await p.title(),/独立预览/)
  assert.deepEqual(errors,[])
  await mkdir('.local/research-check',{recursive:true})
  await p.screenshot({path:'.local/research-check/codex-preview-1440.png'})
  // Create and consume the short-lived token within the child process only.
  const pair=run(['--input-type=module','-e',[
    "process.argv.push('--preview')",
    "const {chatLink}=await import('./scripts/codex-chat.mjs')",
    "const url=await chatLink(true)",
    "const redirect=await fetch(url,{redirect:'manual'})",
    "if(redirect.status!==303||redirect.headers.get('location')!=='/#/meeting-desk')process.exit(2)",
    "if((await fetch(url,{redirect:'manual'})).status!==404)process.exit(3)"
  ].join(';')],true)
  assert.equal((await pair.exited)[0],0)
  assert.ok(!(await readdir(join(root,profile))).some(n=>n.startsWith('.codex-pair-')))
  await appendFile(join(root,'src/main.tsx'),'\n// test only\n')
  const different=run(['--status'])
  assert.equal((await different.exited)[0],1)
  assert.match(different.log,/源码不同/)
  const again=run([])
  assert.equal((await again.exited)[0],0)
  assert.match(again.log,/源码不同/)
  assert.equal((await serviceHealth(port)).instance,health.instance)
  assert.equal(await readFile(join(root,ui,'index.html'),'utf8'),index)
  for(const task of running)assert.doesNotMatch(task.log,/codex-pair\/|[a-f0-9]{32,}/)
  console.log('PASS 预览标识、一次性配对和重复票据拒绝。源文件变更后明确提示，无热替换或重启。')
}finally{
  if(reserve.listening)reserve.close()
  await browser?.close()
  for(const t of running)if(t.child.exitCode===null&&!t.child.signalCode)t.child.kill('SIGTERM')
  await Promise.all(running.map(t=>t.exited))
}
