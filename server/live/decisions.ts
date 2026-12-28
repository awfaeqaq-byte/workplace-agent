import {createHash} from 'node:crypto'
import {measure,runRules} from '../../shared/monitor.mjs'
import {comparablePrice} from './discovery-quotes.ts'
import type {LiveJob,LiveRun,AlertCycle} from '../../shared/live.ts'

type Calc=ReturnType<typeof runRules>
const display=(value:number)=>Number(value.toFixed(4))
const fingerprint=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0,24)

// A dismissal concerns one continuous incident. Only an actual comparable
// observation on the safe side can end it. A missing row, an unrelated group
// or changing the column's unit must not silently reset the dismissal.
function trackCycles(job:LiveJob,report:LiveRun,run:Calc){
  const doc=report.evidence[0],program=report.tool?.program
  if(!doc||!program)return
  const state=new Map((job.book?.alertCycles??[]).map(s=>[s.id,s]))
  const active:string[]=[],changes:AlertCycle[]=[]
  const previous=job.runs[0]
  const legacy=!job.book?.alertCycles&&previous?.tool?.program&&previous.tool.version===report.tool?.version&&
    previous.evidence[0]?runRules(previous.evidence[0].excerpt,previous.tool.program):undefined
  const seed=new Set(legacy?.metrics.filter(m=>m.hit).map(m=>m.label))
  const mark=(identity:unknown[],hit:boolean,wasActive=false)=>{
    const id=fingerprint([job.goal,doc.url||doc.title,...identity])
    const last=state.get(id)??(wasActive&&!hit?{id,sequence:0,active:true}:undefined)
    if(!hit&&!last?.active)return
    const sequence=(last?.sequence??0)+(hit?0:1)
    if(last?.active!==hit)changes.push({id,sequence,active:hit})
    if(hit)active.push(id+'-'+sequence)
  }
  for(const m of run.metrics){
    if(!m.status)continue
    const rule=program.fields.find(f=>f.name===m.field&&f.unit===m.unit)
    if(rule&&!rule.warning&&rule.limit!=null)
      mark(['limit',m.groupBy,m.label,m.field,m.unit,rule.formula,rule.op,rule.limit],m.hit,seed.has(m.label))
  }
  for(const s of report.discovery?.signals??[]){
    if(s.state==='missing')continue
    mark(['trend',s.groupBy,s.group,s.field,s.unit,s.original,s.direction],s.state!=='recovered',!job.book?.alertCycles)
  }
  if(changes.length)report.cycleChanges=changes
  if(changes.some(s=>!s.active))report.trace.push('同一对象和口径已有恢复读数。此前忽略的异常再次出现时会重新提醒。')
  if(report.signal&&active.length){
    // Preserve existing pre-upgrade dismissals until an actual recovery.
    const oldKey=job.book?.cases.some(c=>c.origin===report.signal)&&active.every(s=>s.endsWith('-0'))
    if(!oldKey)report.signal=fingerprint([report.signal,active.sort()])
    if(changes.some(s=>s.sequence>0&&s.active))report.trace.push('检测到恢复后再次触发的指标，按新一轮异常核查。')
  }
}

// Compare actual measurements only when the same group and field, including
// the unit, occur on both sides. Never treat an unlabelled amount as a price.
export function linkEvidence(report:LiveRun,run:Calc){
  if(report.evidence.length<2||report.evidence[0].url)return
  let paired=0
  const used=new Set<string>()
  for(const [i,source] of report.evidence.entries()){
    if(report.research?.sources.some(s=>s.source===i+1))continue
    if(!i||source.title.includes('必应检索')||source.excerpt.includes('…\n'))continue
    const outside=measure(source.excerpt)
    for(const m of run.metrics){
      if(!m.unit||!m.label.endsWith(' · '+m.field)||used.has(m.label))continue
      const ext=outside.metrics.find(v=>v.groupBy===m.groupBy&&v.label===m.label&&v.field===m.field&&v.unit===m.unit)
      if(!ext||!comparablePrice(report,i+1,m,ext.value))continue
      used.add(m.label)
      const diff=display(ext.value-m.value)
      const delta=diff===0?'与内部值相同':'比内部值'+(diff<0?'低 ':'高 ')+Math.abs(diff)+(m.unit==='%'?' 个百分点':m.unit)
      report.findings.unshift(m.label+'，内部 '+m.value+m.unit+' [1]，公开资料 '+ext.value+ext.unit+' ['+(i+1)+']，'+delta+'。')
      const group=m.label.slice(0,-m.field.length)
      const other=run.metrics.find(v=>v.hit&&v.label.startsWith(group)&&v.label!==m.label)
      if(other&&diff<0&&/价格|单价|售价|报价|采购价|成本|price/i.test(m.field)){
        report.next.unshift(other.label+' 已触发关注条件，且同组公开价格较低。请核对型号、报价有效期、税费和残值，再对维修与换新做总成本比较。')
      }
      if(++paired===3)break
    }
    if(paired===3)break
  }
  if(paired)report.trace.push('按分组、同名指标和单位匹配了 '+paired+' 项内外数据，未据此推断成因。')
  if(paired||!report.research?.pricing)report.next.push(paired?'核对内外记录的日期和适用范围，再采用差额。':'尚未比对出同组、同字段且同单位的记录，暂不把外部消息归因到内部变化。')
}

type Reading=Calc['metrics'][number]
type Observed={entry:Reading;fresh?:Reading;gap:number;signal?:string}
// A snapshot may omit one line while others keep reporting. Use at most the
// ten retained reports, stop at a changed tool or URL, and remember the first
// actual observation per field. Never insert those values into the new sample.
export function priorTableReadings(job:LiveJob,report:LiveRun,run:Calc){
  const url=report.evidence[0]?.url
  if(!(url||report.feedVersion)||report.tool?.kind!=='table')return
  const key=(m:Reading)=>JSON.stringify([m.groupBy,m.field,m.label,m.unit])
  const current=new Map(run.metrics.map(m=>[key(m),m]))
  const last=new Map<string,Observed>(),digests=new Set<string>()
  for(const [gap,prior] of job.runs.slice(0,10).entries()){
    const doc=prior.evidence[0]
    if(!prior.tool?.program||prior.tool.version!==report.tool.version||doc?.url!==url)break
    if(digests.has(doc.digest))continue
    digests.add(doc.digest)
    for(const entry of runRules(doc.excerpt,prior.tool.program).metrics){
      const id=key(entry)
      if(!last.has(id))last.set(id,{entry,fresh:current.get(id),gap,signal:prior.signal})
    }
  }
  return [...last.values()]
}

// Following a missed commitment is independent of watching a source digest.
// Only a fresh, comparable reading can clear an earlier warning.
export function decideFollowUp(job:LiveJob,report:LiveRun,run:Calc,same:boolean,web?:Observed[]){
  trackCycles(job,report,run)
  const previous=job.runs[0]
  const stable=!!(previous?.tool?.program&&previous.tool.version===report.tool?.version)
  const due=job.reviewAt&&job.reviewedAt!==job.reviewAt&&Date.parse(job.reviewAt)<=Date.parse(report.at)
  let attention=''
  if(stable&&!same){
    const old=web??runRules(previous.evidence[0].excerpt,previous.tool!.program!).metrics.map(entry=>({
      entry,fresh:run.metrics.find(m=>m.label===entry.label&&m.unit===entry.unit),signal:previous.signal,gap:0
    }))
    const recovered:string[]=[],unknown:string[]=[]
    for(const {entry,fresh,signal,gap} of old){
      if(!entry.hit)continue
      if(!fresh){if(!gap)unknown.push(entry.label)}
      else if(!fresh.hit){recovered.push(entry.label);report.replaces??=signal}
    }
    if(recovered.length){
      const msg=recovered.slice(0,3).join('、')+' 已回到设定范围，撤回对应的优先排查建议。'
      report.changes.unshift(msg)
      report.summary=msg+report.summary
      attention=msg
    }
    if(unknown.length){
      attention=unknown.slice(0,3).join('、')+' 缺少最新数据，仍需复核上次异常。'
      report.warnings.unshift(attention)
    }
  }
  if(!same&&run.hits.length)attention=run.hits[0]
  if(!same&&!attention&&previous&&!report.metrics.length&&report.changes.length){
    const update=report.changes.find(text=>!text.startsWith('部分上轮'))
    if(update)attention=update
  }
  if(same&&previous?.attention)report.attention=previous.attention
  if(due){
    report.reviewAt=job.reviewAt
    attention='已到约定复查时间。'+(same?'资料没有变化，仍需确认进度。':'请核对最新依据和完成凭证。')
    report.summary=attention+report.summary.replace('已按时复查，可见资料与上轮一致。','')
    report.next.unshift('向责任人核实完成凭证。仍未确认时，编辑资料并设定下一次提醒。')
    report.trace.push('按绝对时间触发提醒，同一个时点只提醒一次。')
  }
  if(attention)report.attention={at:report.at,text:attention.slice(0,200)}
}
