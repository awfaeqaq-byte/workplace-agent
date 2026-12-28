import {execFile,spawn} from 'node:child_process'
import {open,readFile,access,mkdir,unlink,stat} from 'node:fs/promises'
import {resolve,join} from 'node:path'
import {createServer} from 'node:net'
import {setTimeout as delay} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'
import {promisify} from 'node:util'
import {serviceOwner} from './service-identity.mjs'
import {serviceReadiness,schedulerLabel,serviceHealth,serviceShutdown,temporaryServiceError} from './service-http.mjs'

export const root=fileURLToPath(new URL('../',import.meta.url))
const profile=resolve(root,process.env.NEXUS_DATA_DIR || '.local/dev')
const runFile=join(profile,'service.json')
const lockFile=join(profile,'launcher.lock')
const logFile=join(profile,'service.log')
const url=port=>`http://127.0.0.1:${port}/`
const entryUrl=run=>run.href+(process.argv.includes('--studio')?'#/studio':process.argv.includes('--today')?'#/today':process.argv.includes('--demo')?'#/sales':process.argv.includes('--live')?'#/live':process.argv.includes('--computer')?'#/assistant?computer=1':process.argv.includes('--assistant')?'#/assistant':'')
const validPort=p=>Number.isInteger(p)&&p>=1024&&p<=65535
async function absent(dir,names){
  const missing=await Promise.all(names.map(async name=>{
    const f=await stat(join(root,dir,name)).catch(()=>null)
    return f?.isFile()&&f.size>0?null:name
  }))
  return missing.filter(Boolean)
}
async function checkServerFiles(){
  const missing=await absent('node_modules',['fastify/fastify.js','playwright/index.mjs',
    'quickjs-emscripten/package.json','@modelcontextprotocol/sdk/package.json','htmlparser2/package.json',
    'playwright-core/index.mjs','playwright-core/lib/coreBundle.js','ipaddr.js/lib/ipaddr.js'])
  if(missing.length)throw Error('服务依赖不完整，请在源码目录运行 npm ci，或重新解压完整的工作台。缺少 '+missing.join('、'))
}
async function checkComputer(){
  // Listing installed distributions does not boot Ubuntu. Never start the
  // inference engine or an isolated browser from this check, even on --status.
  const problems=[]
  const wsl=join(process.env.SystemRoot??'C:\\Windows','System32','wsl.exe')
  let hasUbuntu=false
  if(process.platform==='win32'){
    try{
      const {stdout}=await promisify(execFile)(wsl,['--list','--verbose'],{windowsHide:true,timeout:8000,encoding:'buffer'})
      const list=stdout.toString(stdout.includes(0)?'utf16le':'utf8')
      hasUbuntu=/^\s*\*?\s*Ubuntu[ \t]+[^\r\n]+[ \t]+2[ \t]*\r?$/im.test(list)
    }catch{/* Show a single actionable message for missing WSL and missing Ubuntu. */}
  }
  if(!hasUbuntu)problems.push('需要 Windows 上的 WSL 2，发行版名称为 Ubuntu，使用 Ubuntu 24.04 和 Python 3.12。请用 wsl --list --verbose 检查。')
  const runtime='.local/p0/runtime'
  const files=await absent(runtime,['usr/bin/bwrap','chrome-headless-shell-linux64/chrome-headless-shell',
    'usr/lib/x86_64-linux-gnu/libnss3.so','usr/lib/x86_64-linux-gnu/libnspr4.so',
    'usr/lib/x86_64-linux-gnu/libasound.so.2.0.0','usr/share/fonts/truetype/wqy/wqy-zenhei.ttc'])
  const marker=await readFile(join(root,runtime,'ready'),'utf8').catch(()=>'')
  if(files.length||!/^[a-f0-9]{64}$/i.test(marker.trim()))problems.push(
    '缺少隔离浏览器组件。请在项目目录下运行以下命令联网准备，已有完整下载缓存可省略 --download。\n  wsl -d Ubuntu --exec python3 -I scripts/setup-workspace.py --download')
  const llm=await absent('.local/llm',['Qwen3-4B-Q4_K_M.gguf','runtime/llama-server.exe','runtime/llama-server-impl.dll',
    'runtime/llama.dll','runtime/ggml.dll','runtime/ggml-base.dll'])
  if(llm.length)problems.push('缺少本机模型或推理组件 '+llm.join('、')+'。请按 docs/model-run.md 准备。')
  if(problems.length)throw Error(['管家电脑尚未就绪。',...problems,'只使用普通工作台，可双击「启动 Nexus.cmd」，无需 WSL 或模型。'].join('\n'))
  await checkServerFiles()
}
async function current(){
  let run
  try{
    run=JSON.parse(await readFile(runFile,'utf8'))
    if(!validPort(run.port)|| !/^[a-f0-9]{32}$/.test(run.instance) || !/^[a-f0-9]{64}$/.test(run.secret))return
  }catch{return}
  if(run.owner!==await serviceOwner(profile))throw Error('服务记录不属于当前目录。请使用原目录启停，或完整解压一份未启动的演示包。')
  try{
    const data=await serviceHealth(run.port,{timeout:1500})
    if(data.instance===run.instance)
      return {...run,workers:data.workers,runtime:data.runtime,href:url(run.port)}
  }catch(error){if(!temporaryServiceError(error))throw error}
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
    if(!process.argv.includes('--computer')||process.platform!=='win32')await checkServerFiles()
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
    if(run?.workers===2&&(!child||run.pid===child.pid))return run
    if(err)throw err
    if(child && child.exitCode!==null)break
  }
  throw Error('Nexus 未完成启动，请查看日志 '+logFile)
}
async function stop(){
  const run=await current()
  if(!run){console.log('此目录没有正在运行的 Nexus 服务。');return}
  await serviceShutdown(run.port,run.secret,{timeout:5000})
  const startTime=Date.now()
  while(Date.now()-startTime<40000){
    const next=await readFile(runFile,'utf8').catch(()=>'')
    if(!next.includes(run.instance)){console.log('已停止本目录的 Nexus 和本地数据库。');return}
    await delay(175)
  }
  throw Error('请检查服务日志，数据库还在关闭。')
}
async function main(){
  const computer=process.argv.includes('--computer')&&!process.argv.includes('--stop')
  if(computer&&process.platform==='win32')await checkComputer()
  if(process.argv.includes('--status')){
    const run=await current()
    console.log(run?`${entryUrl(run)}  PostgreSQL  Worker × ${run.workers}  ${schedulerLabel(run.runtime)}`:'当前未运行')
    if(!run||serviceReadiness(run)!=='READY')process.exitCode=1
    return
  }
  await gate()
  try{
    if(process.argv.includes('--stop'))return await stop()
    console.log('正在启动 Nexus，首次初始化本地数据库可能需要一些时间…')
    const run=await start(),href=entryUrl(run)
    console.log('Nexus 已启动  '+href+'  ·  两个后台进程在线  ·  '+schedulerLabel(run.runtime))
    if(!process.argv.includes('--no-open')&&['win32','darwin'].includes(process.platform)){
      const openBrowser=spawn(process.platform==='darwin'?'open':'explorer.exe',[href],{windowsHide:true,stdio:'ignore',detached:true})
      openBrowser.on('error',()=>console.log('请在浏览器中打开 '+href))
      openBrowser.unref()
    }
  }finally{await unlink(lockFile).catch(()=>{})}
}
if(resolve(process.argv[1]??'.')===fileURLToPath(import.meta.url)){
  main().catch(e=>{console.error(e.message);process.exitCode=1})
}
