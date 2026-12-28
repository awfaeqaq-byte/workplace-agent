import {createHash} from 'node:crypto'
import type {LiveJob,LiveRun} from '../../shared/live.ts'
import {equipmentChange} from '../../shared/equipment-update.ts'
import {collectSources,originalDocuments} from './sources.ts'
import {discover} from './discovery.ts'
import {recall} from './notebook.ts'
import {runResearch} from './research.ts'
import type {Network} from './sources.ts'

const fingerprint=(item:unknown)=>createHash('sha256').update(JSON.stringify(item)).digest('hex').slice(0,24)
const event=/澄清|更正|终止|延期|撤销|取消|恢复|停航|停产|扩产|扩建|中标|招标|涨价|降价|新规|生效|废止|召回|短缺|下调|收紧|到期|限产|缺货|承诺|负责|提交|回执|发布|release|withdrawn|cancelled/i
const pending=/计划|预计|拟于|传言|传闻|可能|考虑|尚未|未确认|未经|待定|有望|建议|问号|[?？]/
const material=/撤销|澄清|更正|废止|终止|取消|否认|已失效|作废|纠正|辟谣/
function eventLine(report:LiveRun,job:LiveJob){
  const subjects=Array.from(new Intl.Segmenter('zh',{granularity:'word'}).segment(job.goal+' '+job.query))
    .map(t=>t.segment.toLowerCase()).filter(t=>t.length>=2&&/[\p{L}\p{N}]/u.test(t)&&
      !/^(持续|关注|定期|公告|查找|发现|最新|提醒|每天|是否|确认|跟进|提出|材料|变化|检查|跟踪|核对|建议|查询|自动|寻找|影响|新闻|相关|情况|需要|结果|监控|复查|记录|长期|审查|留意)$/.test(t))
  const matches=report.evidence.flatMap((doc,i)=>{
    if(report.research?.sources.some(s=>s.source===i+1))return []
    if(doc.title.includes('必应检索')||i===0&&report.metrics.length)return []
    return doc.excerpt.split(/[\r\n。！？]+/).map(s=>s.trim()).flatMap(line=>{
      if(line.length<6||line.length>230||!event.test(line)||pending.test(line))return []
      const topic=subjects.filter(w=>line.toLowerCase().includes(w))
      if(!topic.length)return []
      const quote=line.slice(0,170)
      const rank=topic.length+(material.test(line)?6:0)
      return [{i,rank,quote,url:doc.url}]
    })
  })
  return matches.sort((a,b)=>b.rank-a.rank)[0]
}

export async function planChecks(job:LiveJob,report:LiveRun,hits:string[],signal:AbortSignal,collect=collectSources,transport?:Network){
  const steps=['比对本轮资料']
  report.steps=steps
  recall(job,report)
  report.discovery=discover(job,report)
  const initial=report.discovery
  const alert=initial&&initial.priority!=='quiet'
  const topic=eventLine(report,job)
  const reason=hits.length?'达到已设阈值':alert?'出现待核偏离':report.drift?'历史快照偏离':topic?'发现相关原文':'未见明显变化'
  steps.push(reason)
  if(job.onSignal&&job.query){
    if(hits.length||alert||report.drift||topic){
      signal.throwIfAborted()
      // No notes, identifiers, memory, or model text become network arguments.
      const result=originalDocuments(await collect({goal:job.query,query:job.query,urls:[]},signal,transport))
      signal.throwIfAborted()
      report.researched=job.query
      const extra=result.evidence.filter(e=>!report.evidence.some(s=>s.url===e.url||s.digest===e.digest))
      report.evidence.push(...extra)
      report.trace.push(reason+'，使用本人预授权的公开搜索词「'+job.query+'」。',...result.trace)
      report.warnings.push(...result.warnings)
      steps.push('扩查 '+extra.length+' 份资料')
      if(extra.length)report.discovery=discover(job,report)
    }else{
      steps.push('未发起搜索')
      report.trace.push('未命中扩查条件。保留授权，本轮没有向搜索引擎发送请求。')
    }
  }
  if(job.research){
    const first=report.evidence.length
    await runResearch(job,report,signal,transport)
    signal.throwIfAborted()
    if(report.research){
      steps.push('自主查证 '+report.research.sources.length+' 份原文')
      if(first&&report.research.sources.length)report.discovery=discover(job,report)
    }
  }
  // The first pass decides whether to look further. Only the final set of
  // evidence can determine whether the new assessment is a duplicate.
  const final=report.discovery
  const old=job.runs[0]
  const before=old?.discovery?.economics
  const now=final?.economics
  const correction=eventLine(report,job)
  const changedText=correction&&material.test(correction.quote)?correction:undefined
  const comparable=old?.goal===job.goal&&old.sourceEpoch===job.sourceEpoch&&old.evidence[0]?.url===report.evidence[0]?.url
  const fleet=final?.equipmentReview
  const prior=comparable?old.discovery?.equipmentReview:undefined
  const multi=equipmentChange(prior,fleet)
  // Use the previous observation to distinguish a genuine second reversal
  // from a retry of the first. Row order, query text and raw prices stay out.
  if(multi){
    report.reassessment=multi
    report.equipmentCycle=fingerprint([old.at,old.equipmentCycle,multi])
  }else if(prior&&fleet&&old.equipmentCycle)report.equipmentCycle=old.equipmentCycle
  const sameItem=!prior&&comparable&&before&&now&&before.group===now.group&&before.currency===now.currency
  if(sameItem&&before.mode==='estimate'){
    if(now.mode!=='estimate')report.reassessment='换新试算暂时失去依据，请先补齐或复核报价及成本。'
    else if(Math.sign(before.annualDifference!)!==Math.sign(now.annualDifference!))
      report.reassessment='换新判断反转。'+now.conclusion
  }
  if(report.reassessment){
    report.replaces=old.signal
    report.changes.unshift(report.reassessment)
    steps.push('修订换新判断')
  }
  if(hits.length||alert||report.drift||report.reassessment||final&&final.priority!=='quiet'){
    const label=report.drift?.split(' 当前为')[0]
    const parts=[job.goal,hits.slice().sort(),final?.key,label,changedText?.quote]
    if(report.equipmentCycle)parts.push(report.equipmentCycle)
    if(report.research?.key)parts.push(report.research.key)
    report.signal=fingerprint(parts)
    if(changedText)report.findings.unshift('['+(changedText.i+1)+'] '+changedText.quote)
  }else if(report.research?.key){
    report.signal=fingerprint([job.goal,report.research.key])
    report.next.push('请核对公开原文的时间和适用对象，再决定是否交给相关岗位。')
  }else if(topic){
    report.signal=fingerprint([job.goal,topic.url,topic.quote])
    report.findings.unshift('['+(topic.i+1)+'] '+topic.quote)
    report.next.push(material.test(topic.quote)?'原文涉及更正或取消。先核对适用对象和文件版本，再决定是否保留原有行动。':
      '已找到与职责相关的表述。请核对发布主体、对象编号与生效时间，尚不能据此确认业务已完成。')
  }
  if(report.discovery?.priority==='urgent')steps.push('核对不同指标')
  if(report.discovery?.economics?.mode==='estimate')steps.push('比较换新成本')
  if(report.discovery?.economics?.missing.length)steps.push('标出缺项')
}

export function finalize(job:LiveJob,report:LiveRun,same:boolean){
  const d=report.discovery
  const prev=job.runs[0]
  // A quiet rerun must not expire a pending cost correction solely because
  // this round no longer crosses the break-even point.
  if(same&&!report.signal&&report.equipmentCycle&&report.equipmentCycle===prev?.equipmentCycle&&
    d?.key===prev.discovery?.key)report.signal=prev.signal
  if(!report.reviewAt&&report.signal&&!same){
    // Explicit thresholds and recovery conclusions remain visible as well.
    if(!report.attention||!report.metrics.length){
      const message=d&&d.priority!=='quiet'?d.summary:report.drift||report.findings[0]||report.summary
      report.attention={at:report.at,text:message.slice(0,200)}
    }
    if(d?.priority==='urgent'&&!report.summary.includes('达到关注条件')&&!report.summary.includes('撤回'))
      report.summary=d.summary
  }
  if(same&&report.signal===prev?.signal&&prev?.discovery?.priority==='urgent'&&!report.reviewAt)
    report.summary='复查资料无变化。'+prev.discovery.summary
  if(report.reassessment){
    if(!report.summary.includes(report.reassessment))report.summary=report.reassessment+' '+report.summary
    if(!report.reviewAt)report.attention={at:report.at,text:report.reassessment}
  }
  if(report.signal&&job.book?.cases.some(a=>a.origin===report.signal&&a.state==='tracking'))
    report.steps?.push('继续等凭证')
  else report.steps?.push(report.reviewAt?'到期核对':report.signal?'复核建议':'下轮再查')
}
