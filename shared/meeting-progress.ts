import type {Ticket} from './handoff.ts'
import type {LiveJob,ReviewRecovery} from './live.ts'
import {recoveryLabel} from './recovery-label.ts'
import {privateMeetingScope} from './meeting-minutes.ts'

export type MeetingTicket=Pick<Ticket,'id'|'recipient'|'expires'>&{
  status:Exclude<Ticket['status'],'preview'|'withdrawn'>
}
// Own-role receipt only. No transcript, reminder contents, evidence, reply,
// other party's job id or account details are needed to show these states.
export type MeetingProgressItem={
  id:string;title:string;createdAt:string;reviewAt?:string;checkedAt?:string;closedAt?:string
  recovery?:Pick<LiveJob,'reviewAt'|'status'|'reviewRecovery'>
  state:'checking'|'scheduled'|'tracking'|'due'|'reviewed'|'failed'|'paused'|'closed'
  tickets:MeetingTicket[];ended?:true
}
export type MeetingProgressView={
  now:string;team:boolean;incoming:number;rows:MeetingProgressItem[]
}

// Keep the desk and the private progress endpoint on the same evidence rule.
// An alarm timestamp survives a failed read and is not proof of a timed run.
export function meetingReview(job:LiveJob,origin=job.runs[0]?.signal):Pick<MeetingProgressItem,'checkedAt'|'recovery'>{
  const {status,reviewAt,reviewedAt,reviewRecovery:r}=job
  if(!reviewAt||reviewedAt!==reviewAt||status==='paused'||status==='revoked'||!privateMeetingScope(job))return {}
  const checkedAt=origin?.startsWith('meeting:')?job.runs.find(run=>
    run.reviewAt===reviewAt&&run.signal===origin&&run.sourceEpoch===job.sourceEpoch&&
    run.goal===job.goal&&run.evidence[0]?.excerpt===job.notes&&Date.parse(run.at)>=Date.parse(reviewAt))?.at:undefined
  if(!r||!recoveryLabel(job)||!Number.isSafeInteger(r.attempts)||r.attempts<0)return {checkedAt}
  // Project an allowlist, never the original job, data, tool or exception.
  const reviewRecovery:ReviewRecovery={reviewAt,state:r.state,attempts:r.attempts}
  if(r.state==='recovered'){
    if(!checkedAt||checkedAt!==r.recoveredAt)return {checkedAt}
    reviewRecovery.recoveredAt=checkedAt
  }else if(r.state!=='exhausted'){
    if(!r.retryAt||!Number.isFinite(Date.parse(r.retryAt)))return {checkedAt}
    reviewRecovery.retryAt=new Date(r.retryAt).toISOString()
  }
  return {checkedAt,recovery:{reviewAt,status,reviewRecovery}}
}
