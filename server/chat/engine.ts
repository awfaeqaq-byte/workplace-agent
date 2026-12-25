import type {ChildProcess} from 'node:child_process'
import {alive,inherited,installed,launch,missing,model,terminate} from './engine-process.ts'
import {complete,type Message,type Generation,type Address} from './engine-wire.ts'

type Status={state:'cold'|'starting'|'ready'|'generating'|'error'|'missing';model:string;detail:string}
let state:Status['state']='cold'
let detail='首次对话时载入本机模型'
let owner:ChildProcess|null=null
let address:Address|null=null
let lifetime=new AbortController()
let starting:Promise<void>|null=null
let closing:Promise<void>|null=null
let queue=Promise.resolve()
let idle:NodeJS.Timeout|undefined
const update=(next:Status['state'],note:string)=>{state=next;detail=note}
function refreshIdle(){
  clearTimeout(idle)
  idle=setTimeout(()=>{void closeEngine().catch(()=>{})},30*60_000)
  idle.unref()
}
export function engineStatus():Status{
  if((state==='cold'||state==='error')&&!inherited()&&!installed())return {state:'missing',model,detail:missing}
  return {state,model,detail}
}
function own(child:ChildProcess){
  owner=child
  child.on('error',()=>{/* launch catches the spawn error, without exposing stderr */})
  child.once('exit',()=>{
    if(owner!==child)return
    owner=null
    address=null
    clearTimeout(idle)
    if(!closing)update('error','本机模型已退出，下一条消息将重新启动')
  })
}
process.once('exit',()=>{if(owner&&alive(owner))owner.kill()})

export async function warm():Promise<void>{
  if(closing)await closing
  if(starting)return starting
  if(address&&(!owner||alive(owner))){
    if(state!=='generating')refreshIdle()
    return
  }
  update('starting','正在准备本机模型')
  const signal=AbortSignal.any([lifetime.signal,AbortSignal.timeout(420_000)])
  starting=(async()=>{
    try{
      const addr=await launch(signal,s=>update('starting',s),own)
      signal.throwIfAborted()
      if(owner&&!alive(owner))throw Error('本机模型启动失败')
      address=addr
      update('ready','本机模型已就绪')
      refreshIdle()
    }catch(err){
      const child=owner
      owner=null
      address=null
      if(child)await terminate(child)
      const reason=signal.aborted?'本机模型启动超时或已取消':err instanceof Error &&
        (err.message.startsWith('本机')||err.message===missing)?err.message:'本机模型启动失败，请检查推理组件后重试'
      update('error',reason)
      throw Error(reason)
    }
  })().finally(()=>{starting=null})
  return starting
}

// Cancel one waiter, never the shared cold start or somebody else's stream.
function untilAbort<T>(job:Promise<T>,signal:AbortSignal){
  return new Promise<T>((resolve,reject)=>{
    const cancel=()=>reject(new DOMException('对话已取消','AbortError'))
    signal.addEventListener('abort',cancel,{once:true})
    if(signal.aborted)cancel()
    job.then(resolve,reject).finally(()=>signal.removeEventListener('abort',cancel))
  })
}

export async function generate(messages:Message[],options:Generation):Promise<string>{
  options.signal.throwIfAborted()
  if(closing)await closing
  const signal=AbortSignal.any([options.signal,lifetime.signal])
  const job=queue.then(async()=>{
    signal.throwIfAborted()
    await untilAbort(warm(),signal)
    signal.throwIfAborted()
    const addr=address
    if(!addr)throw Error('模型尚未就绪，请重试')
    clearTimeout(idle)
    update('generating','本机模型正在回答')
    const timeout=AbortSignal.timeout(180_000)
    try{
      const result=await complete(addr,messages,{...options,signal:AbortSignal.any([signal,timeout])})
      signal.throwIfAborted()
      return result
    }catch(err){
      if(timeout.aborted)throw Error('模型生成超时，请缩短问题重试')
      if(signal.aborted)throw new DOMException('对话已取消','AbortError')
      const reason=err instanceof Error?err.message:''
      if(!owner && reason.includes('连接中断')){
        address=null
        update('error','本机复核模型连接中断，下次将重新连接')
      }
      if(/^(本机|模型|本轮|拒绝|生成参数|对话内容)/.test(reason)&&!reason.includes(addr.key))throw Error(reason)
      throw Error('本机推理流中断，请重试')
    }finally{
      if(address===addr && !closing){
        update('ready','本机模型已就绪')
        refreshIdle()
      }
    }
  })
  queue=job.then(()=>{},()=>{})
  return untilAbort(job,signal)
}

export async function closeEngine():Promise<void>{
  if(closing)return closing
  const child=owner
  owner=null
  address=null
  clearTimeout(idle)
  lifetime.abort()
  closing=(async()=>{
    await Promise.allSettled([starting,queue,child?terminate(child):null])
    lifetime=new AbortController()
    update('cold','本机对话已释放，发送消息时重新连接')
  })().finally(()=>{closing=null})
  return closing
}
