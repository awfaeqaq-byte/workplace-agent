import {z} from 'zod'
import type {LiveJob,LiveRun} from '../../shared/live.ts'
import {available,policyBlockers,type ProofCommand,type PolicyProof,type Confirmation} from '../../shared/policy-proof.ts'
import {fail} from '../store.ts'
import {sensitive} from '../chat/content.ts'
import {network,readPage,safeURL,type Network} from './sources.ts'
import {looksInjected,hash} from './research-review.ts'

const safe=(n:number,min=0)=>z.string().trim().min(min).max(n).refine(s=>!sensitive(s)&&!looksInjected(s)&&!s.includes('\0'))
const stamp={version:safe(24,24),clause:safe(24,24)}
const reason=safe(250,4).refine(available)
const name=safe(48,2)
export const proofSchema=z.discriminatedUnion('action',[
  z.strictObject({...stamp,action:z.literal('plan'),environment:z.enum(['test','production']),release:safe(60,2),
    publishedAt:z.union([z.literal(''),z.iso.datetime()]),publication:safe(160),authority:z.boolean(),issuer:safe(80),reference:safe(180),
    pages:z.array(z.strictObject({name,required:z.array(safe(50,2)).min(1).max(6)})).min(1).max(8)}),
  z.strictObject({...stamp,action:z.literal('snapshot'),page:name,release:safe(60,2),content:safe(2200),url:safe(1200),consent:z.boolean()}),
  z.strictObject({...stamp,action:z.literal('confirm'),page:name,digest:safe(64,64),reason}),
  z.strictObject({...stamp,action:z.enum(['complete','reopen']),reason})
])
const normalized=(s:string)=>s.normalize('NFKC').replace(/\s+/gu,'').toLowerCase()
const review=(job:LiveJob,entry:ProofCommand,actor:string)=>{
  if(['guest','status'].includes(actor))fail(403,'当前岗位无权核查业务页面。')
  const report=job.runs[0]?.policy
  const clause=report?.clauses.find(c=>c.id===entry.clause)
  if(!job.policy||job.status!=='active'||!report||entry.version!==report.version||!clause)fail(409,'条款、职责或核查版本已变化。')
  const current=job.policyProofs?.find(t=>t.version===entry.version&&t.clause===entry.clause&&!t.retired)
  if(current&&current.actor!==actor)fail(404)
  return {report,clause,current}
}
type Shot=Extract<ProofCommand,{action:'snapshot'}>
function pageFor(job:LiveJob,entry:Shot,actor:string){
  const {current}=review(job,entry,actor)
  const page=current?.pages.find(t=>t.name===entry.page)
  if(!current||!page||current.release!==entry.release)fail(409,'页面或上线批次变化，请重新选择。')
  if(!!entry.content===!!entry.url||!!entry.url!==entry.consent)fail(422,'请粘贴一份脱敏摘录，或确认单次读取公开页面。')
  return {plan:current,page}
}
export type Captured={url:string;content:string;unavailable?:boolean}
// Fetch before acquiring the write lock. The caller rechecks identity, job rev,
// clause, release, and page at commit. Receipt data never comes from the client.
export async function readProofPage(job:LiveJob,entry:Shot,actor:string,net:Network=network):Promise<Captured>{
  pageFor(job,entry,actor)
  let url:URL
  try{
    url=safeURL(entry.url)
    if(url.protocol!=='https:'||url.search||url.hash||/\?|#|@/.test(entry.url))throw Error()
  }catch{return fail(422,'请使用不含查询参数、凭据和片段的公开 HTTPS 地址。')}
  try{
    const {url:final,page}=await readPage({url,kind:'指定来源',check:next=>{
      if(next.origin!==url.origin||next.search||next.hash)throw Error()
    }},AbortSignal.timeout(10000),net,()=>true)
    const content=page.body.trim()
    if(!content||content.length>2200||sensitive(content)||looksInjected(content)||/人机验证|captcha|请登录|访问受限|页面不存在/i.test(page.title+content.slice(0,80)))
      throw Error()
    return {url:final.href,content}
  }catch{return {url:url.href,content:'',unavailable:true}}
}
function record(plan:PolicyProof,at:string,detail:string){
  plan.log=[at+' · '+detail,...plan.log].slice(0,32)
}
function reopen(job:LiveJob,plan:PolicyProof,at:string,reason:string){
  if(plan.completed){
    record(plan,at,'原验收暂停 · '+reason)
    delete plan.completed
    for(const item of job.book?.cases??[]){
      if(item.state!=='closed'||item.policyVersion!==plan.version)continue
      item.state='tracking';item.changedAt=at
      item.followAt=new Date(Date.parse(at)+86400000).toISOString()
      delete item.receipt
      delete item.reminded
    }
  }
}
export function retireProofs(job:LiveJob,at:string,why:string,current?:LiveRun){
  for(const plan of job.policyProofs??[]){
    if(plan.retired||current?.policy?.version===plan.version&&!current.warnings.length)continue
    reopen(job,plan,at,why)
    plan.retired=why
    record(plan,at,why)
  }
}
export function reviseReview(job:LiveJob,clause:string,at:string){
  const current=job.policyProofs?.find(t=>!t.retired&&t.clause===clause)
  if(!current)return
  reopen(job,current,at,'条款人工核对意见已变化。')
  for(const p of current.pages)if(p.snapshot)delete p.snapshot.confirmation
  record(current,at,'条款复核已变化，请重新确认页面。')
}
// Deliberately bound the subject. «旧版已撤销» alone does not mean the
// release currently being checked was withdrawn.
const withdrawnRelease=/(?:当前|现行|本次|本|该|此次|^|[。;，,、])(?:正式|已发布|上线|生产)?(?:发布|上线|版本?|页面?|功能|界面)(?:[a-zA-Z0-9_.-]{1,50})?(?:已经|已被|现已|已|被|现|确认)?(?:作废|撤销|下线|回滚|撤下|废止|撤回|失效|停用|不生效)/
function inspect(text:string,required:string[],rule:string,plan:PolicyProof){
  const body=normalized(text)
  const problems:string[]=[]
  if([body,normalized(plan.release),normalized(plan.publication)].some(s=>withdrawnRelease.test(s)))problems.push('发现当前版本撤销、回滚或页面下线的说明，请核实正式发布状态。')
  for(const raw of required){
    const term=normalized(raw)
    let i=body.indexOf(term)
    if(!term||i<0){problems.push('未见「'+raw+'」。');continue}
    // A heading may contain the expected words while a later sentence
    // explicitly says that users still cannot see them. Check every occurrence.
    while(i>=0){
      const before=body.slice(Math.max(0,i-14),i)
      const after=body.slice(i+term.length,i+term.length+12)
      if(/(?:未|不|无|没有|缺少|隐藏|移除|删除|尚未|禁止)(?:向用户|能|可|支持|列明|提供|显示|展示|含有|含|看到|包含|见|设置|有)*$/.test(before)||
        /^(?:[：: ]*)?(?:未|暂未|尚未|不|没有|缺少|已删除|缺失|已隐藏|为空|不可用|待确认)/.test(after)){
        problems.push('「'+raw+'」附近包含否定或缺失说明。')
        break
      }
      i=body.indexOf(term,i+1)
    }
  }
  if(/(?:提交|支付|确认|付款|下单|签署).{0,5}前/.test(rule)&&
     /(?:付款|支付|确认订单|下单|提交订单|签署)(?:完成|成功)?后.{0,8}(?:才|可见|显示|展示|列明|提供)/.test(body))
    problems.push('快照提示在办理后展示，需核对时点。')
  return problems
}

// A snapshot may have been captured by an earlier build. Never authorize
// completion solely on its cached verdict after the inspection rules change.
function needsRecheck(plan:PolicyProof,rule:string){
  return plan.pages.some(p=>p.snapshot&&inspect(p.snapshot.content,p.required,rule,plan).length)
}

export function applyProof(job:LiveJob,entry:ProofCommand,actor:string,capture?:Captured,now=Date.now()){
  const {report,clause,current}=review(job,entry,actor)
  const at=new Date(now).toISOString()
  const confirmation=(reason:string):Confirmation=>({reason,actor,at})
  if(entry.action==='plan'){
    const keys=entry.pages.map(p=>normalized(p.name))
    if(keys.length!==new Set(keys).size||entry.pages.some(p=>p.required.map(normalized).some(v=>v.length<2)))
      fail(422,'页面名称不能重复，验收短语至少两个有效字符。')
    if(current?.pages.some(p=>!keys.includes(normalized(p.name))))fail(409,'同版条款不能删除已登记的必检页。')
    if(entry.authority&&(entry.issuer.length<2||!available(entry.reference)))fail(422,'请填写发布机关及核实正式原件的凭证。')
    const prior=(job.policyProofs??[]).filter(t=>t!==current)
    if(prior.filter(t=>!t.retired).length>=8)fail(422,'一项职责最多同时复验 8 条，请分拆核查。')
    if(current)reopen(job,current,at,'变更清单或发布凭证。')
    const {action:_,...config}=entry
    const plan:PolicyProof={...structuredClone(config),topic:clause.topic,createdAt:at,actor,log:current?.log??[]}
    record(plan,at,entry.release+' · '+(entry.environment==='production'?'正式':'测试')+' · 已登记 '+keys.length+' 个必检页面，需逐页取证。')
    job.policyProofs=[plan,...prior.filter(t=>!t.retired),...prior.filter(t=>t.retired).slice(0,3)]
    return
  }
  if(!current)fail(409,'请先为当前版本登记验收清单。')
  if(entry.action==='snapshot'){
    const {page}=pageFor(job,entry,actor)
    if(entry.url&&!capture||capture&&!entry.url)fail(409,'读取结果尚未确认。')
    const {url,content,unavailable}=capture??{url:'',content:entry.content}
    const blocked=unavailable?['公开页无法完整读取，请检查地址或改用脱敏摘录。']:inspect(content,page.required,clause.source.text,current)
    if(content&&current.pages.some(p=>p!==page&&p.snapshot&&(
      normalized(p.snapshot.content)===normalized(content)||url&&p.snapshot.url===url)))
      blocked.push('与另一必检页面的内容或网址重复，请提供能区分页面的独立证据。')
    reopen(job,current,at,'页面已重新取证。')
    const digest=hash([current.version,current.clause,current.release,current.environment,current.createdAt,page.name,page.required,url,content,at])
    page.snapshot={digest,at,url,content,blocked}
    record(current,at,page.name+' · '+digest.slice(0,12)+' · '+(blocked.length?'需补证':'待确认'))
    return
  }
  if(entry.action==='confirm'){
    const page=current.pages.find(t=>t.name===entry.page)
    const snap=page?.snapshot
    if(!snap||snap.digest!==entry.digest||snap.blocked.length||current.completed||inspect(snap.content,page!.required,clause.source.text,current).length)fail(409,'快照已变化、缺少条件或验收已完成。')
    snap.confirmation=confirmation(entry.reason)
    record(current,at,entry.page+' · '+entry.reason)
    return
  }
  if(entry.action==='reopen'){
    reopen(job,current,at,entry.reason)
    for(const page of current.pages)if(page.snapshot)delete page.snapshot.confirmation
    record(current,at,'重新核查 · '+entry.reason)
    return
  }
  if(needsRecheck(current,clause.source.text))fail(409,'页面快照或发布凭证存在矛盾，请重新核实并取证。')
  const failed=policyBlockers(job,report,current,now)
  if(failed.length||current.completed||job.runs[0]?.warnings.length)fail(409,failed[0]||'已验收或当前版本有未核实警告。')
  current.completed=confirmation(entry.reason)
  record(current,at,'仅完成本版页面验收 · '+entry.reason)
}

export function requirePolicyProof(job:LiveJob,now:number){
  const p=job.runs[0]?.policy
  if(!job.policy)return
  const plans=job.policyProofs?.filter(t=>!t.retired)??[]
  if(!p||job.status!=='active'||p.stage!=='dated'||p.limitations.length||p.counter.length||job.runs[0].warnings.length||
    !plans.length||plans.some(t=>!t.completed||policyBlockers(job,p,t,now).length||
      needsRecheck(t,p.clauses.find(c=>c.id===t.clause)?.source.text??'')))
    fail(409,'请先核实正式版本、登记并完成所选条款的必检页面复验。')
  return p.version
}
