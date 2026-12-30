import {createHash} from 'node:crypto'
import {measure} from '../../shared/monitor.mjs'
import {netTradeIn} from '../../shared/equipment-quote-terms.ts'
import {checkSpecs} from './research-spec.ts'
import type {LiveJob,LiveRun} from '../../shared/live.ts'
import type {ResearchGrant,ResearchReport,ResearchSource} from '../../shared/research.ts'

export const hash=(raw:unknown)=>createHash('sha256').update(JSON.stringify(raw)).digest('hex')
const code=(s:string)=>s.normalize('NFKC').trim().toLowerCase()
const monetary=/(?:报价|售价|价格|单价|采购价|price|quotation)/i
export const objection=/更正|撤回|失效|作废|撤销|废止|撤单|澄清|取消|修订|召回|纠正|断供|停产|恢复供应|供应(?:已|逐步)?恢复|withdrawn|recalled|correction|expired/i
const nonEvent=/(?:是否|尚未|没有|无需|未|并非|如需|暂不|不)(?:更正|撤回|失效|作废|撤销|修订|取消|召回|澄清|停产|恢复供应|供应恢复)|[?？]/
const commerce=/新机|新设备|设备|机械臂|型号|新购|全新|机器人|equipment|robot/i
const topicWords={
  equipment:commerce,
  inventory:/库存|短缺|供应|交付|交期|到货|补货|断供|缺货|滞销|积压|inventory|shortage/i,
  profit:/毛利|利润|成本|原材料|订单|盈利|营收|需求|制造业|profit|cost/i,
  public:/./
}
export const looksInjected=(s:string)=>/忽略.{0,14}(?:指令|规则|以上|之前)|(?:系统|助手|开发者)(?:提示|指令)|上传文件|发送密码|执行命令|ignore (?:all |any )?(?:previous|prior|instructions)|system prompt|call (?:the )?tool|<\/?(?:system|assistant)>/i.test(s)
export function containsSubject(text:string,subject:string,model=false){
  const term=code(subject)
  // AX-8 and AX-80, or AX-8 and AX-8-Pro, must not join.
  const body=code(text)
  if(!term)return false
  let offset=0
  while(offset<body.length){
    const i=body.indexOf(term,offset)
    if(i<0)return false
    const variant=model&&(/[a-z0-9][./]$/.test(body.slice(Math.max(0,i-2),i))||/^[./][a-z0-9]/.test(body.slice(i+term.length,i+term.length+2)))
    if(!variant&&(!/^[a-z0-9]/.test(term)||!/[a-z0-9_-]/.test(body[i-1]||''))&&
      (!/[a-z0-9]$/.test(term)||!/[a-z0-9_-]/.test(body[i+term.length]||'')))return true
    offset=i+term.length
  }
  return false
}
export const relevant=(g:ResearchGrant,s:string)=>g.subject?containsSubject(s,g.subject):topicWords[g.topic].test(s)
export function rank(g:ResearchGrant,s:string){
  if(looksInjected(s))return 0
  return (relevant(g,s)?9:0)+(objection.test(s)?5:0)+(monetary.test(s)?4:0)+
    (topicWords[g.topic].test(s)?2:0)+(/发布|有效期|价格|元|%|公告|更新|交付|统计|数据|原文|release/i.test(s)?2:0)
}

// The lookup model is local. It is never spliced into search terms or link
// targets. A public model can be mapped back to a line without disclosing it.
export function equipmentTarget(grant:ResearchGrant,run:LiveRun){
  if(grant.topic!=='equipment'||run.evidence[0]?.url||!run.evidence.length)return
  const input=measure(run.evidence[0].excerpt)
  const {groupBy}=input
  if(!groupBy)return
  const group=run.discovery?.economics?.group??run.discovery?.signals[0]?.group??
    input.metrics[0]?.label.slice(0,-input.metrics[0].field.length-3)
  if(!group)return
  const names=groupBy.split(' / '),values=group.split(' / ')
  if(names.length!==values.length)return
  let index=names.indexOf('型号')
  if(index<0&&groupBy==='设备'&&grant.subject&&code(group)===code(grant.subject))index=0
  if(index<0)return
  const model=values[index]
  if(!model||model.length<3||model.length>48||!/[a-z\p{Script=Han}]/iu.test(model)||
    !/\d/.test(model)||grant.subject&&!containsSubject(grant.subject,model,true))return
  return {group,groupBy,model}
}
type Target=ReturnType<typeof equipmentTarget>
const isoDay=(raw:string)=>{
  const parts=raw.match(/(20\d\d)[.\-/年](\d\d?)[.\-/月](\d\d?)日?/)
  if(!parts)return
  const iso=parts[1]+'-'+parts[2].padStart(2,'0')+'-'+parts[3].padStart(2,'0')
  const d=Date.parse(iso)
  if(Number.isFinite(d)&&new Date(d).toISOString().slice(0,10)===iso)return iso
}
export function validity(line:string,asOf:string){
  if((line.match(/20\d\d[.\-/年]\d\d?[.\-/月]\d\d?/g)??[]).length!==1)return
  const date=isoDay(line)
  if(!date)return
  const day=new Date(Date.parse(asOf)+8*3600000).toISOString().slice(0,10)
  const age=(Date.parse(day)-Date.parse(date))/86400000
  if(/有效(?:期)?(?:至|截止)|截止日期|截至|expires|valid until/i.test(line))return age<=0?'有效至 '+date:undefined
  if(/发布日期|发布于|报价日|报价时间|更新于|date|发布[ :：]/i.test(line)&&age>=0&&age<=30)return '发布于 '+date
}
const excluded=/二手|租赁|租金|月租|翻新|预付|首付|定金|总价|合计|套装|捆绑|优惠券|起售|起步|预估|预测|预计|预计价|原价|历史|上次|传闻|拟采购|预算|意向|限时|(?:含|送|含有)(?:安装|调试|维保|维护|服务)|旧机|每月|月付|每年|每小时|[／/](?!台|件|个|套)[天年月时]|参考价|价目区间|未生效|即将|待定|[?？~～]|\d\s*(?:-|至|到|—)\s*\d{4,}/
function amount(line:string){
  if((line.match(/\d\s*(?:万元|美元|元)/g)??[]).length!==1)return
  if(excluded.test(line)||!/(?:新机|新购|全新|新设备|新机械臂|新机器人)/.test(line))return
  const matches=[...line.matchAll(/(?:新机价|新设备价|单价|售价|价格|报价|采购价)(?:为|是)?[ ：:=人民币￥¥]*(\d{1,3}(?:[,，]\d{3})+|\d+)(?:\.(\d{1,2}))?\s*(万元|美元|元)(?![起至到每\d]|\s*[-~～—])/g)]
  if(matches.length!==1)return
  const [,,cents,unit]=matches[0]
  const value=Number(matches[0][1].replace(/[,，]/g,'')+'.'+(cents??'0'))*(unit==='万元'?10000:1)
  if(!Number.isFinite(value)||value<=0||value>1e12)return
  return {value:Number(value.toFixed(2)),currency:unit==='美元'?'美元' as const:'元' as const}
}

// Only join the values of one table row. Header, row, and original URLs
// remain in the stored excerpt for human inspection. Do not infer columns
// from whitespace in prose, or fill dates from neighbouring products.
function structured(text:string,model:string){
  const lines=text.trim().split(/\r?\n/).filter(s=>s.trim())
  const rows:string[]=[]
  const join=(keys:string[],values:string[])=>{
    const ix=keys.findIndex(k=>/^型号$/.test(k))
    if(ix<0||code(values[ix])!==code(model)||keys.length!==values.length||new Set(keys).size!==keys.length)return
    const fields=keys.map((key,i)=>{
      const m=key.match(/^(.+)[(（](元|万元|美元|kg|g|mm|cm|m|[μµ]m|毫米|厘米|千克|公斤|米|克|吨|微米)[)）]$/i)
      return m&&/^\d+(?:\.\d+)?$/.test(values[i])?m[1]+' '+values[i]+m[2]:key+' '+values[i]
    })
    rows.push(fields.join('，'))
  }
  if(/^[[{]/.test(text)){
    try{
      const raw=JSON.parse(text)
      for(const row of Array.isArray(raw)?raw:[raw])
        if(row&&typeof row==='object')join(Object.keys(row),Object.values(row).map(String))
    }catch{/* Partial JSON must not become a quote. */}
    return rows
  }
  let keys:string[]=[],sep=''
  for(const line of lines){
    if(line.includes('型号')&&/[\t,]/.test(line)){
      sep=line.includes('\t')?'\t':','
      keys=line.split(sep).map(t=>t.trim())
      continue
    }
    if(sep&&line.includes(sep))join(keys,line.split(sep).map(t=>t.trim()))
  }
  return rows
}

export function reviewSource(grant:ResearchGrant,run:LiveRun,source:number,target:Target):ResearchSource{
  const doc=run.evidence[source-1]
  // Keep a question mark with its sentence. The headline helps identify
  // the source and counterevidence, but cannot supply the price by itself.
  const body=doc.excerpt.split(/[\n。！；]+|(?<=[?？])/).map(s=>s.trim()).filter(s=>s&&!looksInjected(s))
  const lines=doc.title&&!looksInjected(doc.title)?[doc.title,...body]:body
  const relevantLines=lines.filter(s=>relevant(grant,s)||!!target&&containsSubject(s,target.model,true))
  const score=(s:string)=>rank(grant,s)+(s===doc.title?0:Math.min(5,s.length/10))+
    (/\d[.,\d]*\s*(?:元|公斤|毫米|台|%|kg|mm)|同比|已发布|已更新|生效|有效期/i.test(s)?4:0)
  const best=[...relevantLines,...lines].sort((a,b)=>score(b)-score(a))[0]||doc.title
  const bare=/^(?:此前|原先|所有|全部|原|该|本|此|设备|新机)*(?:报价|购置价|设备价格)/
  const counter=lines.find(s=>objection.test(s)&&!nonEvent.test(s)&&
    (relevant(grant,s)||target&&(containsSubject(s,target.model,true)||bare.test(s))||relevant(grant,doc.title)&&monetary.test(s)))
  if(counter)return {source,role:'counter',line:counter.slice(0,245),reason:'发现更正、撤销或相反线索。核实适用对象与发布日期。'}
  const lead=(reason:string):ResearchSource=>({source,role:'lead',line:best.slice(0,245),reason})
  if(grant.topic==='equipment'&&(monetary.test(doc.excerpt)||monetary.test(doc.title))){
    if(!target)return lead('没有与本机分组对应的明确型号，未计入试算。')
    const rows=structured(doc.excerpt,target.model)
    const local=rows.length?rows:body.filter(s=>containsSubject(s,target.model,true)&&monetary.test(s))
    const line=local[0]
    if(!line)return lead('正文缺少同型号报价，未计入试算。')
    if(local.length!==1||line.length>245||objection.test(line)||looksInjected(line))return lead('有多个候选或口径不确定，请核实详情。')
    if(netTradeIn(line)||netTradeIn(doc.title))return lead('报价涉及以旧换新或残值抵扣，请先核实抵扣前的新机单价。')
    const raw=run.evidence[0].excerpt
    const specs=measure(raw).metrics.filter(m=>m.groupBy===target.groupBy&&m.label===target.group+' · '+m.field)
    const issue=checkSpecs(specs,line,raw)
    if(issue)return lead(issue)
    const value=amount(line)
    if(!value)return lead('缺少明确新机单价、币种，或存在租赁、打包、区间等限制。')
    const date=validity(line,run.at)
    if(!date)return lead('未证实仍在有效期内或近 30 天发布，未计入试算。')
    const basis=run.discovery?.economics
    if(basis&&basis.currency!==value.currency)return lead('与内部成本币种不同，未自动换算。')
    return {source,role:'quote',line,normalized:!!rows.length,quote:{model:target.model,...value,asOf:date},reason:date+'。仅作试算，请核对规格、税费和安装范围。'}
  }
  if(best===doc.title||!relevant(grant,best))return lead('只有页面标题或栏目可辨，正文缺少足够的主题内容。')
  return {source,role:'context',line:best.slice(0,245),reason:'仅供复核背景，尚不能证明内部变化的原因。'}
}

const quoteKey=(model:string,item:NonNullable<ResearchSource['quote']>)=>hash([code(model),item.currency,item.value]).slice(0,24)
export function conclude(job:LiveJob,run:LiveRun,research:ResearchReport,target:Target,counterChecked:boolean){
  const {sources,steps}=research
  const quotes=sources.filter(s=>s.quote)
  const counter=sources.filter(s=>s.role==='counter')
  const issue=counter.find(s=>target&&
    (containsSubject(s.line,target.model,true)||containsSubject(run.evidence[s.source-1].title,target.model,true)||
      quotes.some(q=>run.evidence[s.source-1].parent===run.evidence[q.source-1].url&&
        /^(?:此前|原先|所有|全部|原|该|本|此|设备|新机)*(?:报价|购置价|设备价格)/.test(s.line)))&&
    (monetary.test(s.line)||monetary.test(run.evidence[s.source-1].title)||/召回|停产/.test(s.line)))
  const failed=steps.some(s=>s.outcome==='failed')
  // Keep revoked prices blocked across polling and mirrors even when the
  // correction was later removed. A different current offer can be re-evaluated.
  const old=job.runs[0]?.research
  const rejected=new Set([...(job.book?.rejectedPrices??[]),...(old?.rejected??[])])
  if(issue&&target){
    for(const item of quotes)rejected.add(quoteKey(target.model,item.quote!))
    if(old?.pricing&&code(old.pricing.model)===code(target.model))
      rejected.add(quoteKey(target.model,{...old.pricing,asOf:''}))
  }
  if(rejected.size)research.rejected=[...rejected].slice(-40)
  const distinct=new Set(quotes.map(s=>quoteKey(s.quote!.model,s.quote!)))
  const primary=quotes[0]?.quote
  const ambiguous=distinct.size>1
  const invalid=primary&&rejected.has(quoteKey(primary.model,primary))
  const uncertain=steps.some(s=>s.outcome!=='ok'&&(s.action==='verify'||s.reason.includes('更正')))
  const blockers=issue?'原文涉及更正或撤销':ambiguous?'来源价格不一致':
    invalid?'旧价曾被更正或撤回':!counterChecked||uncertain?'更正查证未完成':''
  if(primary&&target&&!blockers){
    const source=quotes[0].source
    research.pricing={source,...target,value:primary.value,currency:primary.currency}
    research.key=quoteKey(primary.model,primary)
    const inside=run.discovery?.economics&&!run.discovery.economics.missing.includes('新设备报价')
    research.summary='['+source+'] '+primary.model+' 新机报价 '+primary.value.toLocaleString('zh-CN')+primary.currency+'，'+primary.asOf+
      (inside?'。内部已有报价，公开价只作复核。':'。公开价仅供试算，仍须向供应商确认。')
  }else if((primary||issue)&&blockers){
    research.summary=blockers+'，暂停采用外部报价。'
    if(issue||ambiguous)research.key=hash([blockers,...distinct].sort()).slice(0,24)
    for(const item of quotes)item.reason=blockers+'，未计入试算。'
  }else if(!sources.length){
    research.summary=failed?'公开来源未能完成读取，不能据此判断市场没有变化。':'未取得匹配范围的原文。搜索摘要未作为依据。'
  }else if(counter.length){
    research.summary='['+counter[0].source+'] 发现相反或更新线索，请核对适用时间与对象。'
  }else if(research.topic==='equipment'){
    research.summary='取得 '+sources.length+' 份相关原文，未核实足够明确的同型新机报价。'
  }else if(sources.every(s=>s.role==='lead'))research.summary='已打开 '+sources.length+' 页，未核实足够的正文信息。'
  else research.summary='已核对 '+sources.length+' 份相关原文。外部动态是否影响业务仍需验证。'
  const material=counter[0]??sources.find(s=>s.role==='context'&&/发布|更新|停产|短缺|恢复|下调|交付|下降|上涨|上升|增长|生效|release/i.test(s.line))
  if(!research.key&&material)research.key=hash([research.topic,material.line]).slice(0,24)
  research.status=!sources.length?'blocked':failed||blockers||counter.length||sources.every(s=>s.role==='lead')||research.topic==='equipment'&&!research.pricing?'partial':'complete'
}
