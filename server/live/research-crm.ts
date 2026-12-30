import {domainToUnicode} from 'node:url'
import {runRules} from '../../shared/monitor.mjs'
import type {LiveEvidence,LiveJob,LiveRun} from '../../shared/live.ts'
import {crmThemes,regionSummary,type CrmInsight,type CrmProject,type CrmPeriod,type CrmRow} from '../../shared/research-crm.ts'
import {sensitive} from '../chat/content.ts'
import {localInput} from './feed.ts'
import type {Network} from './sources.ts'
import {hash,looksInjected} from './research-review.ts'
import {runResearch} from './research.ts'
import {decideFollowUp} from './decisions.ts'
import {day,dayOf,iso,key,enquiries,publications,online,published,readStatus,type Enquiry,type News} from './research-crm-table.ts'
import {compareRegions,channelKind,clientInfluence,knownRegion,knownTopic,regionKey,notable} from './research-crm-regions.ts'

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
const withdrawnStatus=/^(?:已?(?:取消|撤销|撤回|无效|作废|关闭|失效|撤单)|cancelled|canceled|withdrawn|revoked|invalid)$/i
const inactiveStatus=/^(?:待确认|待核(?:实|查)?|未确认|已?(?:流失|拒绝)|未成交|pending|lost|rejected)$/i
// An explicit non-event doesn't create a new CRM phase or a new export.
// Keep genuine stage differences and the unmodified status in the audit.
function phase(r:Enquiry){
  const {label}=readStatus(r.status)
  return confirmed.test(label)?label:r.status
}
function enquiryStatus(r:Enquiry){
  const {label,withdrawn,parts,uncertain}=readStatus(r.status)
  if(confirmed.test(label))return 'confirmed'
  if(inactiveStatus.test(label))return 'inactive'
  if(uncertain)return 'unknown'
  if(withdrawn||parts.some(p=>withdrawnStatus.test(p))){
    return parts.some(p=>confirmed.test(p))?'conflict':'withdrawn'
  }
  return 'unknown'
}
const organic=(v:Enquiry)=>channelKind(v.channel)==='other'
const rate=(n:number,t:number)=>Number((100*n/t).toFixed(1))+'%'
const recentFirst=(a:Enquiry,b:Enquiry)=>b.date-a.date||key(a.project).localeCompare(key(b.project))
const leadOrder=new Intl.Collator('zh-CN',{numeric:true})

function concentrate(rows:Enquiry[],today:number,crm:CrmInsight,counter:string[],requested?:string){
  // A row is a source record, not necessarily a fresh opportunity. Inconsistent
  // identities or conflicting dates are held out instead of choosing by order.
  const byLead=index(rows,r=>r.lead)
  const clashes=new Set([...byLead].filter(([,a])=>unique(a,r=>r.project)>1).map(([k])=>k))
  const confirmedRows:Enquiry[]=[]
  const ledger=new Map<Enquiry,CrmRow>()
  function mark(r:Enquiry,bucket:CrmRow['bucket'],sameAs?:string){
    ledger.set(r,{row:r.row,id:r.project,customer:r.customer,date:iso(r.date),region:r.region,channel:r.channel,status:r.status,bucket,sameAs})
  }
  let disputed=0,unknown=0
  for(const group of index(rows,r=>r.project).values()){
    // Choose a reproducible representative for equivalent rows. A conflicting
    // group is still excluded in full, never resolved by the sort order.
    if(group.length>1)group.sort((a,b)=>leadOrder.compare(a.lead,b.lead)||a.lead.localeCompare(b.lead))
    const [first]=group
    const status=enquiryStatus(first)
    const conflict=status==='conflict'||group.some(r=>clashes.has(key(r.lead)))||
      unique(group,r=>JSON.stringify([r.customer,r.party,r.region,r.date,r.topic,r.channel,phase(r)]))>1
    if(conflict||first.date>today){
      disputed+=group.length
      for(const r of group)mark(r,conflict?'conflict':'future')
      continue
    }
    if(first.date<today-179*day){
      for(const r of group)mark(r,'outside')
      continue
    }
    if(status!=='confirmed'){
      if(status==='unknown')unknown+=group.length
      for(const r of group)mark(r,status)
      continue
    }
    crm.duplicates+=group.length-1
    confirmedRows.push(first)
    mark(first,first.date>=today-89*day?'current':'previous')
    for(const r of group.slice(1))mark(r,'duplicate',first.row)
  }
  crm.excluded=rows.length-confirmedRows.length-crm.duplicates
  const current=confirmedRows.filter(r=>r.date>=today-89*day).sort(recentFirst)
  const previous=confirmedRows.filter(r=>r.date<today-89*day)
  const identity=(r:Enquiry)=>JSON.stringify([r.party,r.region])
  function identify(field:(r:Enquiry)=>string,other:(r:Enquiry)=>string){
    for(const group of index(confirmedRows,field).values()){
      if(unique(group,other)>1)for(const r of group)ledger.get(r)!.issue='identity'
    }
  }
  identify(identity,r=>r.customer)
  identify(r=>r.customer,identity)
  for(const r of confirmedRows)if(!knownRegion(r.region))ledger.get(r)!.issue='region'
  crm.audit=rows.map(r=>ledger.get(r)!)
  const checks:{reason:string;next:string}[]=[]
  const pause=(reason:string,next:string)=>checks.push({reason,next})
  const conflicts=crm.audit.filter(r=>r.bucket==='conflict').length
  if(conflicts)pause(conflicts+' 行项目或询盘字段相互冲突，已整组排除。','在“需核实”中核对项目号、地区和撤销状态，向 CRM 经办人确认最新记录。')
  if(disputed>conflicts)pause((disputed-conflicts)+' 行确认日期在未来，尚未计入。','核对日期、时区和录入错误，重新导出明细。')
  if(unknown)pause(unknown+' 行状态未识别，尚未计入。','核实 CRM 阶段是否已确认，统一状态名称后再比较。')
  if(crm.audit.some(r=>r.issue==='region'))pause('存在地区缺失或不明确的项目，暂缓趋势判断。','在“需核实”中找到缺项，补齐地区列后再比较。')
  if(crm.audit.some(r=>r.issue==='identity'))pause('客户编号与全称、地区未能一一对应。','在“需核实”中核对客户更名、迁区或重复编号，合并主档后再比较。')
  if(!crm.complete)pause('两期字段口径或覆盖范围未经确认，只报告已导入记录。','核对完整的两期明细和过滤条件，确认两期可比后再比较。')
  else if(crm.completeDate!==iso(today))pause('导出明细跨日未更新，无法确认新一天的覆盖范围。','请导入新批次。若核实记录确实未变，请更新导出批次并重新确认两期完整。')
  for(const check of checks)counter.push(check.reason)
  const hold=checks[0]
  crm.regional=compareRegions({previous,current,today,requested,hold})
  const result:{valid:Enquiry[];issue?:{reason:string;next:string}}={valid:confirmedRows}
  if(current.length>10&&current[9].date===current[10].date){
    const tied=current.filter(r=>r.date===current[9].date)
    counter.push('第 10 条和后续记录同日，'+iso(current[9].date)+' 有 '+tied.length+' 个项目，无法确定最近十条。暂不抽取主题样本。')
    return result
  }
  const sample=current.slice(0,10)
  crm.sample=sample.map(r=>({row:r.row,date:iso(r.date),id:r.project,topic:r.topic}))
  // Select first, then vote. An unclassified project still occupies a slot.
  const untagged=confirmedRows.filter(r=>!knownTopic(r.topic)).length
  if(untagged)counter.push('两期共 '+untagged+' 个项目的主题待核，保留在分母中，不参与选题，暂缓判断主题趋势。')
  const top=[...index(sample.filter(r=>knownTopic(r.topic)),r=>r.topic).values()].sort((a,b)=>b.length-a.length)[0]??[]
  crm.hits=top.length
  if(sample.length<5)counter.push('最近 90 天已确认且去重后不足 5 个项目，暂不推断集中方向。')
  else if(top.length<3||top.length/sample.length<.6)counter.push('同一主题没有同时满足至少 3 个项目、占比至少 60%。')
  else if(!disputed&&!unknown){
    crm.focus=top[0].topic
    const matches=(r:Enquiry)=>key(r.topic)===key(top[0].topic)
    const prev=previous.filter(matches),now=current.filter(matches)
    function period(relevant:Enquiry[],total:number,offset:number):CrmPeriod{
      return {count:relevant.length,total,clients:unique(relevant,r=>r.customer),organic:relevant.filter(organic).length,
        from:iso(today-(89+offset)*day),through:iso(today-offset*day)}
    }
    const a=crm.previous=period(prev,previous.length,90),b=crm.current=period(now,current.length,0)
    if(hold||untagged)return result
    if(a.total<5)counter.push('上期少于 5 个项目，不足以作同口径趋势比较。')
    else if(b.count*a.total>a.count*b.total&&b.count<=a.count){
      crm.trend='denominator'
      counter.push('占比上升但本主题绝对数未增长。请先查其他主题从 '+(a.total-a.count)+' 条降到 '+(b.total-b.count)+' 条的原因。')
    }else if([...prev,...now].some(r=>channelKind(r.channel)==='unknown'))counter.push('同主题渠道标签未齐，不能把缺失渠道当作非展会。')
    else if(b.count>a.count&&b.organic<=a.organic){
      crm.trend='channel'
      counter.push('扣除展会后没有增长。先核对展会批次与后续成交，不能把活动引流解释为市场增长。')
    }else if(b.count>a.count&&b.organic>a.organic&&b.count*a.total>a.count*b.total){
      const check=clientInfluence(prev,now)
      if(check.reason){
        result.issue=check
        counter.push('同主题询盘中，'+check.reason)
      }else crm.trend='increase'
    }else if(b.clients<2)counter.push('本期同主题询盘集中在同一客户，先核对是否是拆单。')
    else crm.trend='flat'
  }
  return result
}

function matchProjects(news:News[],rows:Enquiry[],valid:Enquiry[],today:number,crm:CrmInsight,unsafe:boolean){
  const groups=index(news,n=>n.project)
  const blocked=new Set(crm.withheld)
  const results:CrmProject[]=[]
  const byClient=index(rows,r=>r.customer)
  const confirmedProjects=new Set(valid.map(r=>key(r.project)))
  for(const [project,list] of groups){
    const first=list[0]
    const sources=list.map(n=>n.source)
    const base={id:first.project,sources:sources.slice(0,8),rows:[] as string[]}
    const deny=(state:CrmProject['state'],reason:string)=>results.push({...base,state,reason})
    const statuses=list.map(n=>readStatus(n.status))
    if(statuses.some(s=>s.withdrawn))blocked.add(hash(project))
    if(blocked.has(hash(project))){deny('blocked','原件含撤销、更正或终止。暂停本项目，先取得新的有效公告。');continue}
    if(statuses.some(s=>!published.test(s.label))){
      deny('ambiguous','公告状态未明确或相互矛盾。仅说明未撤销不能证明项目已发布，请核对原件。');continue
    }
    if(list.some(n=>!n.party||!knownRegion(n.region)||!knownTopic(n.topic)||n.date==null||n.date>today||n.date<today-89*day)){
      deny('ambiguous','缺少明确主体、地区、主题、状态或近期发布日期，暂不拟稿。');continue
    }
    if(unique(list,n=>JSON.stringify([n.party,n.region,n.topic]))!==1){deny('ambiguous','同号原件的主体、地区或主题不一致，先向原发布方核验。');continue}
    const sameName=rows.filter(r=>key(r.party)===key(first.party))
    const scoped=sameName.filter(r=>key(r.region)===key(first.region))
    if(!sameName.length){deny('unmatched','本岗位没有全称一致的客户，未关联历史询价。');continue}
    if(unique(scoped,r=>r.customer)!==1){deny('ambiguous','同名客户的地区或客户编号不唯一，暂不关联询价。');continue}
    const client=key(scoped[0].customer)
    if(unique(byClient.get(client)!,r=>JSON.stringify([r.party,r.region]))!==1||
      rows.some(r=>key(r.project)===project&&(key(r.customer)!==client||key(r.topic)!==key(first.topic)||!confirmedProjects.has(project)))){
      deny('ambiguous','客户编号对应多个主体或项目记录相互矛盾，先核对 CRM 主档。');continue
    }
    const history=valid.filter(r=>key(r.customer)===client&&key(first.topic)===key(r.topic)).sort(recentFirst)
    if(!history.length){deny('unmatched','未查到同主题、已确认且仍在观察期内的询盘。');continue}
    if(unsafe){deny('ambiguous','本轮未能完成反证核查，暂不拟跟进稿。');continue}
    const r=history[0]
    const reason='全称、地区与唯一客户编号一致。已有 '+history.length+' 条同主题询盘，仍需确认新项目与旧需求的关系。'
    results.push({...base,party:first.party,rows:history.slice(0,3).map(r=>'[1] '+r.row),state:'linked',reason,
      draft:'请经办人核对'+first.party+'（'+first.region+'）在 '+iso(r.date)+' 确认的“'+r.topic+'”询盘 '+r.lead+'。'+
        '项目 '+first.project+' 出现'+statuses[0].label+'信息，请先查清原件和资格条件，再判断是否要向客户确认规格、数量及交期。尚未证明客户有新增采购需求。'})
  }
  crm.withheld=[...blocked].slice(-150)
  return results
}

export async function investigateCrm(job:LiveJob,signal:AbortSignal,transport?:Network):Promise<LiveRun>{
  signal.throwIfAborted()
  const input=job.crm
  if(!input?.confirmed||!input.source.trim()||job.urls.length||job.query||job.policy||job.onSignal||
    input.region&&(input.region.length>50||/[<>\p{Cc}\p{Cf}]/u.test(input.region)||looksInjected(input.region)||sensitive(input.region))||
    job.research&&(job.research.topic!=='public'||!crmThemes.some(t=>t===job.research?.subject)||job.research.domains.length))
    throw Error('请先核对本岗位 CRM 资料来源与独立的行业检索权限。')
  const at=new Date().toISOString(),today=dayOf(iso(Date.parse(at)+8*3600000))!
  const {text:raw,feedVersion}=await localInput(job,signal)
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
  crm.complete=input.complete
  // Reordering the same records or converting a CSV to JSON does not establish
  // that the new day's export was covered. An explicit new batch can do that.
  if(input.complete){
    crm.batch=hash([input.source,[...new Set(rows.map(r=>JSON.stringify([r.lead,r.project,r.customer,r.party,r.region,r.date,r.topic,phase(r),r.channel])))].sort()])
    crm.completeDate=prior?.completeDate&&prior.batch===crm.batch?prior.completeDate:iso(today)
  }
  const report:LiveRun={goal:job.goal,at,feedVersion,summary:'',findings:[],next:[],changes:[],evidence:docs,metrics:[],warnings:[],
    trace:['仅在本岗位解析 CRM。来源由本人声明，未直连 CRM 或核验原系统权限。'],steps:['核对询盘字段','按项目去重','比较两个 90 天窗口'],reused:false}
  const counter:string[]=[]
  const {valid,issue}=concentrate(rows,today,crm,counter,input.region)
  if(crm.regional)report.steps!.push('核对地区与分母')
  let unresolved=false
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
      if(s.role==='counter'&&!entries.some(n=>readStatus(n.status).withdrawn)){
        unresolved=true
        counter.push('['+s.source+'] 反向线索尚未对应到明确撤销或更正的项目，先核对原文。')
      }
      news.push(...entries)
    }
  }
  const unsafe=!!job.research&&(unresolved||!report.research||report.research.status==='blocked'||report.research.steps.some(x=>x.outcome==='failed'))
  const projects=matchProjects(news,rows,valid,today,crm,unsafe)
  const linked=projects.filter(p=>p.state==='linked')
  const blocked=projects.filter(p=>p.state==='blocked')
  crm.projects=[...blocked,...linked,...projects.filter(p=>p.state!=='linked'&&p.state!=='blocked')].slice(0,30)
  if(projects.length>30)counter.push('共 '+projects.length+' 个项目，仅列前 30 个，请分批检查其余原件。')
  if(news.length)report.steps!.push('按项目归并原件','核实同名主体')
  const sample=crm.sample.length?'近 90 天取最近 '+crm.sample.length+' 个已确认项目。':'本轮未抽取主题样本。'
  const evidence=['[1] '+input.source+' 共 '+rows.length+' 行，合并重复 '+crm.duplicates+' 行，排除 '+crm.excluded+' 行。'+sample]
  const next:string[]=[]
  let summary='CRM 询盘核查 · '
  const regional=crm.regional,region=regional?.requested||regional?.notable?regional.items[0]:undefined
  if(region&&regional){
    summary+=regionSummary(region)
    if(regional.notable>1)summary+='共 '+regional.notable+' 个地区需核对。'
    next.push(region.next)
    for(const t of [region.previous,region.current])evidence.push(t.from+' 至 '+t.through+' · '+region.region+
      ' 计入 '+t.count+' / '+t.total+'，其他记录 '+(t.total-t.count)+'，按客户编号去重 '+t.clients+' 个。')
    counter.push('按明细中的地区原标签统计，不推测国家归属。非展会只表示已知渠道分类，不能证明自然获客。')
  }
  if(regional&&regional.total>regional.items.length)counter.push('共 '+regional.total+' 个地区标签，显示前 '+regional.items.length+' 个，请指定地区核对其余标签。')
  if(crm.focus&&crm.current&&crm.previous){
    const a=crm.previous,b=crm.current
    const subject='主题「'+crm.focus+'」在最近 '+crm.sample.length+' 条中占 '+crm.hits+' 条（'+rate(crm.hits,crm.sample.length)+'）。'+
      (issue?issue.reason:crm.trend==='increase'?'两期占比、绝对数及非展会项目同时上升，建议抽查质量。':
      crm.trend==='denominator'?'其他主题减少，不能据占比推断增长。':
      crm.trend==='channel'?'扣除展会后未增长。':crm.trend==='flat'?'没有同时增长。':'历史口径或样本仍需核实。')
    if(region)evidence.push(subject)
    else summary+=subject
    for(const t of [a,b])evidence.push(t.from+' 至 '+t.through+' · 同主题 '+t.count+' / '+t.total+'，按客户编号去重 '+t.clients+' 个，明确非展会 '+t.organic+' 个。')
    if(issue){if(!next.includes(issue.next))next.push(issue.next)}
    else if(!region||crm.trend==='increase')next.push(crm.trend==='increase'?'抽查同主题询盘的预算、阶段与成交记录，再决定是否加大投入。':'先核对两期口径、渠道标签和其他主题分母。')
  }else if(!region)summary+='没有足够依据提出集中方向。'
  if(projects.length){
    evidence.push(news.length+' 条原件或转载按项目号归并为 '+projects.length+' 个项目，'+linked.length+' 个通过主体和同主题询盘核对。')
    if(blocked.length)summary+=' '+blocked.length+' 个项目涉及撤销或更正，暂停跟进。'
    if(linked.length)summary+=' 有 '+linked.length+' 份内部草稿待本人复核。'
    next.push('查阅原公告、核实客户主档与历史询价，需要协作时只交接必要问题。')
  }
  if(!next.length)next.push('补充已确认、可去重的询盘明细，再按同口径复查。')
  counter.push('项目号合并不能证明多个发布方相互独立。询盘集中也不能证明市场增长或已获订单。')
  const search=crm.focus?crmThemes.find(t=>key(crm.focus!).includes(key(t)))??'行业招标':undefined
  const id=hash([job.goal,input.source,crm.complete,regional?.requested,regionKey(regional),crm.focus,crm.hits,crm.sample.length,crm.current&&[crm.current.count,crm.current.total,crm.current.clients,crm.current.organic],
    crm.previous&&[crm.previous.count,crm.previous.total,crm.previous.organic],crm.trend,projects.map(p=>[p.id,p.state,p.draft]).sort(),unsafe,
    ...(issue?[issue.reason]:[])]).slice(0,24)
  const withdrawn=prior?.projects.some(old=>old.state==='linked'&&!linked.some(p=>p.id===old.id&&p.draft===old.draft))
  const scopeChanged=prior&&(prior.source!==crm.source||prior.regional?.requested!==regional?.requested||
    prior.complete!==undefined&&prior.complete!==crm.complete)
  const oldRegion=prior?.regional?.items.find(notable)
  const checked=oldRegion&&regional?.items.find(t=>key(t.region)===key(oldRegion.region))
  const unverified=oldRegion&&oldRegion.state!==checked?.state
  const revisedTopic=prior?.focus&&(key(prior.focus)!==key(crm.focus??'')||prior.trend==='increase'&&crm.trend!=='increase')
  if(withdrawn||scopeChanged||unverified||revisedTopic){
    report.reassessment=withdrawn?'原跟进稿的客户、公告或询价依据已变化，请暂停使用旧稿。':
      scopeChanged?'地区或资料范围已变更，旧结论不再沿用。':unverified?'原地区判断已变化，请按本轮依据重新核对。':
      '原主题或增长判断已失去依据，请按本轮记录重新核对。'
    report.replaces=prev.signal
    report.changes.push(report.reassessment)
    summary=report.reassessment+summary
  }
  const same=prev?.discovery?.key===id
  if(!same&&prior&&!report.reassessment)report.changes.push(region?regionSummary(region):'重新核对了询盘窗口、来源与项目关联。')
  const priority=withdrawn||blocked.length?'urgent':crm.focus||projects.length||prior?.focus||regional?.requested||regional?.notable||scopeChanged||unverified?'review':'quiet'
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
