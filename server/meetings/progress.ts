import type {Pool} from 'pg'
import type {LiveJob} from '../../shared/live.ts'
import {correspondents} from '../../shared/handoff.ts'
import type {MeetingProgressItem,MeetingProgressView,MeetingTicket} from '../../shared/meeting-progress.ts'
import {fail,scoped,type Context} from '../store.ts'
import {verifiedMeetingSubject} from './followup.ts'

export function meetingProgressItem(job:LiveJob,now:number):MeetingProgressItem|undefined{
  if(job.status==='revoked')return
  const info=verifiedMeetingSubject(job)
  if(!info)return
  const {id,status,reviewAt,createdAt}=job
  const closedAt=info.task?.state==='closed'&&info.task.receipt?info.task.changedAt:undefined
  // A failure may also acknowledge an alarm. Only a retained, successful
  // report for this appointment can be offered as proof of a timed run.
  const checkedAt=status!=='paused'&&reviewAt&&job.reviewedAt===reviewAt?job.runs.find(run=>
    run.reviewAt===reviewAt&&run.signal===info.origin&&run.sourceEpoch===job.sourceEpoch&&
    run.goal===job.goal&&run.evidence[0]?.excerpt===job.notes&&Date.parse(run.at)>=Date.parse(reviewAt))?.at:undefined
  const state=closedAt?'closed':status==='failed'||status==='paused'?status:
    status==='queued'||status==='running'?'checking':checkedAt?'reviewed':
    !reviewAt?'tracking':Date.parse(reviewAt)<=now?'due':'scheduled'
  return {id,title:info.title,createdAt,reviewAt,checkedAt,closedAt,state,tickets:[]}
}

type RecordRow={job:LiveJob;tickets:MeetingTicket[];had:boolean}
export async function meetingProgress(pool:Pool,s:Context):Promise<MeetingProgressView>{
  if(!correspondents.some(role=>role===s.actor))fail(403)
  return scoped(pool,s,'live-'+s.actor,async c=>{
    // RLS independently fences the current tenant and job owner. A guest
    // invitation never grants access to the host's jobs, even after acceptance.
    // The sender sees only the status of formal tickets for these jobs.
    const {rows}=await c.query<RecordRow>(`
      SELECT j.body AS job, deliveries.* FROM live_jobs j CROSS JOIN LATERAL (
        SELECT count(*)>0 AS had, COALESCE(json_agg(json_build_object(
          'id',id,'recipient',recipient,'status',status,'expires',expires
        ) ORDER BY updated DESC) FILTER (WHERE status<>'withdrawn' AND expires>clock_timestamp()),'[]') AS tickets
        FROM live_handoffs WHERE sender=$1 AND job=j.id AND status<>'preview'
      ) deliveries
      WHERE j.body ? 'meetingProof' AND j.body->>'status'<>'revoked'
      ORDER BY j.body->>'createdAt' DESC
    `,[s.actor])
    // Received tickets are counted across the entire inbox. Never reveal
    // whether someone else's question originated in a particular meeting.
    const {rows:[{count}]}=await c.query<{count:number}>(`
      SELECT count(*)::int AS count FROM live_handoffs WHERE recipient=$1
        AND status IN ('pending','accepted') AND expires>clock_timestamp()
    `,[s.actor])
    const now=Date.now()
    const list:MeetingProgressItem[]=[]
    for(const {job,tickets,had} of rows){
      const row=meetingProgressItem(job,now)
      if(!row)continue
      row.tickets=tickets.filter(t=>Date.parse(t.expires)>now)
      if(had&&!row.tickets.length)row.ended=true
      list.push(row)
    }
    return {now:new Date(now).toISOString(),team:!!s.device,incoming:count,rows:list}
  })
}
