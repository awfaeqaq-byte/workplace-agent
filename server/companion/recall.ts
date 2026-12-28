import type {Pool} from 'pg'
import type {CompanionRecall,RecallItem} from '../../shared/companion-recall.ts'
import {scoped,type Context} from '../store.ts'
import {iso} from './derive.ts'
import {recallSources} from './store.ts'

type Sources=Awaited<ReturnType<typeof recallSources>>
type Entry=Sources['entries'][number]
const limit=12
const order={due:0,review:1,tracking:2,open:3,preference:4,interest:5}
const priority=(a:RecallItem,b:RecallItem)=>order[a.state]-order[b.state]||
  (a.nextAt&&b.nextAt?Date.parse(a.nextAt)-Date.parse(b.nextAt):Number(!!b.nextAt)-Number(!!a.nextAt))

function project({item,receipt}:Entry,sources:Sources,now:number):RecallItem[]{
  const {id,text,kind,expiresAt}=item
  if(!(Date.parse(expiresAt)>now))return []
  const base={id,text,kind,expiresAt}
  const running=(job:string,review:boolean,at?:string|null):RecallItem=>{
    const nextAt=at&&Number.isFinite(Date.parse(at))?iso(Date.parse(at)):undefined
    const state=nextAt&&Date.parse(nextAt)<=now?'due':review?'review':'tracking'
    return {...base,state,href:'#/live?job='+encodeURIComponent(job),...(nextAt?{nextAt}:{})}
  }
  if(kind==='decision'){
    // A merged suggestion can cite several cases, including cases now closed.
    // An unrelated new case on the same job is not a continuation of a citation.
    return item.citations.flatMap(c=>{
      const d=sources.byRef.get(c.ref)
      return d?.state==='tracking'?[running(d.id,d.needsReview,d.followAt)]:[]
    })
  }
  if(!receipt){
    const state=kind==='preference'||kind==='interest'?kind:'open'
    return [{...base,state,href:'#/companion?tab=saved'}]
  }
  const {job,status,reason,reviewAt,needsReview}=receipt
  if(!job||!['queued','active','running','failed'].includes(status)||reason==='updated'||reason==='permission')return []
  const cases=sources.byJob.get(job)??[]
  const open=cases.filter(d=>d.state==='tracking')
  if(cases.length&&!open.length)return []
  const next=[reviewAt,...open.map(d=>d.followAt)].filter((v):v is string=>!!v&&Number.isFinite(Date.parse(v)))
    .sort((a,b)=>Date.parse(a)-Date.parse(b))[0]
  return [running(job,status==='failed'||needsReview,next)]
}

export async function recall(pool:Pool,s:Context,at?:number):Promise<CompanionRecall>{
  return scoped(pool,s,'companion-'+s.actor,async c=>{
    const sources=await recallSources(c,s,at??Date.now())
    // A source lock may have outlived the original consent window.
    const now=at??Date.now()
    const candidates=sources.entries.flatMap(e=>project(e,sources,now)).sort(priority)
    // A saved request and an accepted case can point to the same duty.
    const unique=new Map<string,RecallItem>()
    for(const item of candidates){
      const key=item.href.startsWith('#/live?')?item.href:item.id
      if(!unique.has(key))unique.set(key,item)
    }
    return {enabled:sources.enabled,asOf:iso(now),items:[...unique.values()].slice(0,limit),truncated:unique.size>limit}
  })
}
