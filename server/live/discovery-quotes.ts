import {createHash} from 'node:crypto'
import {measure,readTable} from '../../shared/monitor.mjs'
import type {LiveEvidence,LiveRun} from '../../shared/live.ts'
import type {Economics,QuoteCheck} from '../../shared/discovery.ts'
import {containsSubject} from './research-review.ts'
import {checkSpecs} from './research-spec.ts'

type Reading={group:string;groupBy:string;field:string;value:number;unit:string}
type Amount={value:number;currency:Economics['currency'];source:number;label:string;field:string}
type RecordCells=Record<string,string>
type Candidate={amount:Amount;check:QuoteCheck}
export type QuoteContext={
  tables:Map<LiveEvidence,ReturnType<typeof readTable>>
  groupBy:string; deviceId:string; costIssue?:string
}
export function deviceIdentity(groupBy:string,group:string){
  const values=group.split(' / ')
  const identity=groupBy.split(' / ').map((field,i)=>[field,values[i]]).sort(([a],[b])=>a<b?-1:a>b?1:0)
  return createHash('sha256').update(JSON.stringify(identity)).digest('hex').slice(0,24)
}
const norm=(s:string)=>s.normalize('NFKC').replace(/\s+/g,'').toLowerCase()
const quoted=/报价|购置价|采购价|新机价|设备价格|单价|售价|quotation|quoted price/i
const withdrawn=/撤销|撤回|作废|更正|纠正|勘误|失效|无效|取消|已过期|不再有效|废止|withdrawn|cancelled|expired|retracted/i
const unconfirmed=/原报价|原价|上(?:一)?(?:次|期|月|轮|年|周|季度)|去年|过往|旧机|旧设备|旧报价|历史|曾用|此前|二手|翻新|租赁|租金|月租|年租|预付|首付|订金|定金|押金|月付|分期|合计|套装|捆绑|起售|预估|预测|预计|预算|参考|目标价|待定|意向|草稿|样机|未生效|已过期|已撤销|已撤回|已作废|[?？~～]/
export const nonCurrentPrice=(field:string)=>/报价|价格|购置价|采购价|新机价|新设备价|采购成本|购置费|单价/.test(field)&&unconfirmed.test(norm(field))
export const equipmentPrice=(field:string)=>{
  const key=norm(field)
  return /报价|价格|单价|售价|采购价|购置价|购置费|采购成本|新机价|新设备价/.test(key)&&
    /设备|机械臂|购置|新机|新购|换新后|更换后|替换后/.test(key)&&
    !/状态|标记|标识|是否|更正|撤销|作废|失效日|生效日|报价日|截止|到期|期限|有效|日期|时间|编号|单号|说明|备注|币种|货币|类型|变动|涨幅|降幅|波动|折扣|变化|维修报价|维护报价|维保报价|保养报价|配件报价|调试报价|安装报价|运费报价/.test(key)
}
const observation=/^(?:(?:统计|记录|观测|采集|采样|监测|测量|运行)?日期|date)$/
const since=/^(?:报价|价格)?(?:生效日(?:期)?|生效时间|有效期自|开始日期|有效自|起始日(?:期)?|validfrom)$/
const until=/^(?:报价|价格)?(?:有效(?:期)?(?:至|截止|截止日|截止日期)?|截止(?:时间|日|日期)?|到期(?:日|日期|时间)|失效(?:日|日期|时间)|截至(?:日期)?|expires|validuntil|expiry)$/
const published=/^(?:报价(?:日(?:期)?|时间)|发布(?:于|日期|时间)|更新(?:于|日期|时间)|quotedate)$/
const status=/^(?:(?:新机|设备|新设备)?(?:报价|价格))?(?:状态|有效性|是否有效|status)$/
const currency=/^(?:(?:新机|设备|新设备)?(?:报价|计价|结算|价格))?(?:币种|货币|货币单位|currency)$/
const kind=/^(?:报价类型|报价性质|价格类型|交易方式|采购方式|新旧程度|设备成色|报价方式)$/
const flag=/^(?:报价|价格)?(?:是否)?(?:已)?(撤销|撤回|取消|更正|作废|过期|失效)(?:状态|标记|标识)?$/
const note=/^(?:报价)?(?:备注|说明|更正说明|更正|附注|note|notes)$/
const negated=(s:string)=>s.replace(/(?:尚未|没有|无需|未|不曾|不予|并非|不)(?:撤销|撤回|作废|更正|失效|取消|过期)/g,'')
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

function day(value:string){
  const m=norm(value).match(/^(20\d\d)[.\-/年](\d\d?)[.\-/月](\d\d?)日?$/)
  if(!m)return
  const date=m[1]+'-'+m[2].padStart(2,'0')+'-'+m[3].padStart(2,'0')
  const t=Date.parse(date)
  if(Number.isFinite(t)&&new Date(t).toISOString().slice(0,10)===date)return date
}
type Verdict={detail:string;reject?:boolean;revoked?:boolean;validTo?:string}
const invalid=(detail:string):Verdict=>({detail,reject:true})
// Domestic price sheets are dated in Beijing time, inclusive of the last
// valid day. An observation date describes the machine, not the quote.
function verify(cells:RecordCells,today:string,v:Pick<Amount,'currency'>):Verdict{
  const dates=new Map<string,string>()
  const entries=Object.entries(cells).map(([field,value])=>[norm(field).replace(/^(?:新机|新设备|设备)(?=报价|价格)/,''),norm(value)] as const)
  for(const [field,value] of entries){
    const action=flag.exec(field)?.[1]
    if(action){
      if(/^(?:否|无|0|false|no|n)$/.test(value)||value==='未'+action)continue
      if(/^(?:是|有|1|true|yes|y)$/.test(value)||value===action||value==='已'+action)
        return {detail:'报价已'+action+'，请先核对最新报价单。',reject:true,revoked:action!=='过期'}
      return invalid('报价的'+action+'标记不明确，请先核实状态。')
    }
    if(nonCurrentPrice(field))continue
    if(status.test(field)||kind.test(field)||note.test(field)){
      if(withdrawn.test(negated(value))||/^(过期|已到期)$/.test(value)){
        if(/过期|到期/.test(value))return invalid('报价已过期。')
        const reason=/更正|纠正|勘误/.test(value)?'更正':/撤销|撤回|withdrawn|retracted/.test(value)?'撤销':/作废/.test(value)?'作废':'失效'
        return {detail:'报价已'+reason+'，请核实新的正式报价。',reject:true,revoked:true}
      }
      if(note.test(field)){
        if(/待确认|待核|仅供参考|未生效|草稿|二手|翻新|租赁|按月|月租/.test(value))
          return invalid('备注显示报价条件不明确，请核实新机成交价。')
        continue
      }
      if(kind.test(field)&&!/^(?:全新|新机|新设备|正式|新购|采购|购买|买断|全款|现款|一次性|单台|单价|正式报价|新机报价|含税|不含税)$/.test(value))
        return invalid('报价类型无法确认为采购新机，请确认是否为二手、租赁或预估金额。')
      if(status.test(field)&&!/^(?:是|有效|有效报价|生效|已生效|已确认|正式|正常|启用|未过期|未撤销|未失效|未作废|active|valid|confirmed)$/.test(value))
        return invalid('报价状态待确认，请提供正式有效的报价。')
    }
  }
  for(const [field,value] of entries){
    if(nonCurrentPrice(field))continue
    if(currency.test(field)){
      const declared=/^(?:人民币|人民币元|元|cny|rmb|¥)$/.test(value)?'元':/^(?:美元|美金|usd|\$)$/.test(value)?'美元':''
      if(declared!==v.currency)return invalid('币种声明与报价单位不符或不明确，请核对币种。')
    }
    const role=until.test(field)?'end':since.test(field)?'start':published.test(field)?'date':''
    if(!role){
      if(/^(?:报价|价格)?(?:有效期|生效日|到期日|截止日|失效日|报价日期)/.test(field))
        return invalid('报价日期或有效期格式不明确，请填写具体的年月日。')
      continue
    }
    const parsed=day(value)
    if(!parsed||dates.has(role)&&dates.get(role)!==parsed)return invalid('报价日期或有效期不明确，请填写唯一的年月日。')
    if(field.includes('失效')&&parsed<=today)return invalid('报价已于 '+parsed+' 失效。')
    dates.set(role,parsed)
  }
  const end=dates.get('end'),start=dates.get('start'),date=dates.get('date')
  if(dates.size&&!today)return invalid('无法核实本次复查日期。')
  if(end&&(start&&start>end||date&&date>end))return invalid('报价起止日期矛盾，请核对原件。')
  if(start&&start>today||date&&date>today)return invalid('报价日期晚于复查日或尚未生效。')
  if(end&&end<today)return invalid('报价已于 '+end+' 到期。')
  if(!end&&date&&(Date.parse(today)-Date.parse(date))/86400000>30)
    return invalid('报价已超过 30 天且未注明有效期，请重新询价。')
  if(end)return {validTo:end,detail:(start?'自 '+start+' 起，':'')+'有效至 '+end+'（北京时间）。'}
  return {detail:(date?'报价日 '+date+'。':'')+'未标明有效期，采购前请核价。'}
}

// Do not read a later reduction from a withdrawn or future baseline. The
// current row is checked separately at the actual investigation time.
export function comparableQuoteHistory(cols:string[],values:string[][],dates:string[],unit:string){
  if(!['元','万元','美元'].includes(unit)||dates.length!==values.length)return false
  const currency=unit==='美元'?'美元':'元'
  for(let i=Math.max(0,values.length-11);i<values.length-1;i++){
    const cells=Object.fromEntries(cols.map((key,j)=>[key,values[i][j]]))
    if(verify(cells,dates[i].length===10?dates[i]:'',{currency}).reject)return false
  }
  return true
}

// A newer quote cannot be selected by the cheapest price or a last-row
// shortcut. A dated internal operating history explicitly orders observations.
function ordered(records:{cells:RecordCells}[],fields:string[]){
  if(records.length<2)return true
  const dates=Object.keys(records[0].cells).filter(f=>observation.test(norm(f)))
  if(dates.length===1){
    const values=records.map(r=>day(r.cells[dates[0]]))
    return values.every((d,i)=>!!d&&(!i||d>values[i-1]!))
  }
  const identity=(cells:RecordCells)=>JSON.stringify(Object.entries(cells).filter(([f])=>
    fields.includes(f)||[since,until,published,status,currency,kind,note,flag].some(t=>t.test(norm(f)))))
  return new Set(records.map(r=>identity(r.cells))).size===1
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
      const item=check(source,label,issue||review.detail,v)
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
    const end=research?.sources.find(s=>s.source===source)?.quote?.asOf.match(/^有效至 (\d{4}-\d\d-\d\d)$/)?.[1]
    if(end)item.validTo=end
    candidates.push({amount:v,check:item})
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
