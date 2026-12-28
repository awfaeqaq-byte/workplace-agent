import type {LiveJob,LiveRun} from '../../shared/live.ts'

// Replies and early retries share the same strictly local read boundary.
// A public URL, specialised investigation or model never gets an extra call.
export function localReplySource(job:LiveJob){
  return !!(job.notes||job.feed||job.workFile)&&!job.query&&!job.urls.length&&!job.research&&!job.policy&&!job.crm&&!job.bid
}

export function pendingReview(job:LiveJob){
  const r=job.reviewRecovery
  return r&&r.state!=='recovered'&&r.reviewAt===job.reviewAt&&job.reviewedAt===r.reviewAt?r:undefined
}

export function earlyReview(job:LiveJob){
  const r=pendingReview(job)
  if(r?.state==='scheduled'&&r.retryAt&&localReplySource(job))return Date.parse(r.retryAt)
}

const delays=[60_000,300_000]
// A single durable lease owns the regular check, file events and retries.
// Count completed attempts only. A lost lease may resume the same attempt.
export function deferReview(job:LiveJob,now:number,cycle:number){
  const r=pendingReview(job)
  if(!job.reviewAt||job.reviewAt!==job.reviewedAt)return
  const attempts=r?r.attempts+1:0
  const reviewAt=job.reviewAt
  if(!localReplySource(job)){
    job.reviewRecovery={reviewAt,state:'regular',attempts,retryAt:new Date(cycle).toISOString()}
  }else if(attempts>=delays.length){
    job.reviewRecovery={reviewAt,state:'exhausted',attempts}
  }else{
    const retry=now+delays[attempts]
    job.reviewRecovery={reviewAt,state:retry<cycle?'scheduled':'regular',attempts,
      retryAt:new Date(Math.min(retry,cycle)).toISOString()}
  }
}

// A report may contain a local excerpt even when all remote reads failed.
// An older copy or a link discovered on another page is not a fresh read.
export function hasReviewEvidence(job:LiveJob,run:LiveRun){
  if(!job.reviewAt||run.goal!==job.goal||run.sourceEpoch!==job.sourceEpoch)return false
  const deadline=Date.parse(job.reviewAt)
  if(!(Date.parse(run.at)>=deadline))return false
  const evidence=run.evidence.filter(e=>e.excerpt.trim()&&Date.parse(e.at)>=deadline)
  const remote=evidence.filter(e=>e.url&&!e.parent)
  if(!evidence.length||run.research?.status==='blocked'||
    (job.notes||job.feed||job.workFile)&&!evidence.some(e=>!e.url)||
    remote.length<job.urls.length+Number(!!job.query&&!job.onSignal))return false
  return true
}

export function completeReview(job:LiveJob,run:LiveRun){
  const r=pendingReview(job)
  if(!r||!hasReviewEvidence(job,run))return false
  job.reviewRecovery={reviewAt:r.reviewAt,state:'recovered',attempts:r.attempts+1,recoveredAt:run.at}
  run.reviewAt=r.reviewAt
  run.trace.push('已补查原约定的资料，保留首次提醒时间。核对资料不代表事项已办结。')
  return true
}
