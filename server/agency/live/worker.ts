import {randomUUID} from 'node:crypto'
import {recordListIssue} from '../table.ts'
import type {Pool} from 'pg'
import type {AgencyModel} from '../../../shared/agency.ts'
import {AgencyBlocked,AgencyModelFailure,runAgency} from '../index.ts'
import type {AgencyRuntime} from '../runtime.ts'
import {type Client,scoped,setScope,tx} from '../../store.ts'
import {presentationReader} from '../../companion/store.ts'
import {applyAction,closeCard,finishUnavailable,observation,priorClarification,receipt,resetWake,restartReview,reviewAt} from './actions.ts'
import {bound,dropPreview,evidence,handoffStatus,lock,save} from './storage.ts'
import {closed,current,exhausted,iso,limits,wakeDeadline,type Candidate,type Claimed,type Stored,
  type AgencyLiveOptions,type ModelSource} from './types.ts'

const leaseMs=30_000
const cap='已达到本次委托允许的调用或动作次数。未能交付，请查看过程。'
const wakeExpired='本次唤醒已达到执行时限，未能交付。请查看过程。'
const disconnected='原模型服务不可用或已变化，已停止。请核对后重新委托。'
const missed='已到截止，未取得可交付的结果。'
const sourceInvalid='本次只允许原资料版本，任务已停止。请重新核对后再委托。'

// An unscoped scan sees scheduling keys and the existence of a changed receipt.
// Never project source text or the colleague's reply into this lane.
async function candidate(pool:Pool){
  const {rows:[first]}=await pool.query<Candidate & {lost:boolean;uses_style:boolean}>(`
    SELECT a.id,a.job,a.tenant,substr(a.scope,6) AS actor,a.owner_rev AS rev,a.device,
       (a.doc->'view' ? 'presentationPin') AS uses_style,
       (s.id IS NULL AND d.id IS NULL) AS lost FROM agency_live a
    LEFT JOIN sessions s ON a.device IS NULL AND s.id=a.tenant AND s.actor=substr(a.scope,6) AND s.rev=a.owner_rev
    LEFT JOIN team_devices d ON a.device=d.id AND d.tenant=a.tenant AND d.actor=substr(a.scope,6)
      AND d.rev=a.owner_rev AND d.ended_at IS NULL AND d.expires_at>clock_timestamp()
    LEFT JOIN live_handoffs h ON h.id=(a.doc#>>'{view,handoff,id}')::uuid AND h.agency_preview=a.id AND h.expires>clock_timestamp()
    WHERE (s.id IS NULL AND d.id IS NULL) OR
      (a.ready_at IS NOT NULL AND (a.lease IS NULL OR a.lease_until<=clock_timestamp()) AND (
        a.ready_at<=clock_timestamp() OR (
          a.doc#>>'{view,status}'='waiting' AND a.doc#>>'{view,handoff,id}' IS NOT NULL
          AND coalesce(h.status,'expired')<>a.doc#>>'{view,handoff,status}'
        )))
    ORDER BY lost DESC,a.doc#>>'{view,dueAt}',a.ready_at,a.id LIMIT 1`)
  if(first&&first.device===null)delete first.device
  return first
}
async function halt(c:Client,d:Stored,message:string,expired=false){
  await dropPreview(c,d)
  finishUnavailable(d,message,expired)
  await save(c,d)
}

// A changed preference never silently grants its replacement. Retire the
// current inference and all model-derived plans, but preserve the mandate,
// charges, delivery deadline and the owner's most recent clarification.
async function retirePresentation(c:Client,s:Claimed['owner'],d:Stored){
  const answer=priorClarification(d.state?.entries??[],d.event)
  delete d.view.presentationPin
  restartReview(s,d,d.version,answer)
  d.view.note='偏好已改变或失效。原提议已撤回，按本次委托重新核对。'
  await save(c,d,iso())
}

// Register a fresh lease for just one proposal. The lock is released before
// inference. The reply and host-side observation commit in one transaction.
async function take(pool:Pool,getModel:ModelSource):Promise<Claimed|boolean>{
  const owner=await candidate(pool)
  if(!owner)return false
  if(owner.lost){
    await tx(pool,async c=>{
      await setScope(c,owner.tenant,current(owner))
      await c.query('DELETE FROM agency_live WHERE id=$1 AND owner_rev=$2 AND device IS NOT DISTINCT FROM $3::uuid',
        [owner.id,owner.rev,owner.device])
    })
    return true
  }
  return scoped(pool,owner,current(owner),async(c,deadline)=>{
    const preferences=owner.uses_style?await presentationReader(c,owner):undefined
    const found=await lock(c,owner,owner.id)
    if(!found)return false
    const {row,source}=found
    const d=row.doc,v=d.view
    if(row.valid||closed(v))return false
    if(Date.now()>=Date.parse(v.dueAt)){
      await halt(c,d,missed,true)
      return true
    }
    const runtime=d.runtime
    const driver=getModel(runtime??null)
    if(!driver||!bound(owner,d)||v.profile!==driver.profile){
      await halt(c,d,disconnected)
      return true
    }
    // During a normal run, or between a file edit and Live's successful
    // recheck, no action may rely on the former snapshot.
    const snap=await evidence(c,owner,source,deadline)
    if(!snap){
      if(row.ready)await save(c,d,iso(Math.min(Date.now()+5000,Date.parse(v.dueAt))))
      return false
    }
    const newer=d.version!==snap.version
    if(newer){
      if(!v.updates){
        await halt(c,d,sourceInvalid)
        return true
      }
      await dropPreview(c,d)
      restartReview(owner,d,snap.version)
      v.note='新版本已通过原职责核对，已撤回旧决定并重新核验。'
    }
    const invalid=recordListIssue(snap.text)
    if(invalid){
      await halt(c,d,invalid)
      return true
    }
    const style=preferences?.()
    if(v.presentationPin&&v.presentationPin!==style?.pin){
      await retirePresentation(c,owner,d)
      return true
    }
    const latest=await handoffStatus(c,d)
    const changed=latest&&v.handoff&&v.handoff.status!==latest
    if(!row.ready&&!changed&&!newer)return false
    if(changed&&v.handoff){
      v.handoff.status=latest
      if(!row.ready&&latest==='accepted'){
        await save(c,d,reviewAt(d))
        return true
      }
    }
    d.lastWindow=Date.now()>=Date.parse(v.dueAt)-60_000
    if(v.status==='decision'){
      // The user did not approve by the latest safe time. Revoking the
      // preview is not a proxy approval. Ask for the verified portion only.
      await dropPreview(c,d)
      closeCard(d)
      d.declined=true
      resetWake(d)
      receipt(d,{state:'private',notice:'未经本人确认，未发送。请仅交付现有核实结果和缺口。'})
    }else if(v.status==='waiting'){
      resetWake(d)
      const last=d.state?.entries.at(-1)?.action?.op
      if(last==='prepare_handoff'){
        receipt(d,{state:'private',notice:'本人另行确认过一次跨岗核查。只看 availability.handoff 的当前状态。答复正文留在原协作页，不能据此声称办结。'})
      }else{
        d.eventId=randomUUID()
        d.event={type:changed?'callback':'alarm',time:iso(),notice:changed?'办理状态已更新，请核对。':'复查时间到。'}
      }
      v.status='queued'
      delete d.wakeAt
    }
    if(exhausted(d,runtime)||!runtime&&(d.wakeCalls>=limits.wakeCalls||d.wakeActions>=limits.wakeActions)){
      await halt(c,d,cap)
      return true
    }
    if(runtime&&runtime.turnTimeoutMs!==null){
      d.wakeStartedAt??=Date.now()
      if(Date.now()>=wakeDeadline(d,runtime)){
        await halt(c,d,wakeExpired)
        return true
      }
    }
    const lease=randomUUID()
    await c.query(`UPDATE agency_live SET doc=$1,lease=$2,lease_until=clock_timestamp()+interval '30 seconds'
      WHERE id=$3`,[d,lease,v.id])
    return {owner,id:v.id,job:v.job,doc:d,lease,text:snap.text,presentation:v.presentationPin?style?.labels:undefined}
  })
}

// User edits and credential revocation may win any race. Check the original
// authority and exact source immediately before model I/O and again before
// committing anything. A failed check invalidates even a successful answer.
async function guarded(pool:Pool,claim:Claimed,getModel:ModelSource,work:(c:Client,d:Stored)=>Promise<void>){
  return scoped(pool,claim.owner,current(claim.owner),async(c,deadline)=>{
    const preferences=claim.doc.view.presentationPin?await presentationReader(c,claim.owner):undefined
    const found=await lock(c,claim.owner,claim.id)
    if(!found||!found.row.valid||found.row.lease!==claim.lease)return false
    const d=found.row.doc
    if(Date.now()>=Date.parse(d.view.dueAt)){await halt(c,d,missed,true);return false}
    if(!bound(claim.owner,d)||d.binding!==claim.doc.binding||d.view.profile!==getModel(claim.doc.runtime??null)?.profile){
      await halt(c,d,disconnected)
      return false
    }
    if(Date.now()>=wakeDeadline(d,claim.doc.runtime)){
      await halt(c,d,wakeExpired)
      return false
    }
    const snap=await evidence(c,claim.owner,found.source,deadline,false)
    if(!snap||snap.version!==claim.doc.version){
      await save(c,d,iso(Math.min(Date.now()+2000,Date.parse(d.view.dueAt))))
      return false
    }
    // Status can change between claim and review, or while the model is
    // composing its answer. Keep a share lock until this transaction ends.
    // Retire this proposal, not the ticket, and preserve all call charges.
    const lastWindow=Date.now()>=Date.parse(d.view.dueAt)-60_000
    const status=await handoffStatus(c,d)
    if(d.view.presentationPin&&preferences?.()?.pin!==d.view.presentationPin){
      await retirePresentation(c,claim.owner,d)
      return false
    }
    if(status!==claim.doc.view.handoff?.status||lastWindow!==claim.doc.lastWindow){
      await save(c,d,iso())
      return false
    }
    await work(c,d)
    return true
  })
}

// A business deadline may be up to 30 days away, beyond Node's 32-bit
// timer range. The renewable lease also checks both deadlines every 10 s.
export function proposalTimeout(d:Stored,runtime?:AgencyRuntime,now=Date.now()){
  const deadline=Math.min(Date.parse(d.view.dueAt),wakeDeadline(d,runtime))
  const ms=Math.max(1,deadline-now+5)
  return runtime?Math.min(ms,2_147_483_647):Math.min(ms,180_000)
}

export async function advanceAgency(pool:Pool,stop:AbortSignal,getModel:ModelSource,hooks?:AgencyLiveOptions){
  const claim=await take(pool,getModel)
  if(typeof claim==='boolean')return claim
  const runtime=claim.doc.runtime
  const controller=new AbortController()
  const budgetMs=proposalTimeout(claim.doc,runtime)
  const signal=AbortSignal.any([stop,controller.signal,AbortSignal.timeout(budgetMs)])
  const renew=()=>guarded(pool,claim,getModel,async c=>{
    await c.query("UPDATE agency_live SET lease_until=clock_timestamp()+interval '30 seconds' WHERE id=$1",[claim.id])
  })
  const timer=setInterval(()=>void renew().then(ok=>{if(!ok)controller.abort()}).catch(()=>controller.abort()),leaseMs/3)
  timer.unref()
  const model:AgencyModel=async(messages,token,schema)=>{
    const currentModel=getModel(runtime??null)
    if(!currentModel||claim.doc.view.profile!==currentModel.profile)throw Error('授权变化。')
    const reserved=await guarded(pool,claim,getModel,async(c,d)=>{
      if(exhausted(d,runtime)||!runtime&&d.wakeCalls>=limits.wakeCalls)throw Error(cap)
      // Reserve first. A crash or failed transport cannot reset consumption.
      d.view.callCount++
      d.wakeCalls++
      await c.query('UPDATE agency_live SET doc=$1 WHERE id=$2',[d,claim.id])
    })
    if(!reserved)throw Error('任务已变化。')
    token.throwIfAborted()
    // A provider ignoring cancellation must not keep the workbench open or
    // commit a late proposal. The persisted reservation still counts.
    const stopped=Promise.withResolvers<never>()
    const abort=()=>stopped.reject(token.reason)
    token.addEventListener('abort',abort,{once:true})
    try{return await Promise.race([currentModel(messages,token,schema),stopped.promise])}
    finally{token.removeEventListener('abort',abort)}
  }
  try{
    signal.throwIfAborted()
    const initial=claim.doc.state
    const input=observation(claim.doc,claim.text,claim.presentation,runtime)
    const step=await runAgency(initial,input,{model,signal,onTrace:hooks?.onTrace,runtime})
    signal.throwIfAborted()
    if(hooks?.onStep)hooks.onStep(structuredClone({state:initial,input,action:step.action,trace:step.trace}))
    await guarded(pool,claim,getModel,async(c,d)=>{
      const ready=applyAction(d,step,claim.text,runtime)
      if(!closed(d.view)&&exhausted(d,runtime)&&d.view.status!=='decision')await halt(c,d,cap)
      else await save(c,d,ready)
    })
  }catch(error){
    await guarded(pool,claim,getModel,async(c,d)=>{
      if(stop.aborted){
        await save(c,d,iso())
      }else if(error instanceof AgencyBlocked){
        // The shared loop already spent its one repair attempt. Transport
        // retries must never become extra chances to change a decision.
        await halt(c,d,'提议未通过执行前核验，本次已停止。'+(error.attempts.at(-1)?.issue??'').slice(0,160))
      }else if(!(error instanceof AgencyModelFailure)||++d.failures>1||exhausted(d,runtime)||!runtime&&d.wakeCalls>=limits.wakeCalls){
        await halt(c,d,'提议未能通过核验或模型连接失败。已停止，未自动更换服务。')
      }else{
        d.view.note='本轮未完成，将按原授权重试一次。'
        await save(c,d,iso(Math.min(Date.now()+5000,Date.parse(d.view.dueAt))))
      }
    })
  }finally{clearInterval(timer)}
  return true
}
