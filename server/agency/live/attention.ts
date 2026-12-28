import type {AttentionKind,AttentionSummary} from '../../../shared/agency-live.ts'
import type {Client,Context} from '../../store.ts'
import {day,iso} from './types.ts'

type Sample={task:string;kind:AttentionKind;end:number;duration:number}

// A visible panel is an exposure proxy, not proof someone read it. With two
// tabs open, merge overlapping intervals first. Resolve simultaneous labels
// to the most specific action so a second view never doubles total time.
export function attentionSummary(samples:Sample[],now=Date.now()):AttentionSummary{
  const midnight=Math.floor(now/day)*day
  const summary:AttentionSummary={day:iso(now).slice(0,10),activeMs:0,byKind:{review:0,decision:0,resume:0},tasks:0}
  const tasks=new Set<string>()
  const boundaries:{at:number;kind:AttentionKind;delta:number}[]=[]
  for(const {task,kind,end,duration} of samples){
    const from=Math.max(midnight,end-duration)
    const to=Math.min(now,end)
    if(to<=from)continue
    tasks.add(task)
    boundaries.push({at:from,kind,delta:1},{at:to,kind,delta:-1})
  }
  const active:Record<AttentionKind,number>={decision:0,resume:0,review:0}
  let previous=midnight
  for(const {at,kind,delta} of boundaries.sort((a,b)=>a.at-b.at)){
    const label=active.decision?'decision':active.resume?'resume':active.review?'review':undefined
    if(label){
      summary.activeMs+=at-previous
      summary.byKind[label]+=at-previous
    }
    active[kind]+=delta
    previous=at
  }
  summary.tasks=tasks.size
  return summary
}

export async function dailyAttention(c:Client,s:Context){
  const now=Date.now()
  const {rows}=await c.query<Sample>(`SELECT t.task,t.kind,
      floor(extract(epoch FROM t.ended_at)*1000)::float8 AS end,t.duration_ms AS duration
    FROM agency_attention t JOIN agency_live a ON a.id=t.task
    WHERE a.owner_rev=$1 AND a.device IS NOT DISTINCT FROM $2::uuid
      AND t.ended_at>=$3 AND a.doc#>>'{view,measure}'='true'`,[s.rev,s.device,iso(Math.floor(now/day)*day)])
  return attentionSummary(rows,now)
}
