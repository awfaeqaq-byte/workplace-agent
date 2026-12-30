import type {LiveJob,LiveRun,Mission,ReviewRecovery} from '../../shared/live.ts'
import {isSearchSummary,searchProviders} from './sources.ts'

// Replies and early retries share the same strictly local read boundary.
// A public URL, specialised investigation or model never gets an extra call.
export function localReplySource(job:LiveJob){
  // Older queue entries may omit urls. Keep them on their normal schedule.
  if(!Array.isArray(job.urls))return false
  return !!(job.notes||job.feed||job.workFile)&&!job.query&&!job.urls.length&&!job.research&&!job.policy&&!job.crm&&!job.bid
}

export function pendingReview(job:LiveJob){
  const r=job.reviewRecovery
  return r&&r.state!=='recovered'&&r.reviewAt===job.reviewAt&&job.reviewedAt===r.reviewAt?r:undefined
}

export function pendingFollow(item:Mission){
  const r=item.followRecovery
  return r&&r.state!=='recovered'&&item.state==='tracking'&&item.reminded&&r.reviewAt===item.followAt?r:undefined
}

// One lease reads all due items. Changing one appointment cannot cancel a
// separate case's retry or cause an extra read for a mixed-source duty.
export function earlyReview(job:LiveJob){
  if(!localReplySource(job))return
  let earliest=Infinity
  function consider(r?:ReviewRecovery){
    if(r?.state==='scheduled'&&r.retryAt)earliest=Math.min(earliest,Date.parse(r.retryAt))
  }
  consider(pendingReview(job))
  for(const item of job.book?.cases??[])consider(pendingFollow(item))
  if(Number.isFinite(earliest))return earliest
}

const delays=[60_000,300_000]
// A single durable lease owns the regular check, file events and retries.
// Count completed attempts only. A lost lease may resume the same attempt.
export function deferReview(job:LiveJob,now:number,cycle:number){
  if(!job.reviewAt||job.reviewAt!==job.reviewedAt)return
  job.reviewRecovery=nextRecovery(job,job.reviewAt,pendingReview(job),now,cycle)
}

export function nextRecovery(job:LiveJob,reviewAt:string,r:ReviewRecovery|undefined,now:number,cycle:number):ReviewRecovery{
  const attempts=r?r.attempts+1:0
  if(!localReplySource(job)){
    return {reviewAt,state:'regular',attempts,retryAt:new Date(cycle).toISOString()}
  }else if(attempts>=delays.length){
    return {reviewAt,state:'exhausted',attempts}
  }else{
    const retry=now+delays[attempts]
    return {reviewAt,state:retry<cycle?'scheduled':'regular',attempts,
      retryAt:new Date(Math.min(retry,cycle)).toISOString()}
  }
}

// The reader drops search summaries and keeps the search URL as the
// parent of each original. Only that provenance can satisfy a query.
function fromQuery(parent:string,query:string){
  const url=URL.parse(parent)
  return url?.protocol==='https:'&&searchProviders.bing.hosts.includes(url.host)&&
    /^\/search\/?$/i.test(url.pathname)&&url.searchParams.get('q')===query
}

// Check direct sources and the approved search separately. A local excerpt
// or a discovered link cannot replace an unavailable nominated source.
export function hasReviewEvidence(job:LiveJob,run:LiveRun,reviewAt=job.reviewAt){
  if(!reviewAt||!Array.isArray(job.urls)||run.goal!==job.goal||run.sourceEpoch!==job.sourceEpoch)return false
  const deadline=Date.parse(reviewAt)
  if(!(Date.parse(run.at)>=deadline))return false
  const evidence=run.evidence.filter(e=>e.excerpt.trim()&&Date.parse(e.at)>=deadline&&!isSearchSummary(e))
  const remote=evidence.filter(e=>e.url&&!e.parent)
  if(!evidence.length||run.research?.status==='blocked'||
    (job.notes||job.feed||job.workFile)&&!evidence.some(e=>!e.url)||
    remote.length<job.urls.length||
    job.query&&!job.onSignal&&!evidence.some(e=>e.url&&e.parent&&fromQuery(e.parent,job.query)))return false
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
