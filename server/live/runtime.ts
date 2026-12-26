import type {Pool} from 'pg'
import type {LiveRun, LiveJob} from '../../shared/live.ts'
import {sensitive} from '../chat/content.ts'
import {claimLive, finishLive, renewLive, type Claim, type Outcome} from './store.ts'

type Investigate=(job:LiveJob,signal:AbortSignal)=>Promise<LiveRun>
const leaseMs=30_000
const concurrency=2
const timeoutMs=8*60_000

function explain(error:unknown) {
  const message=error instanceof Error?error.message:''
  // Never persist stack traces, raw request bodies or provider credentials.
  if(/^[\u4e00-\u9fff]/u.test(message)&&!sensitive(message)&&!message.includes('://'))
    return message.slice(0,220).toWellFormed()
  return '本次调查未完成，请检查资料和网络。系统会按计划重试。'
}

// As in Orca's Look around, register the run before invoking any tool. A missed
// slot is retried once, not replayed for every interval the service was asleep.
export function startLiveRuntime(pool:Pool,investigate:Investigate,
  reviewNext?:(pool:Pool,signal:AbortSignal)=>Promise<boolean>) {
  const active=new Map<string,{rev:number;stop:AbortController;done:Promise<void>}>()
  let polling:Promise<void>|undefined
  let closed=false
  const logFailure=()=>console.error('[live] 后台任务暂不可用，稍后自动重试。')
  async function run(claim:Claim,stop:AbortController){
    const timeout=AbortSignal.timeout(timeoutMs)
    const signal=AbortSignal.any([timeout,stop.signal])
    const extend=async()=>{
      if(!await renewLive(pool,claim,leaseMs))stop.abort()
    }
    const keepAlive=setInterval(()=>void extend().catch(()=>stop.abort()),leaseMs/3)
    keepAlive.unref()
    let outcome:Outcome
    try{
      // Revalidate after registering cancellation, closing the claim/pause gap.
      await extend()
      signal.throwIfAborted()
      const cancelled=new Promise<never>((_,reject)=>{
        signal.addEventListener('abort',()=>reject(signal.reason),{once:true})
      })
      // The locked version is read once. Do not copy file data into the
      // stored duty's notes, even on cancellation, failure or rescheduling.
      const current=claim.work?{...claim.job,notes:claim.work.text}:claim.job
      const result=await Promise.race([investigate(current,signal),cancelled])
      outcome={result}
    }catch(e){
      outcome=stop.signal.aborted?{interrupted:true}:
        {error:timeout.aborted?'调查超过 8 分钟，已中止，稍后按计划重试。':explain(e)}
    }finally{
      clearInterval(keepAlive)
    }
    await finishLive(pool,claim,outcome)
  }
  async function fill(){
    while(!closed&&active.size<concurrency){
      const claim=await claimLive(pool,leaseMs)
      if(!claim)return
      if(closed){await finishLive(pool,claim,{interrupted:true});return}
      const {id,rev}=claim.job
      active.get(id)?.stop.abort()
      const stop=new AbortController()
      const done=run(claim,stop).catch(logFailure).finally(()=>{
        if(active.get(id)?.rev===rev)active.delete(id)
        kick()
      })
      active.set(id,{stop,rev,done})
    }
  }
  function kick(){
    if(!closed&&!polling)polling=fill().catch(logFailure).finally(()=>{polling=undefined})
  }
  // Keep local reply checks from starving behind a pair of slow web requests.
  // One bounded lane per runtime, no per-ticket timers or busy retry loop.
  const reviews=new AbortController()
  let reviewing:Promise<void>|undefined
  async function review(){
    if(!reviewNext)return
    for(let i=0;i<8&&!closed;i++)if(!await reviewNext(pool,reviews.signal))break
  }
  const tick=()=>{
    kick()
    if(!closed&&reviewNext&&!reviewing)
      reviewing=review().catch(logFailure).finally(()=>{reviewing=undefined})
  }
  const timer=setInterval(tick,1000)
  timer.unref()
  tick()
  return {
    kick,
    cancel(id:string,rev:number){
      const current=active.get(id)
      if(current?.rev===rev)current.stop.abort()
    },
    async close(){
      closed=true
      clearInterval(timer)
      reviews.abort()
      for(const work of active.values())work.stop.abort()
      await Promise.all([polling,reviewing])
      await Promise.all([...active.values()].map(work=>work.done))
    }
  }
}
