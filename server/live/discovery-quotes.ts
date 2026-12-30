import {createHash} from 'node:crypto'
import {measure,readTable} from '../../shared/monitor.mjs'
import type {LiveEvidence,LiveRun} from '../../shared/live.ts'
import type {Economics,QuoteCheck} from '../../shared/discovery.ts'
import {containsSubject} from './research-review.ts'
import {checkSpecs} from './research-spec.ts'

import {equipmentPrice,nonCurrentPrice,verify,ordered,negated,quoted,withdrawn,mergedSource,mergedRecord,netTradeIn} from '../../shared/equipment-quote-terms.ts'
export {equipmentPrice,nonCurrentPrice} from '../../shared/equipment-quote-terms.ts'

type Reading={group:string;groupBy:string;field:string;value:number;unit:string}
type Amount={value:number;currency:Economics['currency'];source:number;label:string;field:string}
type RecordCells=Record<string,string>
type Candidate={amount:Amount;check:QuoteCheck}
export type QuoteContext={
  tables:Map<LiveEvidence,ReturnType<typeof readTable>>
  groupBy:string; deviceId:string; costIssue?:string; resaleIssue?:string
}
export function deviceIdentity(groupBy:string,group:string){
  const values=group.split(' / ')
  const identity=groupBy.split(' / ').map((field,i)=>[field,values[i]]).sort(([a],[b])=>a<b?-1:a>b?1:0)
  return createHash('sha256').update(JSON.stringify(identity)).digest('hex').slice(0,24)
}
const asOf=(report:LiveRun)=>{
  const clock=Date.parse(report.at||report.evidence[0]?.at)
  return Number.isFinite(clock)?new Date(clock+8*3600000).toISOString().slice(0,10):''
}
function scoped(table:ReturnType<typeof readTable>,group:string):{record:number;cells:RecordCells}[]{
  return table.rows.flatMap((row:string[],index:number)=>{
    const parts:string[]=table.groupCols.map((j:number)=>row[j])
    if(parts.some(v=>!v||v.includes(' / ')||v.includes(' · '))||parts.join(' / ')!==group)return []
    return [{record:index+1,cells:Object.fromEntries(table.cols.map((f:string,j:number)=>[f,row[j]])) as RecordCells}]
  })
}

// Do not read a later reduction from a withdrawn or future baseline. The
// current row is checked separately at the actual investigation time.
export function comparableQuoteHistory(cols:string[],values:string[][],dates:string[],unit:string,prior:number[]){
  if(!['元','万元','美元'].includes(unit)||dates.length!==values.length||
    prior.length!==Math.min(values.length-1,10)||prior.some(n=>n<=0))return false
  const currency=unit==='美元'?'美元':'元'
  for(let i=Math.max(0,values.length-11);i<values.length-1;i++){
    const cells=Object.fromEntries(cols.map((key,j)=>[key,values[i][j]]))
    if(verify(cells,dates[i].length===10?dates[i]:'',{currency}).reject)return false
  }
  return true
}

// Never use a title or a neighbouring product's status as row metadata.
// Separate notices and withdrawn titles still take precedence over a price.
function withdrawal(docs:LiveEvidence[],quote:Amount,group:string,tables:Set<number>){
  const source=docs[quote.source-1]
  for(const [i,d] of docs.entries()){
    if(!d.url||d.title.includes('检索摘要'))continue
    const own=d===source
    const related=own||d.parent===source.url||source.parent===d.url||
      !!source.url&&d.url.split('/')[2]===source.url.split('/')[2]
    for(const raw of [d.title,...(tables.has(i+1)?[]:d.excerpt.split(/[\n。！？；!?]+/))]){
      const text=negated(raw)
      if(!withdrawn.test(text)||/是否|可能|如需|若有|如何/.test(text))continue
      if(!quoted.test(text)&&!(own&&quoted.test(d.title)))continue
      const sameGroup=group&&group.split(' / ').every(n=>containsSubject(text,n,true))
      const amounts=[...text.matchAll(/(\d[\d,]*(?:\.\d+)?)\s*(万元|美元|元)/g)]
      const samePrice=amounts.some(([,number,unit])=>
        (unit==='美元'?'美元':'元')===quote.currency&&Number(number.replaceAll(',',''))*(unit==='万元'?10000:1)===quote.value)
      if(amounts.length&&!samePrice&&!/更正|勘误|纠正|改为/.test(text))continue
      const generic=/^(?:(?:通知|公告)[：: ]*)?(?:此前|原先|所有|全部|原|该|本|此|旧|设备|新机|更正|撤销|取消|作废|关于)*(?:报价|购置价|采购价|设备价格)/.test(text.trim())
      if(own&&raw===d.title||sameGroup||!group&&samePrice||related&&generic)
        return '['+(i+1)+'] 含报价更正、撤销或失效信息。请先核实最新有效报价，暂停采用原价。'
    }
  }
}

// The generic source comparison can also mention a unit price even if a
// replacement calculation was not requested. Only a single unambiguous raw
// offer may be compared. It never supplies missing replacement economics.
export function comparablePrice(report:LiveRun,source:number,m:Omit<Reading,'group'>&{label:string},ext:number){
  if(nonCurrentPrice(m.field))return false
  if(!/单价|价格|售价|报价|采购价|price/i.test(m.field)&&!equipmentPrice(m.field))return true
  const price=(n:number)=>n*(m.unit==='万元'?10000:1)
  const group=m.label.slice(0,-m.field.length-3)
  if(equipmentPrice(m.field)){
    const econ=report.discovery?.economics
    return econ?.group===group&&econ.quoteChecks?.some(c=>c.source===1&&c.state==='used'&&c.value===price(m.value))&&
      econ.quoteChecks.some(c=>c.source===source&&c.state==='alternative'&&c.value===price(ext)&&c.currency===econ.currency)
  }
  if(!['元','美元','万元'].includes(m.unit)||m.value<=0||ext<=0)return false
  const selected=new Set<number>()
  const today=asOf(report)
  for(const [i,doc] of report.evidence.entries()){
    if(doc.title.includes('检索摘要')||report.research?.sources.some(s=>s.source===i+1))continue
    if(doc.excerpt.length>30000||doc.excerpt.includes('…\n'))continue
    const table=readTable(doc.excerpt)
    if(table.groupBy!==m.groupBy||!table.cols.includes(m.field))continue
    const matched=scoped(table,group)
    if(!matched.length)continue
    if(i&&(i+1!==source||matched.length!==1))return false
    const v:Amount={field:m.field,value:price(i?ext:m.value),source:i+1,currency:m.unit==='美元'?'美元':'元',label:m.label}
    if(verify(matched.at(-1)!.cells,today,v).reject)return false
    selected.add(i+1)
    if(i&&withdrawal(report.evidence,v,group,selected))return false
  }
  return selected.has(1)&&selected.has(source)
}

const where=(c:QuoteCheck)=>'['+c.source+'] '+(c.record?'第 '+c.record+' 条':'')
export function reviewPrices(group:string,rows:Reading[],report:LiveRun,prior:Economics|undefined,
    external:boolean,amount:(m:Reading,source:number)=>Amount|undefined,expectedCurrency?:Amount['currency'],context?:QuoteContext){
  const {evidence:docs,research}=report
  const groupBy=rows[0]?.groupBy??context?.groupBy??''
  const today=asOf(report)
  const tables=new Set<number>()
  const checks:QuoteCheck[]=[]
  const candidates:Candidate[]=[]
  const rejected=new Set(prior?.rejectedQuotes??[])
  const id=(v:Amount,device?:string)=>createHash('sha256').update(JSON.stringify([...(device?[device]:[groupBy,group]),docs[v.source-1].url,v.currency,v.value])).digest('hex').slice(0,24)
  const deviceId=context?.deviceId??(groupBy&&group?deviceIdentity(groupBy,group):undefined)
  const reject=(v:Amount)=>rejected.add(id(v,deviceId))
  const check=(source:number,record:number|undefined,detail:string,v?:Amount)=>{
    const c:QuoteCheck={source,record,state:'excluded',detail,...v&&{value:v.value,currency:v.currency}}
    checks.push(c)
    return c
  }
  let blocked:string|undefined
  for(const [i,doc] of docs.entries()){
    const source=i+1
    if(i&&(!external||!groupBy||!group||!doc.url||doc.title.includes('检索摘要')||research?.sources.some(s=>s.source===source)))continue
    if(doc.excerpt.length>30000||doc.excerpt.includes('…\n'))continue
    const table=context?.tables.get(doc)??readTable(doc.excerpt)
    context?.tables.set(doc,table)
    const fields:string[]=table.cols.filter(equipmentPrice)
    if(!fields.length)continue
    if(table.structured)tables.add(source)
    if(table.groupBy!==groupBy)continue
    const records=scoped(table,group)
    if(!records.length)continue
    const current=fields.filter(f=>!nonCurrentPrice(f))
    if(fields.length!==current.length)check(source,undefined,'历史、预算、租赁或旧机报价不作新设备报价。')
    if(!current.length)continue
    if(context&&records.every(({cells})=>current.every(f=>!cells[f])))continue
    if(current.length>1){
      blocked='有多个新机报价字段，请确认唯一的采购单价。'
      check(source,undefined,blocked)
      continue
    }
    const unordered=!i&&!ordered(records,current)
    if(unordered)blocked='同机记录有多个报价或日期顺序不明，请保留当前一条，或按记录日期从早到晚排列。'
    if(i&&records.length>120){
      blocked='同机候选报价超过 120 条，请先缩小范围。'
      check(source,undefined,blocked)
      continue
    }
    const selected=i?records:unordered?records.slice(-10):records.slice(-1)
    for(const {record,cells} of selected){
      const label=table.structured?record:undefined
      // An internal dated history uses the same last observation and exact
      // unit checks as all other costs. Supplier offers are independent rows.
      const text=i||unordered?JSON.stringify([cells]):''
      if(text.length>30000){
        check(source,label,'单条报价记录过长，请精简后再复查。')
        continue
      }
      const values=text?measure(text).metrics:rows
      const m=values.find(item=>item.field===current[0])
      const v=m&&amount({...m,group,groupBy},source)
      if(!v||v.value<=0){
        check(source,label,'新机报价缺失、非正或币种和计费单位不明确。')
        continue
      }
      if(!table.structured&&/有效|截止|报价日|报价时间|生效|币种|状态|撤销|作废|更正|过期|二手|租赁/.test(doc.excerpt)){
        check(source,label,'请将报价状态、日期和币种与金额放在同一行，核实后再试算。',v)
        continue
      }
      const review=verify(cells,today,v)
      if(review.revoked)reject(v)
      const issue=!review.reject&&i?(expectedCurrency&&expectedCurrency!==v.currency?
        '报价与本机费用币种不同，不推算汇率。':checkSpecs(rows,values,docs[0].excerpt)):undefined
      const ref=i?undefined:mergedRecord(cells[mergedSource])
      const item=check(source,label,(ref?'报价表第 '+ref+' 条。':'')+(issue||review.detail),v)
      if(review.validTo)item.validTo=review.validTo
      if(!issue&&!review.reject){
        if(unordered)item.state='unresolved'
        else candidates.push({amount:v,check:item})
      }
    }
  }
  // Exploratory search results still pass the independent research checks.
  const priced=research?.pricing
  if(external&&priced&&priced.group===group&&priced.groupBy===groupBy&&docs[priced.source-1]?.url){
    const {source,value,currency}=priced
    const v:Amount={source,value,currency,field:'公开新机报价',label:'['+source+'] '+priced.model+' 公开新机报价 '+value.toLocaleString('zh-CN')+currency}
    const item=check(source,undefined,'公开单价仅作条件试算，采购前须核实型号配置、税费和安装范围。',v)
    const basis=research?.sources.find(s=>s.source===source)
    const end=basis?.quote?.asOf.match(/^有效至 (\d{4}-\d\d-\d\d)$/)?.[1]
    if(end)item.validTo=end
    if(basis&&netTradeIn(basis.line))item.detail='公开报价涉及以旧换新或残值抵扣，请核实抵扣前的单价。'
    else candidates.push({amount:v,check:item})
  }
  const valid=candidates.filter(({amount:v,check:c})=>{
    const objection=withdrawal(docs,v,group,tables)
    if(objection)reject(v)
    if(!rejected.has(id(v,deviceId))&&!rejected.has(id(v)))return true
    c.detail=objection||'此前报价已更正或撤销，原价重新出现不能证明其有效。请补充新报价。'
    return false
  })
  const inside=valid.find(v=>v.amount.source===1)
  const outside=valid.filter(v=>v.amount.source!==1)
  const conflict=outside.length>1||blocked
  const single=!conflict?outside[0]:undefined
  if(inside)inside.check.state='used'
  if(single)single.check.state=inside?'alternative':'used'
  if(conflict)for(const {check:c} of outside)c.state='unresolved'
  const selected=inside??single
  const alternative=inside?single:undefined
  const issue=blocked||(outside.length>1?'新机报价不唯一，请核实同一配置的有效报价，暂不代选。':
    checks.find(c=>/撤销|更正|作废/.test(c.detail))?.detail??checks.at(-1)?.detail)
  const quoteIssue=!selected&&issue?issue:undefined
  const orderedChecks=checks.sort((a,b)=>Number(a.state==='excluded')-Number(b.state==='excluded'))
  const visible=orderedChecks.slice(0,10)
  const warnings=visible.map(c=>where(c)+(c.value===undefined?'':' '+c.value.toLocaleString('zh-CN',{maximumFractionDigits:4})+c.currency)+
    ' '+({used:'按此试算',alternative:'仅作对照',excluded:'未采用',unresolved:'待选择'})[c.state]+'。'+c.detail)
  if(checks.length>visible.length)warnings.push('共核对 '+checks.length+' 项报价信息，仅列出前 '+visible.length+' 项。')
  return {price:selected?.amount,alternative:alternative?.amount,quoteIssue,quoteChecks:visible,warnings,rejected}
}
