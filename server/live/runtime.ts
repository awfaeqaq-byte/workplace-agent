import type {RuntimeHealth} from '../runtime/health.ts'
import {startPolling} from '../runtime/polling.ts'
import type {Pool} from 'pg'
import type {LiveRun, LiveJob} from '../../shared/live.ts'
import {sensitive} from '../chat/content.ts'
import {claimLive, finishLive, renewLive, type Claim, type Outcome} from './store.ts'
import {recheckLocalSource} from './investigate.ts'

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
  reviewNext?:(pool:Pool,signal:AbortSignal)=>Promise<boolean>,health?:RuntimeHealth,
  agencyNext?:(pool:Pool,signal:AbortSignal)=>Promise<boolean>) {
  // Two leases of the same job can briefly coexist during takeover. An older
  // one still owns a slot until its final transaction releases the connection.
  const active=new Map<string,{id:string;stop:AbortController;done:Promise<void>}>()
  const lease=(id:string,rev:number)=>id+'@'+rev
  let closed=false
  const logFailure=()=>console.error('[live] 后台任务暂不可用，稍后自动重试。')
  async function run(claim:Claim,stop:AbortController){
    const timeout=AbortSignal.timeout(timeoutMs)
    const signal=AbortSignal.any([timeout,stop.signal])
    const extend=async()=>{
      if(!await renewLive(pool,claim,leaseMs))stop.abort()
    }
    let renewal:Promise<void>|undefined
    let keepAlive:NodeJS.Timeout|undefined
    let outcome:Outcome
    try{
      // Revalidate after registering cancellation, closing the claim/pause gap.
      await extend()
      signal.throwIfAborted()
      keepAlive=setInterval(()=>{
        if(!signal.aborted&&!renewal)
          renewal=extend().catch(()=>stop.abort()).finally(()=>{renewal=undefined})
      },leaseMs/3).unref()
      const cancelled=new Promise<never>((_,reject)=>{
        signal.addEventListener('abort',()=>reject(signal.reason),{once:true})
      })
      // The locked version is read once. Do not copy file data into the
      // stored duty's notes, even on cancellation, failure or rescheduling.
      const current=claim.work?{...claim.job,notes:claim.work.text}:claim.job
      const check=claim.localRecovery?recheckLocalSource:investigate
      const result=await Promise.race([check(current,signal),cancelled])
      outcome={result}
    }catch(e){
      outcome=stop.signal.aborted?{interrupted:true}:
        {error:timeout.aborted?'调查超过 8 分钟，已中止，稍后按计划重试。':explain(e)}
    }finally{
      clearInterval(keepAlive)
      await renewal
    }
    await finishLive(pool,claim,stop.signal.aborted?{interrupted:true}:outcome)
  }
  async function fill(){
    while(!closed&&active.size<concurrency){
      const claim=await claimLive(pool,leaseMs)
      if(!claim)return
      if(closed){await finishLive(pool,claim,{interrupted:true});return}
      const {id,rev}=claim.job
      for(const task of active.values())if(task.id===id)task.stop.abort()
      const key=lease(id,rev)
      const stop=new AbortController()
      const done=run(claim,stop).catch(logFailure).finally(()=>{
        active.delete(key)
        main.kick()
      })
      active.set(key,{id,stop,done})
    }
  }
  const main=startPolling({id:'live',interval:1000,health,scan:fill,warn:logFailure})
  // Local replies keep their own slot even when two web reads are slow.
  const reviews=reviewNext&&startPolling({id:'handoff',interval:1000,health,warn:logFailure,
    scan:async(signal,progress)=>{
      for(let i=0;i<8&&!signal.aborted;i++){
        if(!await reviewNext(pool,signal))break
        progress()
      }
    }})
  // A slow model call must not hold the live or handoff scanners. Open at
  // most one more slot per tick, with a separate DB lease per mandate.
  const assisting=new Set<Promise<void>>()
  const stopAgency=new AbortController()
  const assist=()=>{
    if(closed||!agencyNext||assisting.size>=2)return
    const advance=async()=>{
      for(let i=0;i<8&&!closed;i++)if(!await agencyNext(pool,stopAgency.signal))break
    }
    const run:Promise<void>=advance().catch(logFailure).finally(()=>{assisting.delete(run)})
    assisting.add(run)
  }
  const timer=agencyNext?setInterval(assist,1000).unref():undefined
  assist()
  return {
    kick:main.kick,
    cancel(id:string,rev:number){
      active.get(lease(id,rev))?.stop.abort()
    },
    async close(){
      closed=true
      clearInterval(timer)
      stopAgency.abort()
      for(const work of active.values())work.stop.abort()
      await Promise.all([main.close(),reviews?.close(),...assisting])
      await Promise.all([...active.values()].map(work=>work.done))
    }
  }
}
