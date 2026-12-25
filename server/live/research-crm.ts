import {domainToUnicode} from 'node:url'
import {runRules} from '../../shared/monitor.mjs'
import type {LiveEvidence,LiveJob,LiveRun} from '../../shared/live.ts'
import {crmThemes,type CrmInsight,type CrmProject,type CrmPeriod} from '../../shared/research-crm.ts'
import {sensitive} from '../chat/content.ts'
import {readFeed} from './feed.ts'
import type {Network} from './sources.ts'
import {hash} from './research-review.ts'
import {runResearch} from './research.ts'
import {decideFollowUp} from './decisions.ts'
import {day,dayOf,iso,key,enquiries,publications,online,cancelled,tentative,type Enquiry,type News} from './research-crm-table.ts'

function index<T>(items:T[],field:(v:T)=>string){
  const result=new Map<string,T[]>()
  for(const item of items){
    const k=key(field(item)),bucket=result.get(k)??[]
    bucket.push(item)
    result.set(k,bucket)
  }
  return result
}
const unique=<T>(items:T[],extract:(v:T)=>string)=>index(items,extract).size
const confirmed=/^(?:已确认|确认|有效|已核实|已成交|confirmed|won)$/i
const cleanChannel=(s:string)=>s&&!/不详|未知|缺失|不明|待核|未标|^[-—/]+$/.test(s)
const organic=(v:Enquiry)=>cleanChannel(v.channel)&&!/展会|会展|博览会|展览|展销会|trade show/i.test(v.channel.replace(/非展会|无展会/g,''))
const rate=(n:number,t:number)=>Number((100*n/t).toFixed(1))+'%'

function concentrate(rows:Enquiry[],today:number,complete:boolean,crm:CrmInsight,counter:string[]){
  // A row is a source record, not necessarily a fresh opportunity. Inconsistent
  // identities or conflicting dates are held out instead of choosing by order.
  const byLead=index(rows,r=>r.lead)
  const clashes=new Set([...byLead].filter(([,a])=>unique(a,r=>r.project)>1).map(([k])=>k))
  const confirmedRows:Enquiry[]=[]
  let disputed=0,unknown=0
  for(const group of index(rows,r=>r.project).values()){
    const [first]=group
    const conflict=group.some(r=>clashes.has(key(r.lead)))||
      unique(group,r=>JSON.stringify([r.customer,r.party,r.region,r.date,r.topic,r.channel,r.status]))>1
    if(conflict||first.date>today){disputed+=group.length;continue}
    if(!confirmed.test(first.status)){
      if(!/已取消|待确认|待核|撤销|撤回|无效|未确认|作废|流失|未成交|已关闭|已拒绝|已失效/.test(first.status))unknown+=group.length
      continue
    }
    crm.duplicates+=group.length-1
    if(first.date>=today-179*day)confirmedRows.push(first)
  }
  crm.excluded=rows.length-confirmedRows.length-crm.duplicates
  if(disputed)counter.push(disputed+' 行含冲突的项目或询盘编号、不同字段口径、未来日期，未纳入。请核实后重导。')
  if(unknown)counter.push(unknown+' 行状态未识别，未纳入。请核对导出阶段。')
  const current=confirmedRows.filter(r=>r.date>=today-89*day).sort((a,b)=>b.date-a.date||key(a.project).localeCompare(key(b.project)))
  const previous=confirmedRows.filter(r=>r.date<today-89*day)
  const sample=current.slice(0,10)
  crm.sample=sample.map(r=>({row:r.row,date:iso(r.date),id:r.project,topic:r.topic}))
  const top=[...index(sample,r=>r.topic).values()].sort((a,b)=>b.length-a.length)[0]??[]
  crm.hits=top.length
  const tied=current.length>10&&current[9].date===current[10].date
  if(tied)counter.push('第 10 条和后续记录同日，无法保证最近十条的顺序。请补充精确日期或分批核对。')
  if(sample.length<5)counter.push('最近 90 天已确认且去重后不足 5 个项目，暂不推断集中方向。')
  else if(top.length<3||top.length/sample.length<.6)counter.push('同一主题没有同时满足至少 3 个项目、占比至少 60%。')
  else if(!tied&&!disputed&&!unknown){
    crm.focus=top[0].topic
    const identity=(r:Enquiry)=>JSON.stringify([r.party,r.region])
    const conflicts=[...index(confirmedRows,identity).values()].some(s=>unique(s,r=>r.customer)>1)||
      [...index(confirmedRows,r=>r.customer).values()].some(s=>unique(s,identity)>1)
    function period(list:Enquiry[],offset:number):CrmPeriod{
      const relevant=list.filter(r=>key(r.topic)===key(top[0].topic))
      return {count:relevant.length,total:list.length,clients:unique(relevant,identity),organic:relevant.filter(organic).length,
        from:iso(today-(89+offset)*day),through:iso(today-offset*day)}
    }
    const a=crm.previous=period(previous,90),b=crm.current=period(current,0)
    if(!complete)counter.push('两期字段口径或覆盖范围未经确认，只报告样本集中度。')
    else if(conflicts)counter.push('客户编号与全称、地区未能一一对应。客户数只按全称和地区去重，暂停趋势判断。')
    else if(a.total<5)counter.push('上期少于 5 个项目，不足以作同口径趋势比较。')
    else if(confirmedRows.some(r=>!cleanChannel(r.channel)))counter.push('渠道标签未齐，不能把缺失渠道当作非展会。')
    else if(b.count*a.total>a.count*b.total&&b.count<=a.count){
      crm.trend='denominator'
      counter.push('占比上升但本主题绝对数未增长。请先查其他主题从 '+(a.total-a.count)+' 条降到 '+(b.total-b.count)+' 条的原因。')
    }else if(b.count>a.count&&b.organic<=a.organic){
      crm.trend='channel'
      counter.push('扣除展会后没有增长。先核对展会批次与后续成交，不能把活动引流解释为市场增长。')
    }else if(b.clients<2)counter.push('本期同主题询盘集中在同一客户，先核对是否是拆单。')
    else if(b.count>a.count&&b.organic>a.organic&&b.count*a.total>a.count*b.total)crm.trend='increase'
    else crm.trend='flat'
  }
  return confirmedRows
}

const positive=/^(招标|公开招标|采购|采购公告|扩建|扩建公告|招标公告|公开招标公告|已发布|扩产|扩产公告)$/
function matchProjects(news:News[],rows:Enquiry[],valid:Enquiry[],today:number,crm:CrmInsight,unsafe:boolean){
  const groups=index(news,n=>n.project)
  const blocked=new Set(crm.withheld)
  const results:CrmProject[]=[]
  const byClient=index(rows,r=>r.customer)
  for(const [project,list] of groups){
    const first=list[0]
    const sources=list.map(n=>n.source)
    const base={id:first.project,sources:sources.slice(0,8),rows:[] as string[]}
    const deny=(state:CrmProject['state'],reason:string)=>results.push({...base,state,reason})
    if(list.some(n=>cancelled.test(n.status)&&!tentative.test(n.status)))blocked.add(hash(project))
    if(blocked.has(hash(project))){deny('blocked','原件含撤销、更正或终止。暂停本项目，先取得新的有效公告。');continue}
    if(list.some(n=>!n.party||!n.region||!n.topic||!positive.test(n.status)||n.date==null||n.date>today||n.date<today-89*day)){
      deny('ambiguous','缺少明确主体、地区、主题、状态或近期发布日期，暂不拟稿。');continue
    }
    if(unique(list,n=>JSON.stringify([n.party,n.region,n.topic]))!==1){deny('ambiguous','同号原件的主体、地区或主题不一致，先向原发布方核验。');continue}
    const sameName=rows.filter(r=>key(r.party)===key(first.party))
    const scoped=sameName.filter(r=>key(r.region)===key(first.region))
    if(!sameName.length){deny('unmatched','本岗位没有全称一致的客户，未关联历史询价。');continue}
    if(unique(scoped,r=>r.customer)!==1){deny('ambiguous','同名客户的地区或客户编号不唯一，暂不关联询价。');continue}
    const client=key(scoped[0].customer)
    if(unique(byClient.get(client)!,r=>JSON.stringify([r.party,r.region]))!==1||
      rows.some(r=>key(r.project)===project&&(key(r.customer)!==client||key(r.topic)!==key(first.topic)||!confirmed.test(r.status)))){
      deny('ambiguous','客户编号对应多个主体或项目记录相互矛盾，先核对 CRM 主档。');continue
    }
    const history=valid.filter(r=>key(r.customer)===client&&key(first.topic)===key(r.topic))
      .sort((a,b)=>b.date-a.date)
    if(!history.length){deny('unmatched','未查到同主题、已确认且仍在观察期内的询盘。');continue}
    if(unsafe){deny('ambiguous','本轮未能完成反证核查，暂不拟跟进稿。');continue}
    const r=history[0]
    const reason='全称、地区与唯一客户编号一致。已有 '+history.length+' 条同主题询盘，仍需确认新项目与旧需求的关系。'
    results.push({...base,party:first.party,rows:history.slice(0,3).map(r=>'[1] '+r.row),state:'linked',reason,
      draft:'请经办人核对'+first.party+'（'+first.region+'）在 '+iso(r.date)+' 确认的“'+r.topic+'”询盘 '+r.lead+'。'+
        '项目 '+first.project+' 出现'+first.status+'信息，请先查清原件和资格条件，再判断是否要向客户确认规格、数量及交期。尚未证明客户有新增采购需求。'})
  }
  crm.withheld=[...blocked].slice(-150)
  return results
}

export async function investigateCrm(job:LiveJob,signal:AbortSignal,transport?:Network):Promise<LiveRun>{
  signal.throwIfAborted()
  const input=job.crm
  if(!input?.confirmed||!input.source.trim()||job.urls.length||job.query||job.policy||job.onSignal||
    job.research&&(job.research.topic!=='public'||!crmThemes.some(t=>t===job.research?.subject)||job.research.domains.length))
    throw Error('请先核对本岗位 CRM 资料来源与独立的行业检索权限。')
  const at=new Date().toISOString(),today=dayOf(iso(Date.parse(at)+8*3600000))!
  const raw=job.feed?await readFeed(job.id):job.notes
  signal.throwIfAborted()
  if(!raw.trim()||raw.length>30000||input.publications.length>12000||sensitive(raw)||sensitive(input.publications))
    throw Error('请核对 CRM 授权与资料范围，移除敏感字段后再试。')
  const {rows,fields}=enquiries(raw)
  const docs:LiveEvidence[]=[]
  function add(title:string,excerpt:string){docs.push({title,excerpt,url:'',at,digest:hash([title,excerpt])})}
  add('岗位 CRM · '+input.source,raw)
  const news=input.publications?publications(input.publications):[]
  if(input.publications)add('本人导入的公告，未独立验证',input.publications)
  const prev=job.runs[0]
  const prior=prev?.discovery?.crm
  const crm:CrmInsight={source:input.source,fields,rows:rows.length,duplicates:0,excluded:0,hits:0,sample:[],projects:[],trend:'unknown',withheld:prior?.withheld??job.book?.withheldProjects??[]}
  const report:LiveRun={goal:job.goal,at,summary:'',findings:[],next:[],changes:[],evidence:docs,metrics:[],warnings:[],
    trace:['仅在本岗位解析 CRM。来源由本人声明，未直连 CRM 或核验原系统权限。'],steps:['核对询盘字段','按项目去重','比较两个 90 天窗口'],reused:false}
  const counter:string[]=[]
  const valid=concentrate(rows,today,input.complete,crm,counter)
  if(job.research){
    const local=[...new Set(rows.flatMap(r=>[r.customer,r.lead,r.project,r.party]).map(key))]
    const guard=(url:URL)=>{
      const target=key(domainToUnicode(url.hostname)+' '+decodeURIComponent(url.href.replace(/\+/g,' ')))
      if(local.some(s=>target.includes(s)))throw Error('地址或检索词与内部名称或编号重合，已阻止发送。')
    }
    await runResearch(job,report,signal,transport,guard)
    signal.throwIfAborted()
    report.steps!.push('按授权查证行业动态')
    for(const s of report.research?.sources??[]){
      const d=docs[s.source-1]
      const entries=online(d.excerpt,'['+s.source+'] '+new URL(d.url).hostname)
      if(!entries.length)counter.push('['+s.source+'] 缺少可核对项目编号与字段，仅作为行业线索。')
      news.push(...entries)
    }
  }
  const unsafe=!!job.research&&(!report.research||report.research.status==='blocked'||report.research.steps.some(x=>x.outcome==='failed')||
    !!report.research.sources.some(s=>s.role==='counter'&&!online(docs[s.source-1].excerpt,'原文').length))
  const projects=matchProjects(news,rows,valid,today,crm,unsafe)
  const linked=projects.filter(p=>p.state==='linked')
  const blocked=projects.filter(p=>p.state==='blocked')
  crm.projects=[...blocked,...linked,...projects.filter(p=>p.state!=='linked'&&p.state!=='blocked')].slice(0,30)
  if(projects.length>30)counter.push('共 '+projects.length+' 个项目，仅列前 30 个，请分批检查其余原件。')
  if(news.length)report.steps!.push('按项目归并原件','核实同名主体')
  const evidence=['[1] '+input.source+' 共 '+rows.length+' 行，合并重复 '+crm.duplicates+' 行，排除 '+crm.excluded+' 行。近 90 天取最近 '+crm.sample.length+' 个已确认项目。']
  const next:string[]=[]
  let summary='CRM 询盘核查 · '
  if(crm.focus&&crm.current&&crm.previous){
    const a=crm.previous,b=crm.current
    summary+=crm.focus+' 在最近 '+crm.sample.length+' 条中占 '+crm.hits+' 条（'+rate(crm.hits,crm.sample.length)+'）。'
    summary+=crm.trend==='increase'?'两期占比、绝对数及非展会项目同时上升，建议抽查质量。':
      crm.trend==='denominator'?'其他主题减少，不能据占比推断增长。':
      crm.trend==='channel'?'扣除展会后未增长。':crm.trend==='flat'?'没有同时增长。':'历史口径或样本仍需核实。'
    for(const t of [a,b])evidence.push(t.from+' 至 '+t.through+' · 同主题 '+t.count+' / '+t.total+'，来自 '+t.clients+' 家客户，明确非展会 '+t.organic+' 个。')
    next.push(crm.trend==='increase'?'抽查新增询盘的预算、阶段与成交记录，再决定是否加大投入。':'先补齐两期口径、渠道标签并核对其他主题分母。')
  }else summary+='没有足够依据提出集中方向。'
  if(projects.length){
    evidence.push(news.length+' 条原件或转载按项目号归并为 '+projects.length+' 个项目，'+linked.length+' 个通过主体和同主题询盘核对。')
    if(blocked.length)summary+=' '+blocked.length+' 个项目涉及撤销或更正，暂停跟进。'
    if(linked.length)summary+=' 有 '+linked.length+' 份内部草稿待本人复核。'
    next.push('查阅原公告、核实客户主档与历史询价，需要协作时只交接必要问题。')
  }
  if(!next.length)next.push('补充已确认、可去重的询盘明细，再按同口径复查。')
  counter.push('项目号合并不能证明多个发布方相互独立。询盘集中也不能证明市场增长或已获订单。')
  const search=crm.focus?crmThemes.find(t=>key(crm.focus!).includes(key(t)))??'行业招标':undefined
  const id=hash([job.goal,input.source,crm.focus,crm.hits,crm.sample.length,crm.current&&[crm.current.count,crm.current.total,crm.current.clients,crm.current.organic],
    crm.previous&&[crm.previous.count,crm.previous.total,crm.previous.organic],crm.trend,projects.map(p=>[p.id,p.state,p.draft]).sort(),unsafe]).slice(0,24)
  const withdrawn=prior?.projects.some(old=>old.state==='linked'&&!linked.some(p=>p.id===old.id&&p.draft===old.draft))
  if(withdrawn){
    report.reassessment='原跟进稿的客户、公告或询价依据已变化，请暂停使用旧稿。'
    report.replaces=prev.signal
    report.changes.push(report.reassessment)
    summary=report.reassessment+summary
  }
  const same=prev?.discovery?.key===id
  if(!same&&prior)report.changes.push('重新核对了询盘窗口、来源与项目关联。')
  const priority=withdrawn||blocked.length?'urgent':crm.focus||projects.length||prior?.focus?'review':'quiet'
  report.discovery={crm,priority,key:id,summary,evidence,counter,next,signals:[],search}
  if(priority!=='quiet'){
    report.signal=id
    if(!same)report.attention={at,text:summary.slice(0,210)}
  }
  report.summary=summary
  report.steps!.push(linked.length?'内部草稿待复核':'继续核查')
  decideFollowUp(job,report,runRules('',{fields:[],terms:[]}),same)
  signal.throwIfAborted()
  return report
}
