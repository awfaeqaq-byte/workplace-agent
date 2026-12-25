// Foreground service for an optional user-owned process manager. No auto
// installation, detached processes, external probes or model downloads.
import {spawn} from 'node:child_process'
import {constants} from 'node:fs'
import {open,lstat,mkdir,access,realpath} from 'node:fs/promises'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {serviceOwner} from './service-identity.mjs'
import {classify,config,createLog,definition,errorFor,labels,root} from './service-config.mjs'

function print(key,info=''){
  console.log(key+' '+labels[key]+(info?' · '+info:''))
}
async function directory(cfg,create=false){
  if(create)await mkdir(cfg.profile,{recursive:true,mode:0o700})
  const st=await lstat(cfg.profile).catch(()=>null)
  if(!st)throw errorFor('MISSING')
  if(!st.isDirectory()||st.uid!==process.getuid()||st.mode&0o077)throw errorFor('UNSAFE')
  const actual=await realpath(cfg.profile)
  for(const path of new Set([join(root,'dist'),join(root,cfg.ui)])){
    const dist=await realpath(path).catch(()=>path)
    if(actual===dist||actual.startsWith(dist+'/'))throw errorFor('UNSAFE')
  }
}
async function record(cfg){
  const path=join(cfg.profile,'service.json')
  const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK).catch(e=>{
    if(e.code==='ENOENT')return
    throw errorFor('UNSAFE')
  })
  if(!file)return
  let data
  try{
    const st=await file.stat()
    if(!st.isFile()||st.size>2048||st.uid!==process.getuid()||st.nlink!==1||st.mode&0o077)throw errorFor('UNSAFE')
    data=JSON.parse(await file.readFile('utf8'))
  }finally{await file.close()}
  if(!data||!Number.isInteger(data.pid)||data.pid<=0||!/^[a-f0-9]{32}$/.test(data.instance)||
    !/^[a-f0-9]{64}$/.test(data.secret)||!Number.isInteger(data.port)||data.port<1024||data.port>65535)throw errorFor('MISMATCH')
  if(data.owner!==await serviceOwner(cfg.profile))throw errorFor('NO_OWNER')
  return data
}
const url=p=>'http://127.0.0.1:'+p
async function probe(cfg){
  await directory(cfg)
  const data=await record(cfg)
  if(!data)throw errorFor('MISSING')
  if(data.port!==cfg.port)throw errorFor('MISMATCH')
  const status=await fetch(url(cfg.port)+'/v1/health',{redirect:'error',signal:AbortSignal.timeout(2500)}).catch(()=>null)
  if(!status)throw errorFor('DOWN')
  if(!status.ok)throw errorFor('DB_ERROR')
  const result=await status.json().catch(()=>null)
  if(result?.application!=='nexus-workbench'||result.instance!==data.instance||result.database!=='PostgreSQL')
    throw errorFor('MISMATCH')
  return {data,workers:result.workers}
}
async function check(cfg){
  const {workers}=await probe(cfg)
  if(workers!==2)throw errorFor('WORKERS')
  const ui=await fetch(url(cfg.port)+'/',{redirect:'error',signal:AbortSignal.timeout(2500)}).catch(()=>null)
  await ui?.body?.cancel()
  if(!ui?.ok||!ui.headers.get('content-type')?.startsWith('text/html'))throw errorFor('BUILD')
  print('READY',url(cfg.port)+' · PostgreSQL · 2/2')
}
async function stop(cfg){
  const {data}=await probe(cfg)
  const res=await fetch(url(cfg.port)+'/v1/local/shutdown',{method:'POST',redirect:'error',signal:AbortSignal.timeout(4000),
    headers:{'x-nexus-control':data.secret,'content-type':'application/json'},body:'{}'}).catch(()=>null)
  if(!res?.ok||!(await res.json()).closing)throw errorFor('MISMATCH')
  print('STOPPING')
  const end=Date.now()+65000
  while(Date.now()<end){
    const active=await record(cfg)
    if(!active){print('STOPPED');return}
    if(active.instance!==data.instance)throw errorFor('MISMATCH')
    await wait(220)
  }
  throw errorFor('WAIT')
}
async function run(cfg){
  process.umask(0o077)
  await directory(cfg,true)
  const prior=await record(cfg)
  if(prior){
    // A status-only PID check avoids two wrappers racing the same profile.
    // Never signal or delete a process based on a potentially stale PID.
    try{process.kill(prior.pid,0);throw errorFor('DB_LOCK')}
    catch(e){if(e.code!=='ESRCH')throw errorFor('DB_LOCK')}
  }
  await access(join(root,cfg.ui,'index.html')).catch(()=>{throw errorFor('BUILD')})
  const log=createLog(cfg.profile)
  log('START');print('START')
  let logError=false
  const event=code=>{
    try{log(code)}catch{if(!logError)print('LOG');logError=true}
    print(code,code==='READY'?url(cfg.port):'')
  }
  const child=spawn(process.execPath,[join(root,'server/main.ts')],{
    cwd:root,stdio:['ignore','pipe','pipe'],env:{...process.env,NEXUS_PORT:String(cfg.port),NEXUS_DATA_DIR:cfg.profile,
      NEXUS_UI_DIR:cfg.ui,NEXUS_PRIVATE_LOG:'1',NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LIVE_MODEL:'0'}
  })
  let last='',checking=false,closing=false,started=false,forwarded=false,done=false
  const forward=()=>{
    if(forwarded||done)return
    forwarded=true
    child.kill('SIGTERM')
  }
  const finish=()=>{
    if(closing)return
    closing=true
    event('STOPPING')
    // Let the child finish opening its temporary listener and database before
    // forwarding a shutdown. Never address an unrelated process.
    if(started)forward()
    else setTimeout(forward,55000).unref()
  }
  for(const sig of ['SIGTERM','SIGINT','SIGHUP'])process.on(sig,finish)
  const inspect=async()=>{
    if(checking||done)return
    checking=true
    try{
      const status=await probe(cfg)
      if(done||status.data.pid!==child.pid)return
      started=true
      if(closing){forward();return}
      const key=status.workers===2?'READY':'WORKERS'
      if(key==='WORKERS'&&process.uptime()<12)setTimeout(()=>void inspect(),250).unref()
      if(last!==key){event(key);last=key}
    }catch(e){
      const key=classify(e)
      if(started&&!done&&!closing&&last!==key){event(key);last=key}
    }finally{checking=false}
  }
  const timer=setInterval(()=>void inspect(),8000)
  const notices=new Map()
  child.stdout.on('data',()=>{if(!started)void inspect()})
  child.stderr.on('data',chunk=>{
    const code=classify(chunk.toString('utf8',0,2048))
    if(Date.now()-(notices.get(code)||0)>60000){notices.set(code,Date.now());event(code)}
  })
  const code=await new Promise(resolve=>{
    child.once('error',()=>resolve(1))
    child.once('close',code=>resolve(code))
  })
  done=true
  clearInterval(timer)
  if(code===0){event('END');return}
  event('FAIL')
  process.exitCode=1
}

try{
  const [command,...more]=process.argv.slice(2)
  const cfg=config()
  if(more.length||!['run','check','stop','launchd','systemd'].includes(command)){
    console.log('node scripts/service.mjs run | check | stop | launchd | systemd')
    process.exitCode=2
  }else if(command==='launchd'||command==='systemd')console.log(definition(command,cfg))
  else if(!['darwin','linux'].includes(process.platform))throw errorFor('CONFIG')
  else if(command==='run')await run(cfg)
  else if(command==='check')await check(cfg)
  else await stop(cfg)
}catch(e){
  print(classify(e))
  process.exitCode=1
}
