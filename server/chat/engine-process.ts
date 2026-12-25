// Same verified assets and runtime profile as scripts/local-model.mjs. The CLI
// opens its own interactive workspace on import, so this host owns its child.
import {spawn,execFile,type ChildProcess} from 'node:child_process'
import {createHash,randomBytes} from 'node:crypto'
import {once} from 'node:events'
import {createReadStream,existsSync} from 'node:fs'
import {createServer} from 'node:net'
import {join} from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'
import {promisify} from 'node:util'
import {localSettings} from '../eval/local.ts'
import {healthy,type Address} from './engine-wire.ts'

const root=fileURLToPath(new URL('../../',import.meta.url))
const dir=join(root,'.local','llm')
export const model='Qwen3-4B-Q4_K_M'
const weights=join(dir,model+'.gguf')
const exe=join(dir,'runtime','llama-server.exe')
const hashes=['92ad4c777e41ce943418e77f83fe670223659e4648e24ef5ad6b67e209fa88e2',
  '7485fe6f11af29433bc51cab58009521f205840f5b4ae3a32fa7f92e8534fdf5']

export function inherited():Address|null{
  if(process.env.NEXUS_LOCAL_REVIEW!=='1')return null
  try{
    const cfg=localSettings('review')
    const key=process.env.NEXUS_MODEL_SESSION_KEY
    if(cfg.host==='127.0.0.1'&&cfg.model===model&&String(cfg.port)===process.env.NEXUS_MODEL_SESSION_PORT&&
        key&&/^[a-f0-9]{64}$/.test(key))return {model,port:cfg.port,key}
  }catch{/* Never connect to an unverified or non-local endpoint. */}
  return null
}
export const installed=()=>existsSync(exe)&&existsSync(weights)
export const missing='未找到本机模型或推理引擎，请按 docs/model-run.md 准备可选组件。'
async function verify(signal:AbortSignal,report:(s:string)=>void){
  for(const [i,path] of [exe,weights].entries()){
    const hash=createHash('sha256')
    let size=0,progress=-1
    for await(const data of createReadStream(path,{highWaterMark:8*1024*1024,signal})){
      signal.throwIfAborted()
      hash.update(data)
      size+=data.length
      if(i===1){
        const pct=Math.min(100,Math.floor(100*size/2497280256))
        if(pct!==progress){progress=pct;report('校验本机模型 '+pct+'%')}
      }
    }
    if(hash.digest('hex')!==hashes[i])throw Error('本机模型或推理引擎的完整性校验未通过')
  }
}
async function freePort(){
  const srv=createServer()
  await new Promise<void>((resolve,reject)=>srv.once('error',reject).listen(0,'127.0.0.1',resolve))
  const address=srv.address()
  await new Promise<void>(resolve=>srv.close(()=>resolve()))
  if(!address||typeof address==='string')throw Error('无法分配本机端口')
  return address.port
}
export const alive=(child:ChildProcess)=>child.exitCode===null&&child.signalCode===null&&!!child.pid
export async function terminate(child:ChildProcess){
  if(!alive(child))return
  const exited=once(child,'exit').catch(()=>{})
  child.kill('SIGTERM')
  await Promise.race([exited,sleep(4000,undefined,{ref:false})])
  if(alive(child)){
    child.kill('SIGKILL')
    await Promise.race([exited,sleep(3000,undefined,{ref:false})])
  }
}
async function ready(addr:Address,signal:AbortSignal){
  return healthy(addr,AbortSignal.any([signal,AbortSignal.timeout(2000)])).catch(()=>false)
}
export async function launch(signal:AbortSignal,report:(s:string)=>void,
  own:(child:ChildProcess)=>void):Promise<Address>{
  const shared=inherited()
  if(shared){
    report('正在连接本机复核模型')
    if(await ready(shared,signal))return shared
    throw Error('本机复核模型未就绪，请稍后重试')
  }
  if(!installed())throw Error(missing)
  report('正在校验本机推理引擎')
  await verify(signal,report)
  signal.throwIfAborted()
  const port=await freePort()
  const env:NodeJS.ProcessEnv={}
  for(const [k,v] of Object.entries(process.env)){
    if(/^(path|pathext|systemroot|windir|temp|tmp|userprofile|localappdata|appdata|programfiles|programdata|vulkan_sdk|systemdrive|comspec)$/i.test(k))env[k]=v
  }
  report('正在检查本机计算设备')
  const {stdout,stderr}=await promisify(execFile)(exe,['--list-devices'],{env,windowsHide:true,timeout:25000,signal})
  const gpu=(stdout+'\n'+stderr).match(/(Vulkan\d+):\s*(?:NVIDIA|AMD Radeon)[^(\n]*\(\d+ MiB,\s*(\d+) MiB free/)
  const device=gpu&&Number(gpu[2])>3500?gpu[1]:'none'
  const args=['--offline','--host','127.0.0.1','--port',String(port),'--no-webui','--no-slots','-m',weights,'-a',model,
    '-ngl',device==='none'?'0':'99','--device',device,'--parallel','1','-c','8192','-t','4',
    '--load-mode','none','--fit','off','--no-repack','-b','512','-ub','128',
    '--reasoning','off','--chat-template-kwargs',JSON.stringify({enable_thinking:false}),'--temp','0','--seed','14']
  const key=randomBytes(32).toString('hex')
  signal.throwIfAborted()
  report('正在载入本机模型 · '+(device==='none'?'CPU':device))
  const child=spawn(exe,args,{cwd:root,windowsHide:true,stdio:'ignore',env:{...env,LLAMA_API_KEY:key}})
  own(child)
  await once(child,'spawn')
  const addr={model,port,key}
  while(alive(child)){
    signal.throwIfAborted()
    if(await ready(addr,signal))return addr
    await sleep(230,undefined,{signal})
  }
  throw Error('本机推理进程已退出，请重试')
}
