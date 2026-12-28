import {correspondents,type HandoffStatus,type ReplyReview} from '../../shared/handoff.ts'
import type {RuntimeItem} from '../../shared/runtime-overview.ts'
import {handoffReviewProjection} from '../live/handoff.ts'
import type {Client,Context} from '../store.ts'

type Row={id:string;sent:boolean;status:HandoffStatus;review:ReplyReview|null;updated:Date;expires:Date}
type Step=Pick<RuntimeItem,'state'|'detail'>
function reviewStep(review:ReplyReview|null):Step{
  switch(review?.state){
    case 'pending':return {state:'waiting',detail:'已收到答复，等待原职责复核'}
    case 'checking':return {state:'running',detail:'正在对照原职责的资料复核答复'}
    case 'paused':return {state:'review',detail:'原职责已暂停，恢复后可继续复核有效答复'}
    case 'blocked':return {state:'stopped',detail:'岗位授权已失效，请核对双方权限'}
    case 'stale':return {state:'review',detail:'资料范围已变化，请按当前资料重新核查'}
    case 'mismatch':return {state:'review',detail:'单据编号不一致，请核对是否为同一笔业务'}
    case 'failed':return {state:'failed',detail:'复核未完成，下次调查成功后会再核对有效答复'}
    case 'done':
      if(review.basisUnavailable==='paused')return {state:'review',detail:'原职责已暂停，恢复后可查看保留的依据'}
      if(review.basisUnavailable==='missing')return {state:'review',detail:'本次依据已过保留期，请按当前资料重新核查'}
      if(review.runAt&&Number.isFinite(Date.parse(review.runAt)))return {state:'review',detail:'原职责已复核，请核对本次依据和下一步'}
  }
  return {state:'review',detail:'已收到答复，请对照原职责人工核实'}
}
function handoffStep({sent,status,review}:Row):Step{
  if(status==='declined'||status==='sealed'){
    const action=status==='declined'?'拒绝核查':'收回答复'
    return sent?{state:'review',detail:'对方已'+action+'，请重新核实'}:{state:'stopped',detail:'本岗已'+action}
  }
  if(status==='answered')return sent?reviewStep(review):{state:'done',detail:'本岗已答复，可查看工单'}
  if(sent)return {state:'waiting',detail:status==='accepted'?'对方已受理，等待答复':'已发出核查，等待对方受理'}
  return {state:'review',detail:status==='accepted'?'本岗已受理，请核对后答复':'收到岗位核查，请决定是否受理'}
}

// Run under the caller's live RLS scope. Unlike a relay ticket, only a
// sender's local handoff can refer to a private duty or its review.
export async function handoffTasks(c:Client,s:Context):Promise<RuntimeItem[]>{
  if(!correspondents.some(a=>a===s.actor))return []
  const {rows}=await c.query<Row>(`SELECT id,sender=$1 AS sent,status,updated,expires,${handoffReviewProjection}
    FROM live_handoffs WHERE status IN ('pending','accepted','answered','declined','sealed')
      AND expires>clock_timestamp() AND (recipient=$1 OR sender=$1 AND EXISTS(
        SELECT 1 FROM live_jobs j WHERE j.id=live_handoffs.job AND j.body->>'status'<>'revoked'))`,[s.actor])
  return rows.map(r=>{
    const checked=r.review&&'at' in r.review?Date.parse(r.review.at):0
    return {source:'handoff',id:'handoff:'+r.id,href:'#/handoff?ticket='+r.id,
      title:r.sent?'发出的岗位核查':'收到的岗位核查',updatedAt:Math.max(r.updated.getTime(),checked||0),
      expiresAt:r.expires.getTime(),...handoffStep(r)}
  })
}
