// The local Windows review profile stays separate from native Apple Silicon.
// Each normal chat host owns its own loopback-only child and session key.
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
export const reviewModel='Qwen3-4B-Q4_K_M'
const reviewHash='7485fe6f11af29433bc51cab58009521f205840f5b4ae3a32fa7f92e8534fdf5'
const mac=process.platform==='darwin'&&process.arch==='arm64'&&process.env.NEXUS_LOCAL_REVIEW!=='1'
export const macAssets={
  model:'Qwen3-0.6B-Q8_0',bytes:639446688,
  weights:'9465e63a22add5354d9bb4b99e90117043c7124007664907259bd16d043bb031',
  runtime:'llama-b13709',
  // The small server entrypoint dynamically loads the actual inference code.
  binaries:{
    'llama-server':'b98ac18a32c1f421253cdf26b304884469a9f40f585d1bab8579544ca3a3108f',
    'libllama-server-impl.dylib':'4609ebac8817e39ebb51f96eb31a6ecd9d9773581280efa2144e850aab493112',
    'libllama-common.1.dylib':'c7f432157549439b30cfd6eb6d84460e3e49fed48c967c98444589a34bcaffe2',
    'libmtmd.1.dylib':'ffc9d33970d56423ccf99f55fa7fd79e678b1e7d7761159d4fec3d9eb1769a6c',
    'libllama.1.dylib':'5a194c76aeefbba574f57904edb7427a644db4d6e104d919875dab221a8ed52f',
    'libggml.1.dylib':'d6761ed15d56591962c45b2f09e62d6dc0dad1529d9f7edbc634ab5665279c21',
    'libggml-cpu.1.dylib':'d47f960dcf52635e2c2b6a91143f9d46cbcae0c99777056c56ee7eb46e1de5e6',
    'libggml-blas.1.dylib':'9efcc513016dfb65996c12e273a3b1b601b1de63d9bfe42f882c24a605efbeca',
    'libggml-metal.1.dylib':'42fcf8d0f3c82bf5e674cb5a53facc1367e62720d39df7c472012bdacbda2cd2',
    'libggml-rpc.1.dylib':'36e2ea47816ee35d75dd6c0b0833f9cfac814a4570c9876ff4bef3140a744a0e',
    'libggml-base.1.dylib':'a4ca3edac4138b6c4d4df15a2b3e94e65ed09bfff8cf508b3eb1c7de09bb70b7',
  }
}
export const model=mac?macAssets.model:reviewModel
const weightsFor=(id:string)=>join(dir,id+'.gguf')
const runtime=join(dir,mac?macAssets.runtime:'runtime')
const exe=join(runtime,mac?'llama-server':'llama-server.exe')
const binaries:Record<string,string>=mac?macAssets.binaries:{
  'llama-server.exe':'92ad4c777e41ce943418e77f83fe670223659e4648e24ef5ad6b67e209fa88e2'
}


export function inherited():Address|null{
  if(process.env.NEXUS_DISABLE_LOCAL_MODEL==='1'||process.env.NEXUS_LOCAL_REVIEW!=='1')return null
  try{
    const cfg=localSettings('review')
    const key=process.env.NEXUS_MODEL_SESSION_KEY
    if(cfg.host==='127.0.0.1'&&cfg.model===reviewModel&&String(cfg.port)===process.env.NEXUS_MODEL_SESSION_PORT&&
        key&&/^[a-f0-9]{64}$/.test(key))return {model:reviewModel,port:cfg.port,key}
  }catch{/* Never connect to an unverified or non-local endpoint. */}
  return null
}
export const installed=()=>process.env.NEXUS_DISABLE_LOCAL_MODEL!=='1'&&existsSync(exe)&&existsSync(weightsFor(model))
export const missing=mac?'未找到本机模型或推理引擎，请运行 node scripts/setup-mac.mjs。':'未找到本机模型或推理引擎，请按 docs/model-run.md 准备可选组件。'
async function verify(signal:AbortSignal,report:(s:string)=>void,id:string){
  const weights=weightsFor(id)
  const weightHash=id===reviewModel?reviewHash:macAssets.weights
  const files=Object.entries(binaries).map(([name,digest])=>[join(runtime,name),digest])
  for(const [path,expected] of [...files,[weights,weightHash]]){
    const hash=createHash('sha256')
    let size=0,progress=-1
    for await(const data of createReadStream(path,{highWaterMark:8*1024*1024,signal})){
      signal.throwIfAborted()
      hash.update(data)
      size+=data.length
      if(path===weights){
        const pct=Math.min(100,Math.floor(100*size/(id===reviewModel?2497280256:macAssets.bytes)))
        if(pct!==progress){progress=pct;report('校验本机模型 '+pct+'%')}
      }
    }
    if(hash.digest('hex')!==expected)throw Error('本机模型或推理引擎的完整性校验未通过')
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
  const id=model
  const weights=weightsFor(id)
  const shared=inherited()
  if(shared){
    report('正在连接本机复核模型')
    if(await ready(shared,signal))return shared
    throw Error('本机复核模型未就绪，请稍后重试')
  }
  if(process.env.NEXUS_LOCAL_REVIEW==='1')throw Error('本机复核模型未就绪，请检查上游服务。')
  if(!installed())throw Error(missing)
  report('正在校验本机推理引擎')
  await verify(signal,report,id)
  signal.throwIfAborted()
  const port=await freePort()
  const env:NodeJS.ProcessEnv={}
  for(const [k,v] of Object.entries(process.env)){
    if(/^(path|pathext|systemroot|windir|temp|tmp|userprofile|localappdata|appdata|programfiles|programdata|vulkan_sdk|systemdrive|comspec)$/i.test(k))env[k]=v
    if(mac&&/^(HOME|TMPDIR|LANG|LC_ALL)$/.test(k))env[k]=v
  }
  report('正在检查本机计算设备')
  const {stdout,stderr}=await promisify(execFile)(exe,['--list-devices'],{env,windowsHide:true,timeout:25000,signal})
  const gpu=(stdout+'\n'+stderr).match(mac?/(MTL\d+):\s*Apple[^\n(]*\(\d+ MiB,\s*(\d+) MiB free/:
    /(Vulkan\d+):\s*(?:NVIDIA|AMD Radeon)[^(\n]*\(\d+ MiB,\s*(\d+) MiB free/)
  const device=gpu&&Number(gpu[2])>(mac?1500:3500)?gpu[1]:'none'
  const args=['--offline','--host','127.0.0.1','--port',String(port),'--no-webui','--no-slots','-m',weights,'-a',id,
    '-ngl',device==='none'?'0':'99','--device',device,'--parallel','1','-c',mac?'16384':'8192','-t','4',
    '--load-mode','none','--fit','off','--no-repack','-b','512','-ub','128',
    '--reasoning','off','--chat-template-kwargs',JSON.stringify({enable_thinking:false}),'--temp','0','--seed','14']
  const key=randomBytes(32).toString('hex')
  signal.throwIfAborted()
  report('正在载入本机模型 · '+(device==='none'?'CPU':device))
  const child=spawn(exe,args,{cwd:root,windowsHide:true,stdio:'ignore',env:{...env,LLAMA_API_KEY:key}})
  own(child)
  await once(child,'spawn')
  const addr={model:id,port,key}
  while(alive(child)){
    signal.throwIfAborted()
    if(await ready(addr,signal))return addr
    await sleep(230,undefined,{signal})
  }
  throw Error('本机推理进程已退出，请重试')
}
