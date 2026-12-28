import type { Pool } from 'pg'
import { setScope, tx, fail, type Client } from './store.ts'
import { reviewTask, permitted } from './upstream/radar/review.ts'
import { T, clock, nextNine, type Trace, type Evidence, type Decision } from '../shared/sales.ts'
import { type Task, load, write, mark, hasScope, invalidate, advanceTime, stopTask, nextDraftId, sourceSignature } from './sales.ts'
import { grounded, investigate, type Tools } from './harness.ts'
import { sourceData } from './samples.ts'
import { isSalesReviewEnabled, reviewSales } from './eval/review.ts'

export type Outcome = {result:Decision;trace:Trace[];draft?:string;error?:string}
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
  const read=async(id:string)=>{
    signal.throwIfAborted()
    if(++reads>4||!permitted('read','read'))throw Error('读取预算已用完')
    return tx(pool,async c=>{
      await setScope(c,t.tenant,t.scope)
      const live=await guarded(c,t)
      if(id==='Q17' && (!delivered.get('C17')?.subject || delivered.get('C17')?.subject!==delivered.get('N8')?.subject))
        fail(403,'主体未核实，不提供询价。')
      if(id==='Q17' && live.body.scenario==='timeout' && !live.body.connectorRecovered && live.sim_min>=T.poll) {
        trace.push({tool:'readOwn(inquiry)',note:'连接器超时，结果未知'})
        throw Error('CRM 连接器超时')
      }
      const rec=sourceData(live,id)
      const label=id==='N8'?'readPublic':id==='C17'?'readOwn(customer)':'readOwn(inquiry)'
      const old=t.body.result.evidence.find(x=>x.id===id)
      const cached=!!(old && rec && grounded(old,rec))
      trace.push({tool:label,note:rec?(cached?'重验有效 · ':'读取 · ')+rec.id+' v'+rec.version:'暂未查到可用记录'})
      if(rec)delivered.set(id,structuredClone(rec))
      signal.throwIfAborted()
      return rec
    })
  }
  const tools:Tools={
    readPublic:()=>read('N8'),
    readOwn:kind=>read(kind==='customer'?'C17':'Q17')
  }
  if(t.body.access.canDraft && !t.body.evidenceOnly)tools.saveDraft=async(content,refs)=>{
    signal.throwIfAborted()
    await tx(pool,async c=>{
      await setScope(c,t.tenant,t.scope)
      const live=await guarded(c,t)
      if(!live.body.access.canDraft || !permitted('create_draft','local'))fail(403)
      if(refs.length!==3 || ['N8','C17','Q17'].some(id=>{
        const r=refs.find(x=>x.id===id), src=delivered.get(id)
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
      caseId:t.case_id,caseRevision:t.revision,at:t.sim_min,goal:'跟进本人老客户的扩建计划',
      previous:t.body.result.evidence,missing:t.body.result.missing,scope:t.body.scope,triggers:t.pending
    },tools,signal)
    signal.throwIfAborted()
    return {result,trace,draft}
  }catch(e){
    if((e as {statusCode?:number}).statusCode)throw e
    const error=signal.aborted?'单轮调查超过 30 秒':(e as Error).message==='CRM 连接器超时'?'CRM 连接器超时':'本机复核服务异常'
    return {trace,error,result:{status:'retry',reason:error+'，本轮无法确认结果。',evidence:[...delivered.values()]}}
  }
}
export async function commit(pool:Pool,t:Task,out:Outcome,worker:string){
  return tx(pool,async c=>{
    await setScope(c,t.tenant,t.scope)
    const live=await guarded(c,t,true)
    const b=live.body
    const {result,trace}=out
    for(const e of result.evidence){
      const src=sourceData(live,e.id)
      if(!src || !grounded(e,src))fail(409,'证据版本已变更')
      await c.query(`INSERT INTO evidence(tenant,generation,id,version,body)
        VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,[t.tenant,t.generation,e.id,e.version,src])
    }
    if(b.evidenceOnly){
      // A technical retry (including manual recovery) continues the same
      // chat request. It must not regain the demo's automatic draft tool.
      if(!out.error)delete b.evidenceOnly
      delete result.draft
      if(b.access.canDraft && result.status==='review' && b.result.draft &&
        sourceSignature(b.result)===sourceSignature(result))result.draft=b.result.draft
    }else if(result.draft && out.draft && result.status==='review' && b.access.canDraft && !out.error){
      const signature=sourceSignature(result)
      const active=(await c.query('SELECT id,sources FROM drafts WHERE generation=$1 AND active FOR UPDATE',[t.generation])).rows[0]
      if(active && active.sources===signature) {
        result.draft=active.id
        if(trace.at(-1)?.tool==='saveDraft')trace.at(-1)!.note='已有有效私稿，沿用原稿和修改'
      }else{
        await invalidate(c,live)
        await c.query(`INSERT INTO drafts(tenant,generation,id,owner_id,sources,content) VALUES($1,$2,$3,'lin',$4,$5)`,
          [t.tenant,t.generation,result.draft,signature,out.draft])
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
      result.status==='retry'?'查询异常，已安排重试':(result.missing==='二号线历史询价'?'等待历史询价':'仍需补证')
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
    if((e as {statusCode?:number}).statusCode!==409)throw e
    // A new generation, lease or revocation superseded this one. The new pending
    // reasons have not been consumed. Do not touch any of the winner's records.
  }
  return true
}
