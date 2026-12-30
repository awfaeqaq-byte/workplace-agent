import {randomUUID} from 'node:crypto'
import type {LiveCommand,LiveJob,LiveRun,Notebook} from '../../shared/live.ts'
import {fail} from '../store.ts'
import {requirePolicyProof,retireProofs} from './policy-proof.ts'
import {changeMeetingDeadline,rememberMeeting} from '../meetings/followup.ts'
import {completeReview,deferReview,earlyReview,hasReviewEvidence,nextRecovery,pendingFollow,pendingReview} from './review-recovery.ts'
import {nextPeriodAt} from '../../shared/live-calendar.ts'

const day=86400000
const iso=(ms:number)=>new Date(ms).toISOString()
const median=(a:number[])=>{
  const numbers=a.slice().sort((a,b)=>a-b)
  return (numbers[Math.floor(a.length/2)]+numbers[Math.floor((a.length-1)/2)])/2
}
function notebook(job:LiveJob):Notebook{
  return job.book??={checks:0,silent:0,entries:[],cases:[],pinned:''}
}
function record(b:Notebook,at:string,text:string){
  b.entries=[{at,text:text.slice(0,360)},...b.entries.slice(0,59)]
}

// A system exporting just the current value can still build a baseline. Never
// count approval replays, repeated polls, mixed units or pasted history twice.
export function recall(job:LiveJob,run:LiveRun){
  const b=job.book
  if(!b)return
  if(b.pinned)run.trace.push('已读取本人固定的核查口径，按可识别的字段和阈值复算。')
  const active=b.cases.filter(c=>c.state==='tracking')
  if(active.length)run.trace.push('检查 '+active.length+' 个仍待凭证的事项。数据恢复不会替代凭证。')
  if(!run.single||!b.samples?.length||b.samples.length<4||run.evidence[0]?.url)return
  const recent=b.samples.filter(s=>s.id!==run.evidence[0].digest)
  for(const m of run.metrics){
    if(!/率|产量|库存|良品|停机|成本|单价|毛利|销量|耗时|能耗|缺陷|产能|用量|故障|收入|延迟|损失|报价|效率|费用|时长|订单|price|cost|rate/i.test(m.label))continue
    const nums=recent.flatMap(s=>s.values.filter(v=>v.label===m.label&&v.unit===m.unit).map(v=>v.value))
    if(nums.length<4)continue
    const mid=median(nums),mad=median(nums.map(v=>Math.abs(v-mid)))
    if(mid===0||Math.abs(m.value-mid)<=Math.max(mad*4,Math.abs(mid)*0.15))continue
    run.drift=m.label+' 当前为 '+m.value+m.unit+'，偏离本职责最近 '+nums.length+' 份不同快照的中位数 '+Number(mid.toFixed(4))+m.unit+'。'
    run.findings.unshift(run.drift+' [1]')
    run.next.unshift('检查取数周期、单位和分组是否变化。历史比较只提示偏离，不代表异常成因。')
    run.trace.push('按同组同单位快照的中位数比较，差值须同时超过历史绝对偏差中位数的 4 倍及基准的 15%。')
    break
  }
}
export function setMemory(job:LiveJob,note:string){
  const b=notebook(job)
  if(b.pinned===note)return
  b.pinned=note
  delete job.approved
  record(b,new Date().toISOString(),note?'本人更新了固定核查口径，重新检查工具。':'本人清除了固定核查口径。')
}

export function decideCase(job:LiveJob,cmd:Extract<LiveCommand,{op:'case'}>,now=Date.now()){
  const b=notebook(job)
  const item=b.cases.find(a=>a.key===cmd.key)
  if(!item)fail(404)
  const {action}=cmd
  if(action==='accept'&&item.state==='suggested'&&Date.parse(item.expiresAt)<=now)
    fail(409,'建议已过期，请重新调查。')
  if((action==='accept'||action==='dismiss')&&item.state!=='suggested'||
    (action==='close'||action==='reschedule')&&item.state!=='tracking'||
    action==='reopen'&&!['closed','dismissed'].includes(item.state))fail(409,'该事项已变化，请刷新。')
  if(action==='close'){
    if(item.policyVersion&&!job.policy)fail(409,'原政策职责已变化，不能用其他任务凭证办结。')
    const policyVersion=requirePolicyProof(job,now)
    const receipt=cmd.receipt?.trim()
    if(!receipt||receipt.length<4)fail(422,'请填写已核对的凭证编号或完成记录。')
    item.receipt=receipt
    if(policyVersion)item.policyVersion=policyVersion
    item.state='closed'
    delete item.followAt
    delete item.reminded
  }else if(action==='dismiss')item.state='dismissed'
  else{
    const due=cmd.followAt?Date.parse(cmd.followAt):now+day
    if(!Number.isFinite(due)||due<=now)fail(422,'请设置未来的复查时间。')
    item.followAt=iso(due)
    item.state='tracking'
    item.reminded=false
    delete item.receipt
  }
  item.changedAt=iso(now)
  delete item.followRecovery
  changeMeetingDeadline(job,item,action)
  if(job.reviewRecovery&&job.reviewRecovery.reviewAt!==job.reviewAt)delete job.reviewRecovery
  if(job.runs[0]?.signal===item.origin&&!job.runs[0]?.reviewAt)delete job.runs[0].attention
  refreshPending(job)
  const verb={close:'本人核对凭证并办结',accept:'接受跟进',dismiss:'暂不跟进',reschedule:'调整复查时间',reopen:'重新跟进'}[action]
  record(b,item.changedAt,verb+' · '+item.title+(item.receipt?' · '+item.receipt:''))
}

export function watchDeadline(job:LiveJob,defaultTime:number,startedAt=0){
  let earliest=job.fileCheckAt?Math.min(defaultTime,Date.parse(job.fileCheckAt)):defaultTime
  const retry=earlyReview(job)
  if(retry!==undefined)earliest=Math.min(earliest,retry)
  const policy=job.runs[0]?.policy
  const bid=job.runs[0]?.bid
  if(job.bid&&bid?.state==='result'&&bid.deadline&&!bid.due){
    const when=Date.parse(bid.deadline)
    if(when>startedAt)earliest=Math.min(earliest,when)
  }
  if(job.policy&&policy?.stage==='upcoming'&&policy.effective){
    const when=Date.parse(policy.effective+'T00:00:00+08:00')
    if(when>startedAt)earliest=Math.min(earliest,when)
  }
  if(job.policy&&policy?.stage==='dated'&&policy.validThrough){
    const expiry=Date.parse(policy.validThrough+'T00:00:00+08:00')+day
    if(expiry>startedAt)earliest=Math.min(earliest,expiry)
  }
  if(job.reviewAt&&job.reviewedAt!==job.reviewAt){
    const review=Date.parse(job.reviewAt)
    if(review>startedAt)earliest=Math.min(earliest,review)
  }
  for(const c of job.book?.cases??[]){
    if(c.state==='tracking'&&c.followAt&&!c.reminded)earliest=Math.min(earliest,Date.parse(c.followAt))
  }
  return earliest
}

// The browser acknowledges a timestamp, not a run index. Keep due work
// visible across quiet checks and history rotation, without making it unread
// again unless another reminder or new evidence actually arrives.
function dueText(job:LiveJob){
  const open=job.book?.cases.filter(c=>c.state==='tracking'&&c.followAt&&c.reminded)??[]
  const review=job.reviewAt&&job.reviewedAt===job.reviewAt?'已到约定复查时间，仍需确认进度。':''
  return review+(open.length?open.length+' 件跟进到期，尚未登记完成凭证。'+open[0].title:'')+
    (pendingReview(job)||open.some(pendingFollow)?' 本轮读取失败，请人工核对。':'')
}
export function refreshPending(job:LiveJob){
  const previous=job.pendingDue
  if(!previous)return
  const text=dueText(job)
  if(text===previous.text)return
  const last=job.runs[0]
  if(last?.attention?.at===previous.at&&last.attention.text===previous.text)delete last.attention
  if(text)job.pendingDue={at:previous.at,text}
  else delete job.pendingDue
}
// Each accepted case has its own alarm, even on a duty with no reviewAt.
// Acknowledging it does not certify that the read succeeded. A later fresh
// read can satisfy several pending alarms without issuing a second notice.
function markDue(job:LiveJob,at:string,review:boolean,finishedAt:number,cycle?:number,run?:LiveRun){
  const started=Date.parse(at)
  let due=0,recovered=0
  for(const item of job.book?.cases??[]){
    if(item.state!=='tracking'||!item.followAt||!(Date.parse(item.followAt)<=started))continue
    const retry=pendingFollow(item)
    if(item.reminded&&!retry)continue
    if(!item.reminded){item.reminded=true;due++}
    if(run&&hasReviewEvidence(job,run,item.followAt)){
      if(retry){delete item.followRecovery;recovered++}
    }else{
      cycle??=nextPeriodAt(job,finishedAt)
      item.followRecovery=nextRecovery(job,item.followAt,retry,finishedAt,cycle)
    }
  }
  if(review&&job.reviewAt)job.reviewedAt=job.reviewAt
  if(due||review)job.pendingDue={at,text:dueText(job)}
  else if(recovered)refreshPending(job)
  if(recovered)run?.trace.push('已补查 '+recovered+' 件到期跟进的资料，保留首次提醒时间，仍需本人核对凭证。')
  return due
}
export function rememberFailure(job:LiveJob,startedAt:number,now=startedAt,cycle=nextPeriodAt(job,now)){
  const review=!!job.reviewAt&&job.reviewedAt!==job.reviewAt&&Date.parse(job.reviewAt)<=startedAt
  const count=markDue(job,iso(startedAt),review,now,cycle)
  if(review||pendingReview(job))deferReview(job,now,cycle)
  if(review||count){
    const alert=job.pendingDue!
    alert.text=dueText(job)
    record(notebook(job),alert.at,alert.text)
  }
}

export function rememberRun(job:LiveJob,run:LiveRun,finishedAt=Date.parse(run.at),cycle?:number){
  const b=notebook(job),now=Date.parse(run.at)
  retireProofs(job,run.at,'政策版本、制度或证据已变化。',run)
  b.checks++
  // Rerunning locally or rotating old reports must not clear a prior
  // withdrawal. Store bounded fingerprints, not the original documents.
  if(run.discovery?.crm?.withheld.length)b.withheldProjects=run.discovery.crm.withheld.slice(-150)
  if(run.research?.rejected?.length)b.rejectedPrices=run.research.rejected.slice(-40)
  if(run.cycleChanges?.length){
    const touched=new Set(run.cycleChanges.map(s=>s.id))
    b.alertCycles=[...run.cycleChanges,...(b.alertCycles??[]).filter(s=>!touched.has(s.id))].slice(0,384)
  }
  if(run.single&&run.metrics.length&&run.evidence[0]&&!run.evidence[0].url){
    const id=run.evidence[0].digest
    if(!b.samples?.some(s=>s.id===id)){
      const values=run.metrics.map(({label,value,unit})=>({label,value,unit}))
      b.samples=[{id,at:run.at,values},...(b.samples??[]).slice(0,23)]
    }
  }
  const key=run.signal
  const review=!!run.reviewAt&&run.reviewAt===job.reviewAt&&job.reviewedAt!==job.reviewAt
  const previousDue=job.pendingDue
  const due=markDue(job,run.at,review,finishedAt,cycle,run)
  for(const c of b.cases){
    if(c.state==='suggested'&&(Date.parse(c.expiresAt)<=now||c.origin!==key&&(c.origin===run.replaces||!run.warnings.length))){
      c.state='expired';c.changedAt=run.at
    }
  }
  if(key&&!rememberMeeting(job,run)){
    const existing=b.cases.find(c=>c.origin===key&&(
      c.state==='tracking'||c.state==='suggested'||c.state==='dismissed'&&now-Date.parse(c.changedAt)<30*day||
      c.state==='closed'&&key===b.lastSignal||c.state==='expired'&&key===b.lastSignal))
    if(existing){
      if(!run.reviewAt){
        const prior=job.runs[0]
        if(existing.state==='suggested'&&prior?.signal===key&&prior.attention)run.attention=prior.attention
        else delete run.attention
        run.trace.push('相同事项已记录，不重复提醒。')
      }
    }else{
      const title=(run.reassessment||(run.discovery?.priority&&run.discovery.priority!=='quiet'?run.discovery.summary:
        run.drift||run.attention?.text||run.summary)).slice(0,210)
      const basis=[...new Set([...(run.discovery?.evidence??[]),...run.findings])].slice(0,4).map(s=>s.slice(0,240))
      b.cases.unshift({key:randomUUID(),origin:key,goal:job.goal,title,basis,proposedAt:run.at,
        ...(run.policy?{policyVersion:run.policy.version}:{}),
        changedAt:run.at,expiresAt:iso(now+3*day),state:'suggested'})
      if(!run.reviewAt)run.attention={at:run.at,text:title}
      let count=0
      b.cases=b.cases.filter(c=>c.state==='tracking'||++count<=25)
    }
  }
  if(key||run.replaces||!run.warnings.length)b.lastSignal=key
  // Preserve alerts for new, independent findings. Mark the recovered
  // receipt only after the normal signal/case logic has made its decision.
  if(review&&!hasReviewEvidence(job,run)){
    delete run.reviewAt
    run.trace.push('约定来源尚未取得完整依据，本次只记录提醒。')
    deferReview(job,finishedAt,cycle??nextPeriodAt(job,finishedAt))
    refreshPending(job)
  }else if(completeReview(job,run))refreshPending(job)
  else if(pendingReview(job))deferReview(job,finishedAt,cycle??nextPeriodAt(job,finishedAt))
  // Unchanged reports can inherit the prior alert. Keep only the job's
  // current version so closing a recovered item cannot revive an old error.
  if(previousDue&&run.attention?.at===previousDue.at&&run.attention.text===previousDue.text)delete run.attention
  const independent=!review&&run.attention?.at===run.at?run.attention:undefined
  if(job.pendingDue&&independent){
    job.pendingDue={at:run.at,text:independent.text+' '+dueText(job)}
  }
  if(due){
    run.summary=dueText(job)+' '+run.summary
    run.trace.push('复查已接受的事项，保留待办直至本人确认完成凭证。')
  }
  // Retain an independent finding when its coalesced reminder is closed.
  if((due||review)&&!independent)run.attention=job.pendingDue
  run.receipt=run.attention?.at===run.at?'notice':b.checks===1?'initial':'quiet'
  if(run.receipt!=='quiet')record(b,run.at,(due||review?job.pendingDue:run.attention)?.text||run.summary)
  else b.silent++
}
