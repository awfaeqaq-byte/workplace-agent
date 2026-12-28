import type {LiveJob} from './live.ts'

// Never present an alarm acknowledgement as a successful check.
export function recoveryLabel(job:Pick<LiveJob,'reviewAt'|'status'|'reviewRecovery'>){
  const r=job.reviewRecovery
  if(!r||r.reviewAt!==job.reviewAt||job.status==='revoked'||job.status==='paused')return
  if(job.status==='queued'||job.status==='running')return
  if(r.state==='recovered')return job.status==='failed'?undefined:'第 '+r.attempts+' 次补查已取得记录，仍需核实结果'
  if(r.state==='scheduled')return '到点核查未成功，已安排第 '+(r.attempts+1)+' 次本机补查'
  if(r.state==='regular')return '到点核查未成功，将在原定周期补查'
  if(r.state==='exhausted')return '已补查 '+r.attempts+' 次，仍缺少依据，请检查来源'
}
