import type {LiveJob} from './live.ts'
import type {PolicyReport} from './policy.ts'
export type Requirement={name:string;required:string[]}
export type Checklist={
  environment:'test'|'production';release:string;publishedAt:string;publication:string
  authority:boolean;issuer:string;reference:string
}
type Stamp={version:string;clause:string}
export type ProofCommand=Stamp&(
  |({action:'plan';pages:Requirement[]}&Checklist)
  |{action:'snapshot';page:string;release:string;content:string;url:string;consent:boolean}
  |{action:'confirm';page:string;digest:string;reason:string}
  |{action:'complete'|'reopen';reason:string}
)
export type Confirmation={reason:string;actor:string;at:string}
export type Inspection=Requirement&{
  snapshot?:{digest:string;at:string;url:string;content:string;blocked:string[];confirmation?:Confirmation}
}
export type PolicyProof=Stamp&Checklist&{
  topic:string;actor:string;createdAt:string;pages:Inspection[];completed?:Confirmation;retired?:string;log:string[]
}
export const available=(s:string)=>s.trim().length>=4&&!/测试用|待核|待确认|未知|不明|无凭证|尚未|未发布|未确认|未核|暂无|待补|^[-—.。0]+$/.test(s)
const trial=/测试|演示环境|预发布|尚未上线|未上线|试运行|模拟环境|沙盒|(?:^|[\s._:/-])(?:uat|test|staging|sandbox|preview|demo|localhost|dev)(?:$|[\s._:/-])/i
export function policyBlockers(job:LiveJob,p:PolicyReport,plan:PolicyProof,now=Date.now()){
  const reasons:string[]=[]
  if(plan.retired||!job.policy||p.version!==plan.version||job.runs[0]?.policy?.version!==p.version||job.status!=='active')
    reasons.push('职责、版本或验收清单已变化，请在当前有效版本复验。')
  if(p.stage!=='dated'||p.validThrough&&now>=Date.parse(p.validThrough+'T00:00:00+08:00')+86400000||
    p.effective&&now<Date.parse(p.effective+'T00:00:00+08:00')||!p.effective||!p.scope||p.counter.length||p.limitations.length)
    reasons.push('先核实适用范围、生效时间和所有反证。')
  const clause=p.clauses.find(c=>c.id===plan.clause)
  if(!clause||clause.state==='conflict'||clause.state==='missing')reasons.push('本部门制度仍有缺项或文字冲突，请先更新并重新核查。')
  const review=job.policyReviews?.find(x=>x.version===plan.version&&x.clause===plan.clause)
  if(review?.action!=='checked'||!available(review.reason))reasons.push('请先在本条款登记已核对文字的依据。')
  if(!plan.authority||plan.issuer.trim().length<2||!available(plan.reference)||/待核|未核|不明|未知|模拟|待确认|未确认|暂缺|待查|尚未/.test(plan.issuer))
    reasons.push('尚未核实发布机关与正式原件。')
  const time=Date.parse(plan.publishedAt)
  if(plan.environment!=='production'||!available(plan.publication)||!Number.isFinite(time)||time>now||trial.test(plan.release+' '+plan.publication))
    reasons.push('缺少已正式上线的版本、时间和发布记录。')
  if(!plan.pages.length)reasons.push('未登记必检页面。')
  for(const page of plan.pages){
    const s=page.snapshot
    const why=!s?'尚未取证':s.blocked.length?s.blocked.join(' '):!Number.isFinite(time)||Date.parse(s.at)<time?'需要上线后重新取证':
      trial.test(s.url+' '+s.content)?'快照存在测试环境标志':!s.confirmation?'尚未人工确认':''
    if(why)reasons.push(page.name+' · '+why)
  }
  return reasons
}

export function proofLines(job:LiveJob,p:PolicyReport){
  return (job.policyProofs??[]).filter(t=>t.version===p.version).flatMap(t=>[
    '页面复验 · '+t.topic+' · '+t.actor+' · '+(t.environment==='production'?'正式':'测试')+'版 '+t.release,
    '发布机关 '+(t.authority?t.issuer+' '+t.reference:'未核实'),'上线 '+(t.publication||'未确认')+' '+t.publishedAt,
    ...t.pages.flatMap(page=>[page.name+' · 需同时出现 '+page.required.join('、'),
      ...(page.snapshot?[page.snapshot.digest+' · '+page.snapshot.at+' · '+(page.snapshot.url||'本人脱敏摘录'),
        page.snapshot.content,...page.snapshot.blocked,...(page.snapshot.confirmation?[page.snapshot.confirmation.reason]:[])]:['缺少快照'])]),
    ...t.log,...(t.completed?['本版页面验收记录 '+t.completed.reason]:[]),...policyBlockers(job,p,t)
  ])
}
