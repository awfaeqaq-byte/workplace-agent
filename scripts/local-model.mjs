#!/usr/bin/env node
/** Optional, user-local model. Assets are never downloaded by this script. */
import {execFile,spawn} from 'node:child_process'
import {createReadStream} from 'node:fs'
import {mkdir,mkdtemp,open,readFile,rm,access} from 'node:fs/promises'
import {createHash,randomBytes} from 'node:crypto'
import {once} from 'node:events'
import {createServer} from 'node:net'
import {dirname,basename,join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {setTimeout as wait} from 'node:timers/promises'
import {promisify} from 'node:util'
import {createInterface} from 'node:readline/promises'
import {ready,relaunch} from './runtime.mjs'

const root=dirname(dirname(fileURLToPath(import.meta.url)))
const home=join(root,'.local/llm')
const name='Qwen3-4B-Q4_K_M'
const model=join(home,name+'.gguf')
const exe=join(home,'runtime/llama-server.exe')
const getPort=async()=>{
  const s=createServer()
  await new Promise((ok,fail)=>s.once('error',fail).listen(0,'127.0.0.1',ok))
  const p=s.address().port
  await new Promise(ok=>s.close(ok))
  return p
}
const verify=async(path,expected)=>{
  try{await access(path)}catch{throw Error('缺少 '+basename(path)+'。请按 docs/model-run.md 准备本机可选组件。')}
  const hash=createHash('sha256')
  let bytes=0,checkpoint=1
  for await (const b of createReadStream(path,{highWaterMark:8*1024*1024})){
    hash.update(b)
    bytes+=b.length
    if(path===model && bytes >= 2497280256*checkpoint/4){
      console.error('本机模型完整性校验 '+checkpoint*25+'%')
      checkpoint++
    }
  }
  if(hash.digest('hex')!==expected)throw Error(basename(path)+' 和本版已核对的文件不一致。')
}
const waitFor=async (read,ms,alive,what)=>{
  const end=Date.now()+ms
  while(Date.now()<end){
    if(!alive())throw Error(what+'进程已退出，请检查本地日志。')
    const v=await read().catch(()=>null)
    if(v)return v
    await wait(230)
  }
  throw Error(what+'超时。')
}
const running=proc=>proc && proc.exitCode===null && proc.signalCode===null
const logSpawn=async(command,args,env,file)=>{
  const log=await open(join(home,file),'a',0o600)
  try{
    const proc=spawn(command,args,{env,cwd:root,windowsHide:true,stdio:['ignore',log.fd,log.fd]})
    await once(proc,'spawn')
    return proc
  }finally{await log.close()}
}

async function sales(env,interactive,signal,output){
  const baseDir=resolve(root,'.local')
  const dir=interactive?join(baseDir,'model-demo'):await mkdtemp(join(baseDir,'model-check-'))
  const port=await getPort()
  const base='http://127.0.0.1:'+port
  const runFile=join(dir,'service.json')
  let run
  const child=await logSpawn(process.execPath,['server/main.ts'],{...env,NEXUS_PORT:String(port),NEXUS_DATA_DIR:dir,NEXUS_LOCAL_REVIEW:'1'},'review.log')
  try{
    run=await waitFor(async()=>{
      const v=JSON.parse(await readFile(runFile,'utf8'))
      if(v.pid!==child.pid||v.port!==port)return
      const health=await (await fetch(base+'/v1/health',{signal:AbortSignal.timeout(2000)})).json()
      return health.workers===2 && health.instance===v.instance?v:null
    },110000,()=>running(child)&&!signal.aborted,'模型工作台启动')
    if(interactive){
      console.log('本机模型复核工作台已就绪  '+base+'  ·  独立于默认规则演示。')
      if(process.env.NEXUS_NO_OPEN!=='1'){
        const open=spawn('explorer.exe',[base+'/'],{windowsHide:true,detached:true,stdio:'ignore'})
        open.on('error',()=>console.log('请在浏览器中打开 '+base))
        open.unref()
      }
      const input=createInterface({input:process.stdin,output:process.stdout})
      try{await input.question('按回车结束本次模型服务并释放显存。',{signal})}finally{input.close()}
      return
    }
    const session=await fetch(base+'/v1/session')
    const cookie=session.headers.getSetCookie()[0].split(';')[0]
    const request=async(op,cmd)=>{
      const r=await fetch(base+'/v1/'+op,{method:cmd?'POST':'GET',headers:{cookie,'content-type':'application/json'},body:cmd?JSON.stringify(cmd):undefined,signal})
      if(!r.ok)throw Error('演示服务 HTTP '+r.status)
      return r.json()
    }
    const settle=async()=>waitFor(async()=>{
      const v=await request('sales')
      return !v.waitingWorker && v
    },75000,()=>running(child)&&!signal.aborted,'销售复核')
    const a=await settle()
    await request('sales/commands',{generation:a.generation,revision:a.rev,op:'due'})
    const b=await settle()
    const tools=b.activity.find(x=>x.kind==='round')?.extra?.tools??[]
    const result={model:env.NEXUS_LOCAL_MODEL,mode:b.capabilities.mode,initial:a.status,status:b.status,reason:b.result.reason,
      runs:b.runs,verification:b.result.verification??null,references:b.result.evidence.map(x=>x.id),privateDraft:b.draft?.id??null,tools}
    console.log(JSON.stringify(result,null,2))
    if(output)await output.writeFile(JSON.stringify(result,null,2)+'\n')
    if(b.result.verification!=='model'||!tools.some(t=>t.tool.includes('Mastra')))throw Error('本次未返回可校验的模型复核结果')
  }finally{
    if(!run){
      try{const v=JSON.parse(await readFile(runFile,'utf8'));if(v.pid===child.pid&&v.port===port)run=v}catch{}
    }
    if(running(child)){
      if(run)await fetch(base+'/v1/local/shutdown',{method:'POST',headers:{'x-nexus-control':run.secret,'content-type':'application/json'},
        body:'{}',redirect:'error',signal:AbortSignal.timeout(3000)}).catch(()=>{})
      const stopAt=Date.now()+38000
      while(running(child)&&Date.now()<stopAt)await wait(200)
    }
    if(!interactive&&!running(child)&&dirname(dir)===baseDir&&basename(dir).startsWith('model-check-')&&
      !await access(join(dir,'pgdata/postmaster.pid')).then(()=>true,()=>false)){
      await rm(dir,{recursive:true,force:true})
    }
  }
}

async function main(){
  if(!ready(process.versions.node))return relaunch(process.argv[1],process.argv.slice(2))
  const options=process.argv.slice(2)
  const reasoning=options.includes('--reasoning')
  const [mode,file,...extra]=options.filter(s=>s!=='--reasoning')
  const alias=reasoning?name+'-thinking':name
  if(!['open','evaluate','verify','validate'].includes(mode)||extra.length||Boolean(file)!==['evaluate','validate'].includes(mode))
    throw Error('用法 node scripts/local-model.mjs open | verify | evaluate 新答卷.json | validate 新答卷.json  [--reasoning]')
  if(file&&await access(file).then(()=>true,()=>false))throw Error('请另选新文件名，已有答卷保持不变。')
  await mkdir(home,{recursive:true})
  console.error('正在校验可选推理引擎和模型文件。首次启动可能需要几分钟。')
  await verify(exe,'92ad4c777e41ce943418e77f83fe670223659e4648e24ef5ad6b67e209fa88e2')
  await verify(model,'7485fe6f11af29433bc51cab58009521f205840f5b4ae3a32fa7f92e8534fdf5')
  const stop=new AbortController()
  const cancel=()=>stop.abort()
  for(const sig of ['SIGINT','SIGTERM','SIGBREAK','SIGHUP'])process.once(sig,cancel)
  const port=await getPort()
  const inherited={...process.env}
  for(const k of Object.keys(inherited))if(/^LLAMA_|^HF_|_TOKEN$|API_KEY$/i.test(k))delete inherited[k]
  const key=randomBytes(32).toString('hex')
  const {stdout,stderr}=await promisify(execFile)(exe,['--list-devices'],{windowsHide:true,timeout:25000,env:inherited})
  const gpu=(stdout+'\n'+stderr).match(/(Vulkan\d+):\s*(?:NVIDIA|AMD Radeon)[^(\n]*\(\d+ MiB,\s*(\d+) MiB free/)
  const device=gpu&&Number(gpu[2])>3500?gpu[1]:'none'
  const args=['--offline','--host','127.0.0.1','--port',String(port),'--no-webui','--no-slots','-m',model,'-a',alias,
    '-ngl',device==='none'?'0':'99','--device',device,'--parallel','1','-c','8192','-t','4',
    '--load-mode','none','--fit','off','--no-repack','-b','512','-ub','128',
    '--reasoning',reasoning?'on':'off','--chat-template-kwargs',JSON.stringify({enable_thinking:reasoning}),
    ...(reasoning?['--reasoning-format','deepseek','--reasoning-budget','1280']:[]),'--temp','0','--seed','14']
  console.error('正在本机载入 '+alias+'，设备 '+device+'。')
  const proc=await logSpawn(exe,args,{...inherited,LLAMA_API_KEY:key},'inference.log')
  try{
    const host='http://127.0.0.1:'+port
    await waitFor(async()=> (await fetch(host+'/health',{headers:{authorization:'Bearer '+key},redirect:'error',signal:AbortSignal.timeout(2000)})).ok,360000,()=>running(proc)&&!stop.signal.aborted,'本机模型载入')
    console.error('本机推理已就绪。')
    const env={...process.env,NEXUS_LOCAL_EVAL:'1',NEXUS_LOCAL_MODEL:alias,NEXUS_LOCAL_TIMEOUT_MS:'60000',NEXUS_LOCAL_BASE_URL:host+'/v1',
      NEXUS_MODEL_SESSION_KEY:key,NEXUS_MODEL_SESSION_PORT:String(port)}
    if(mode==='evaluate'||mode==='validate'){
      const r=spawn(process.execPath,['model-eval.mjs','run',resolve(file)],{env,stdio:'inherit',windowsHide:true,cwd:root})
      stop.signal.addEventListener('abort',()=>{if(running(r))r.kill('SIGTERM')},{once:true})
      const [code]=await once(r,'exit')
      process.exitCode=code??1
      if(mode==='validate'&&!stop.signal.aborted){
        const output=await open(resolve(file)+'.sales.json','wx',0o600)
        try{await sales(env,false,stop.signal,output)}finally{await output.close()}
      }
    }else await sales(env,mode==='open',stop.signal)
  }finally{
    if(running(proc)){const closed=once(proc,'exit');proc.kill('SIGTERM');await closed}
    for(const sig of ['SIGINT','SIGTERM','SIGBREAK','SIGHUP'])process.off(sig,cancel)
    console.error('本次推理进程已退出。')
  }
}
main().catch(e=>{console.error(e.message);process.exitCode=1})
