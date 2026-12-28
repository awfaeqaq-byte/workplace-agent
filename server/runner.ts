import type { Pool } from 'pg'
import {isDeepStrictEqual} from 'node:util'
import { setScope, tx, fail, type Client } from './store.ts'
import { reviewTask, permitted } from './upstream/radar/review.ts'
import { T, clock, nextNine, type Trace, type Evidence, type Decision } from '../shared/sales.ts'
import { type Task, load, write, mark, hasScope, invalidate, advanceTime, stopTask, nextDraftId, sourceSignature, latestEvidence } from './sales.ts'
import { grounded, investigate, rejectedReview, type Tools } from './harness.ts'
import { salesAccount, salesRefs, sourceData } from './samples.ts'
import { assessSales, privateDraft, type InquiryKey } from './sales-evidence.ts'
import { isSalesReviewEnabled, reviewSales } from './eval/review.ts'

export type Outcome = {result:Decision;trace:Trace[];draft?:string;error?:string}
const {noticeId,customerId,inquiryId,signer,ownerId}=salesAccount
// A pending evidence request spans retries. Its success retires the pending
// flag, while callbacks on this mandate still require explicit draft approval.
const requiresDraftApproval=(b:Task['body'])=>!!(b.evidenceOnly||b.manualDraftOnly)
const mandate=(task:Task)=>({at:task.sim_min,scope:task.body.scope,previous:task.body.result.evidence})
const retryDecision=(error:string,evidence:Evidence[]):Decision=>({status:'retry',reason:error+'，本轮无法确认结果。',evidence})
class SourceConflict extends Error{
  statusCode=409
}
async function checkVersion(c:Client,task:Task,record:Evidence){
  const stored=await latestEvidence(c,task,record.id)
  if(!stored)return
  if(stored.version>record.version)throw new SourceConflict('来源版本早于已核实记录')
  if(stored.version===record.version&&!isDeepStrictEqual(stored.body,record))
    throw new SourceConflict('同一版本出现不同原文')
}
const take=`SELECT tenant FROM tasks WHERE scope='sales'
  AND (expires_at IS NULL OR expires_at<=clock_timestamp())
  AND (cardinality(pending)>0 OR due_at<=sim_min OR playback_at<=clock_timestamp())
  ORDER BY updated_at FOR UPDATE SKIP LOCKED LIMIT 1`

/** A tiny non-business index lookup is the only unscoped worker read. All
 * evidence and writes run under the same per-workspace RLS policy as the API. */
export async function claim(pool:Pool,leaseMs=35000):Promise<Task|null>{
  return tx(pool,async c=>{
    const r=await c.query(take)
    const tenant=r.rows[0]?.tenant
    if(!tenant)return null
    await setScope(c,tenant,'sales')
    const t=await load(c)
    if(!hasScope(t)){
      t.pending=[];t.playback_at=null;t.due_at=null
      await write(c,t)
      return null
    }
    if(!t.pending.length && t.playback_at && (t.due_at===null||t.due_at>t.sim_min)){
      const next=t.sim_min<T.poll?'poll':(t.sim_min<T.early && t.body.scenario==='corrected')?'early':'due'
      const note=advanceTime(t,next)
      if(t.body.scenario==='revoked'&&t.sim_min>=T.due)await stopTask(c,t,true)
      else if(!t.pending.length)await mark(c,t,'poll',next==='poll'?'来源检查 · 公告未变':'到达演示终点',note)
      t.playback_at=t.sim_min<T.due && t.status!=='stopped'?new Date(Date.now()+2000):null
      await write(c,t)
      return null
    }
    const due=reviewTask({status:t.status,dueAt:t.due_at,delegated:hasScope(t)},t.sim_min,t.pending)
    if(due.skip){t.pending=[];t.due_at=null;await write(c,t);return null}
    const claimed=await c.query<Task>(`UPDATE tasks SET lease_epoch=lease_epoch+1,
       expires_at=clock_timestamp()+($1::int*interval '1 millisecond'),pending=$2
       WHERE case_id=$3 RETURNING *`,[leaseMs,due.reasons,t.case_id])
    return claimed.rows[0]
  })
}
export async function guarded(c:Client,t:Task,exclusive=false):Promise<Task>{
  const match=await c.query<Task>(`SELECT * FROM tasks
    WHERE generation=$1 AND revision=$2 AND lease_epoch=$3
      AND expires_at>clock_timestamp() AND case_id=$4 AND tenant=$5 AND scope='sales'
    ${exclusive?'FOR UPDATE':'FOR SHARE'}`,[t.generation,t.revision,t.lease_epoch,t.case_id,t.tenant])
  const live=match.rows[0]
  if(!live || !hasScope(live))fail(409,'已丢弃失效的后台结果')
  return live
}
export async function runRound(pool:Pool,t:Task,signal:AbortSignal):Promise<Outcome>{
  const trace:Trace[]=[]
  const delivered=new Map<string,Evidence>()
  let draft:string|undefined
  let reads=0
  const read=async(id:string,target?:InquiryKey)=>{
    signal.throwIfAborted()
    if(++reads>4||!permitted('read','read'))throw Error('读取预算已用完')
    return tx(pool,async c=>{
      await setScope(c,t.tenant,t.scope)
      const live=await guarded(c,t)
      if(id===inquiryId){
        const ready=assessSales(mandate(live),[delivered.get(noticeId),delivered.get(customerId)])
        if(!('read' in ready)||ready.read!=='inquiry'||!isDeepStrictEqual(ready.key,target))
          fail(403,'尚未核实当前委托中的主体、客户和项目，不提供询价。')
      }
      if(id===inquiryId && live.body.scenario==='timeout' && !live.body.connectorRecovered && live.sim_min>=T.poll) {
        trace.push({tool:'readOwn(inquiry)',note:'连接器超时，结果未知'})
        throw Error('CRM 连接器超时')
      }
      const rec=sourceData(live,id)
      if(rec)await checkVersion(c,live,rec)
      const label=id===noticeId?'readPublic':id===customerId?'readOwn(customer)':'readOwn(inquiry)'
      const old=t.body.result.evidence.find(x=>x.id===id)
      const cached=!!(old && rec && grounded(old,rec))
      trace.push({tool:label,note:rec?(cached?'重验有效 · ':'读取 · ')+rec.id+' v'+rec.version:'暂未查到可用记录'})
      if(rec)delivered.set(id,structuredClone(rec))
      signal.throwIfAborted()
      return rec
    })
  }
  const tools:Tools={
    readPublic:()=>read(noticeId),
    readOwn:(kind,target)=>read(kind==='customer'?customerId:inquiryId,target)
  }
  if(t.body.access.canDraft && !requiresDraftApproval(t.body))tools.saveDraft=async(content,refs)=>{
    signal.throwIfAborted()
    await tx(pool,async c=>{
      await setScope(c,t.tenant,t.scope)
      const live=await guarded(c,t)
      if(requiresDraftApproval(live.body)||!live.body.access.canDraft || !permitted('create_draft','local'))fail(403)
      if(refs.length!==salesRefs.length || salesRefs.some((id,i)=>{
        const r=refs[i], src=delivered.get(id)
        return !r || !src || !r.confirmed || !grounded(r,src)
      }))fail(409,'来源与引用不匹配')
    })
    draft=content
    trace.push({tool:'saveDraft',note:'原文复核通过，待事务写入'})
    return nextDraftId(t)
  }
  if(isSalesReviewEnabled())tools.verify=async(input,sig)=>{
    const decision=await reviewSales(input,sig)
    trace.push({tool:'Mastra · 本机复核',note:decision.approved?'逐条引用已匹配':'转人工复核'})
    return decision
  }
  try {
    const result=await investigate({
      ...mandate(t),caseId:t.case_id,caseRevision:t.revision,goal:'跟进本人老客户的扩建计划',
      missing:t.body.result.missing,triggers:t.pending,signer,evidenceOnly:requiresDraftApproval(t.body)
    },tools,signal)
    signal.throwIfAborted()
    return {result,trace,draft}
  }catch(e){
    if((e as {statusCode?:number}).statusCode)throw e
    const error=signal.aborted?'单轮调查超过 30 秒':(e as Error).message==='CRM 连接器超时'?'CRM 连接器超时':'本机复核服务异常'
    return {trace,error,result:retryDecision(error,[...delivered.values()])}
  }
}
function validateDelivery(task:Task,{result,draft,error}:Outcome){
  const reject=()=>fail(409,'当前委托、证据或备稿结果已变化，请重新核查。')
  if(!Array.isArray(result.evidence)||result.evidence.length>salesRefs.length)return reject()
  // Replay only the authorized lookup prefix. A genuine record from a later
  // stage still isn't admissible after an out-of-scope or ambiguous match.
  const input=mandate(task)
  const records:Evidence[]=[]
  for(const id of salesRefs){
    if(error!==undefined&&records.length===result.evidence.length)break
    const source=sourceData(task,id)
    if(!source)break
    records.push(source)
    if('decision' in assessSales(input,records))break
  }
  if(error!==undefined){
    if(!['单轮调查超过 30 秒','CRM 连接器超时','本机复核服务异常'].includes(error)||
      draft!==undefined||!isDeepStrictEqual(result,retryDecision(error,records)))reject()
    return
  }
  // An absent connector response is distinct from an unexecuted step.
  const check=assessSales(input,[...records,undefined])
  if(!('decision' in check))return reject()
  const expected=check.decision
  if(!check.opportunity){
    if(draft!==undefined||!isDeepStrictEqual(result,expected))reject()
    return
  }
  if(isSalesReviewEnabled()){
    if(result.status==='manual'){
      if(draft!==undefined||!isDeepStrictEqual(result,rejectedReview(expected.evidence)))reject()
      return
    }
    expected.verification='model'
  }
  const writeDraft=!requiresDraftApproval(task.body)&&task.body.access.canDraft&&permitted('create_draft','local')
  if(writeDraft)expected.draft=nextDraftId(task)
  if(!isDeepStrictEqual(result,expected)||draft!==(writeDraft?privateDraft(check.opportunity,signer):undefined))reject()
}

export async function commit(pool:Pool,t:Task,out:Outcome,worker:string){
  // Take a private copy before the first await. Later mutations by a caller
  // cannot replace a checked reference, decision or draft during the transaction.
  out=structuredClone(out)
  return tx(pool,async c=>{
    await setScope(c,t.tenant,t.scope)
    const live=await guarded(c,t,true)
    const b=live.body
    const {result,trace}=out
    validateDelivery(live,out)
    for(const e of result.evidence){
      const src=sourceData(live,e.id)
      if(!src || !grounded(e,src))fail(409,'证据版本已变更')
      await checkVersion(c,live,src)
      const saved=await c.query(`INSERT INTO evidence(tenant,generation,id,version,body)
        VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,[t.tenant,t.generation,e.id,e.version,src])
      if(!saved.rowCount){
        const existing=await c.query('SELECT body FROM evidence WHERE generation=$1 AND id=$2 AND version=$3 FOR SHARE',
          [t.generation,e.id,e.version])
        if(!isDeepStrictEqual(existing.rows[0]?.body,src))throw new SourceConflict('同一版本出现不同原文')
      }
    }
    if(requiresDraftApproval(b)){
      if(b.evidenceOnly&&!out.error){
        b.manualDraftOnly=true
        delete b.evidenceOnly
      }
      delete result.draft
      if(b.access.canDraft && result.status==='review' && b.result.draft &&
        sourceSignature(b.result)===sourceSignature(result))result.draft=b.result.draft
      else if(b.result.draft)await invalidate(c,live)
    }else if(result.draft && out.draft && result.status==='review' && b.access.canDraft && !out.error){
      const signature=sourceSignature(result)
      const active=(await c.query('SELECT id,sources FROM drafts WHERE generation=$1 AND active FOR UPDATE',[t.generation])).rows[0]
      if(active && active.sources===signature) {
        result.draft=active.id
        if(trace.at(-1)?.tool==='saveDraft')trace.at(-1)!.note='已有有效私稿，沿用原稿和修改'
      }else{
        await invalidate(c,live)
        await c.query(`INSERT INTO drafts(tenant,generation,id,owner_id,sources,content) VALUES($1,$2,$3,$4,$5,$6)`,
          [t.tenant,t.generation,result.draft,ownerId,signature,out.draft])
        b.versionCount++
        if(trace.at(-1)?.tool==='saveDraft')trace.at(-1)!.note='已保存本人草稿 · 未发送'
      }
    }else{
      delete result.draft
      await invalidate(c,live)
    }
    const before=live.due_at
    b.runs++
    b.toolCalls+=trace.length
    b.result=result
    b.attempts=out.error?b.attempts+1:0
    b.error=out.error
    if(out.error && b.attempts>=3){
      result.status='manual'
      result.reason='连续三次技术错误，已暂停自动重试，请人工核实。'
    }
    live.status=result.status
    if(b.runs===1&&live.sim_min===T.monday)live.sim_min+=2
    const now=live.sim_min
    live.due_at=result.status==='waiting'?(before!==null&&before>now?before:nextNine(now)):
      result.status==='retry'?now+5*b.attempts:null
    const triggers=[...live.pending]
    live.pending=[]
    if(['silent','manual','review'].includes(live.status))live.playback_at=null
    const meta={triggers,worker,tools:trace,revision:t.revision,epoch:t.lease_epoch,refs:result.evidence.map(e=>e.id)}
    const title=result.status==='review'?(result.draft?'私有草稿待复核':'跟进建议待复核'):
      result.status==='silent'?'不关联该客户':result.status==='manual'?'转人工核实':
      result.status==='retry'?'查询异常，已安排重试':(result.missing?.endsWith('历史询价')?'等待历史询价':'仍需补证')
    await mark(c,live,'round',title,result.reason+(live.due_at!==null?` ${clock(live.due_at)} 再查。`:''),meta)
    await write(c,live,true)
    return live
  })
}
export async function workOnce(pool:Pool,worker:string){
  const t=await claim(pool)
  if(!t)return false
  const signal=AbortSignal.timeout(30_000)
  try{
    const out=await runRound(pool,t,signal)
    if(signal.aborted && !out.error)fail(409,'已超时的调查不可提交')
    await commit(pool,t,out,worker)
  }catch(e){
    if(e instanceof SourceConflict){
      // A persistent source conflict is not a stale lease. Stop automatic
      // retries under the original lease and leave the stored sources intact.
      try{
        await tx(pool,async c=>{
          await setScope(c,t.tenant,t.scope)
          const live=await guarded(c,t,true)
          await invalidate(c,live)
          const reason=e.message+'，已暂停自动跟进，请人工核实。'
          live.status='manual'
          live.body.result={status:'manual',reason,evidence:[]}
          live.body.runs++
          delete live.body.error
          live.pending=[];live.due_at=null;live.playback_at=null
          await mark(c,live,'round','来源版本冲突',reason,{worker,epoch:t.lease_epoch})
          await write(c,live,true)
        })
      }catch(conflict){
        if((conflict as {statusCode?:number}).statusCode!==409)throw conflict
      }
      return true
    }
    if((e as {statusCode?:number}).statusCode!==409)throw e
    // A new generation, lease or revocation superseded this one. The new pending
    // reasons have not been consumed. Do not touch any of the winner's records.
  }
  return true
}
