// Browser-only proposal. No network, storage, FX, purchasing, or cost model.
// The final table must survive the same scanner and quote review as inspection.
import {measureRows,readTable} from './monitor.mjs'
import {readTable as readDelimited} from './computer-table.ts'
import {checkSpecs,type SpecReading} from './equipment-spec.ts'
import {amount,charge,hourly} from './equipment-cost.ts'
import {currencyOf,day,equipmentPrice,mergedPrefix,mergedSource,nonCurrentPrice,norm,observation,ordered,quoteId,quoteRole,verify} from './equipment-quote-terms.ts'

type Table=ReturnType<typeof readTable>&{cols:string[];rows:string[][];groupCols:number[]}
type Cells=Record<string,string>
type Machine={group:string;record:number;rows:string[][];cells:Cells}
type Currency='元'|'美元'
export type OfferRow={
  source:number;group:string;price:string;priceField:string;id?:string
  state:'ready'|'rejected'|'conflict'|'unmatched'|'existing'
  record?:number;prior?:string;reason:string;fill?:string
}
export type Proposal={
  count:number;missing:string[];items:OfferRow[];keys:string[];field:string
  csv?:string;error?:string
}
const device=/^(?:设备|机器|机台|机械臂|机组|资产|型号|device|machine|equipment|asset)/i
const idField=/^(?:报价(?:单)?(?:号|编号|id)|quote[_-]?id)$/
const supplier=/^(?:供应商|报价方|供货商|厂商|供应方|vendor|supplier)(?:全称|名称)?$/
const spec=/^(?:(?:额定|最大|有效|末端)?负载|承载能力|(?:最大)?(?:臂展|工作半径)|重复定位精度)(?:[(/]|$)/
const priceName=/^(?:(?:新机|新设备|设备|机械臂|新机械臂)(?:报价|单价|售价|价格|购置价|采购价|价|购置费)|购置价|购置费)(?:\((元|万元|美元)\)|\/(元|万元|美元)|(万元|美元))?$/
const issue=(message:string):never=>{throw Error(message)}
const cells=(cols:string[],row:string[]):Cells=>Object.fromEntries(cols.map((name,i)=>[name,row[i]]))
const unit=(field:string)=>priceName.exec(norm(field))?.slice(1).find(Boolean)
const csvCell=(v:string)=>/[",\r\n\t]/.test(v)?'"'+v.replaceAll('"','""')+'"':v
const csv=(lines:string[][])=>lines.map(row=>row.map(csvCell).join(',')).join('\n')
const roles=(table:Table,role:ReturnType<typeof quoteRole>)=>table.cols.filter((f:string)=>quoteRole(f)===role)

function parse(raw:string,label:string,max:number):Table{
  const text=raw.trim().replace(/\r\n?/g,'\n')
  if(!text||text.length>30000)issue(label+'需为 1 到 30,000 字。')
  if(text.includes('…\n'))issue(label+'含截断标记，请核对完整原表。')
  const table=readTable(text) as Table
  if(!table.structured||!table.rows.length||table.cols.length<2)issue(label+'需有首行表头和完整数据行。')
  if(table.rows.length>max)issue(label+'一次最多 '+max+' 条，请拆分后核对。')
  if(text.startsWith('[')||text.startsWith('{')){
    let data:unknown
    try{data=JSON.parse(text)}catch{issue(label+' JSON 格式有误。')}
    if(!Array.isArray(data)||data.length!==table.rows.length||
      data.some(obj=>!obj||typeof obj!=='object'||Array.isArray(obj)||Object.keys(obj).length!==table.cols.length||
        Object.values(obj).some(x=>x!==null&&typeof x!=='string'&&typeof x!=='number'))||
      [...text.matchAll(/"(?:[^"\\]|\\.)*"\s*:/g)].length!==table.rows.length*table.cols.length)
      issue(label+'请提供同列、无重复字段的 JSON 对象数组，或使用 CSV。')
  }else{
    const first=text.split('\n',1)[0]
    const {headers,rows}=readDelimited(text,first.includes('\t')?'\t':first.includes(',')?',':'，')
    if(JSON.stringify([headers,rows])!==JSON.stringify([table.cols,table.rows]))
      issue(label+'表头、引号或空行可能引起错列，请先核对。')
  }
  if(new Set(table.cols.map(norm)).size!==table.cols.length||table.cols.some((s:string)=>s.trim()!==s||/[\t\n]|^(?:__proto__|constructor|prototype)$/.test(s)))
    issue(label+'包含重名或不规范列名。')
  if([table.cols,...table.rows].some((row:string[])=>row.some(v=>/[\p{Cf}\p{Cc}]/u.test(v)||
    /^[=+\-@＝＋－＠]/.test(v)&&!/^(?:-{1,2}|[+-](?:\d+(?:\.\d+)?|\.\d+)%?)$/.test(v))))
    issue(label+'含控制符、多行或疑似公式，请先改为单行普通文本。')
  return table
}

export function equipmentKeys(raw:string):string[]{
  if(!raw||raw.length>30000)return []
  const {groupBy,structured}=readTable(raw)
  const fields:string[]=structured?groupBy.split(' / '):[]
  return fields.some(f=>device.test(f))?fields:[]
}

function machines(base:Table,keys:string[]){
  const unknown=base.cols.find((f:string)=>!keys.includes(f)&&/^(?:设备|机台|机器|资产|生产线|产线|机组|机械臂)?(?:序列号|序号|识别码|唯一编号|识别号|编码|工位|工厂|厂区|serial(?:number)?|sn)$/.test(norm(f)))
  if(unknown)issue('「'+unknown+'」可能区分不同设备，请先将两表中的设备唯一标识明确为「设备编号」等分组列。')
  const groups=new Map<string,Machine>()
  for(const [i,row] of base.rows.entries()){
    const values=keys.map(k=>row[base.cols.indexOf(k)])
    if(values.some(s=>!s||s.length>80||s.includes(' / ')||s.includes(' · ')))issue('台账第 '+(i+1)+' 条的设备标识缺失或不完整，请先核对。')
    const group=values.join(' / ')
    const rows=groups.get(group)?.rows??[]
    rows.push(row)
    groups.set(group,{rows,group,record:i+1,cells:cells(base.cols,row)})
  }
  if(groups.size>12)issue('台账超过 12 组，分批核对可避免试查漏掉设备。')
  return groups
}

function priceField(table:Table,optional:boolean){
  const current=table.cols.filter((f:string)=>equipmentPrice(f)&&!nonCurrentPrice(f))
  const ambiguous=table.cols.some((f:string)=>!nonCurrentPrice(f)&&!quoteRole(f)&&!idField.test(norm(f))&&!supplier.test(norm(f))&&
    !f.startsWith(mergedPrefix)&&!current.includes(f)&&/单价|报价|购置价|采购价|新机价|售价/.test(norm(f)))
  if(ambiguous||current.length>1||current.length===1&&!priceName.test(norm(current[0]))||!optional&&!current.length)
    issue((optional?'台账':'报价表')+'请明确唯一的设备采购单价列，如「新机报价(元)」。不采用历史、预估或合计价。')
  return current[0]??'新机报价'
}

function timing(base:Table,m:Machine,today:string){
  const dates=base.cols.filter((f:string)=>observation.test(norm(f)))
  if(!dates.length&&m.rows.length===1)return
  const latest=dates.length===1?day(m.cells[dates[0]]):undefined
  if(!latest||latest>today||!ordered(m.rows.map(row=>({cells:cells(base.cols,row)})),[]))
    issue('缺少唯一的当前记录。请用「日期」按天从早到晚排列，同一设备每天仅一条，日期不晚于今天。')
}

function quotedAmount(table:Table,field:string,metrics:SpecReading[],values:Cells){
  const reading=metrics.find(m=>m.field===field)
  if(!reading||reading.value<=0)return issue('报价金额须为正数，表头和单元格的单位需一致。')
  const declared=roles(table,'currency')
  const denomination=reading.unit||(declared.length===1&&currencyOf(values[declared[0]]))
  if(!denomination||!['元','万元','美元'].includes(denomination))return issue('金额缺少明确币种或计价单位，仅支持元、万元和美元。')
  const cents=reading.value*(denomination==='万元'?1000000:100)
  if(cents<1||!Number.isSafeInteger(Math.round(cents))||Math.abs(cents-Math.round(cents))>0.0001)
    return issue('金额过大或精度超过分，请核对原件。')
  const currency:Currency=denomination==='美元'?'美元':'元'
  return {value:Math.round(cents)/100,currency}
}

function costCurrency(base:Table,m:Machine,target:string,currency:Currency){
  const declared=unit(target)
  if(declared&&(declared==='美元'?'美元':'元')!==currency)issue('台账报价列与供应商币种不同，不换算汇率。')
  const metrics=measureRows(base,m.rows).metrics as SpecReading[]
  for(const [field,value] of Object.entries(m.cells)){
    if(!value)continue
    const role=charge(field)
    const rate=hourly.test(field)&&/停机|停产|停工/.test(field)&&/损失/.test(field)
    if(!rate&&(!role||role==='price'))continue
    const metric=metrics.find(v=>v.field===field)
    const cost=metric&&amount(metric,1,rate)
    if(!cost)issue('本机「'+field+'」金额、币种或周期不明确，请核对计价单位。')
    else if(cost.currency!==currency)issue('报价与本机「'+field+'」币种不同，不换算汇率。')
  }
  return metrics
}

// Copy only the verified fields. Never copy a supplier name, contact, note or
// raw row into the outgoing draft. A prior non-empty cell is never replaced.
function changes(base:Table,m:Machine,target:string,values:Cells,item:OfferRow,value:number,currency:Currency){
  const declared=unit(target)
  const add:Cells={[target]:declared==='万元'?String(value/10000):declared?String(value):value+currency,
    [mergedSource]:'报价表第 '+item.source+' 条'+(item.id?' · '+item.id:''),
    [mergedPrefix+'币种']:currency}
  const terms=new Map<string,string>()
  for(const [field,x] of Object.entries(values)){
    const role=quoteRole(field)
    if(!role||role==='note'||role==='flag')continue
    const key=role==='end'&&field.includes('失效')?'失效日':role
    const name={start:'报价生效日',end:'报价有效至',date:'报价日期',status:'报价状态',currency:'币种',kind:'报价类型'}[role]
    const normalized=role==='currency'?currency:['start','date','end'].includes(role)?day(x)!:norm(x)
    terms.set(key,normalized)
    add[mergedPrefix+(key==='失效日'?'报价失效日':name)]=normalized
  }
  for(const field of base.cols as string[]){
    if(field.startsWith(mergedPrefix)&&m.cells[field])issue('当前行已有合并依据，请先核对原始记录。')
    if(idField.test(norm(field))&&m.cells[field]&&m.cells[field]!==item.id)
      issue('台账已有不同的报价单号，请核对同一份单据后再补价。')
    if(supplier.test(norm(field))&&m.cells[field]&&!Object.entries(values).some(([f,x])=>supplier.test(norm(f))&&x===m.cells[field]))
      issue('无法确认台账原有供应商与这份报价一致，请先核实供方。')
    const role=quoteRole(field)
    if(!role||role==='note'||role==='flag')continue
    const key=role==='end'&&field.includes('失效')?'失效日':role
    const incoming=role==='currency'?currency:terms.get(key)
    const prior=m.cells[field]
    if(!prior&&incoming)add[field]=incoming
    if(prior&&role!=='currency'&&(!incoming||incoming!==(/^(?:start|end|date)$/.test(role)?day(prior):norm(prior))))
      issue('与台账原有「'+field+'」不一致，请先核对，未覆盖。')
  }
  return add
}

function evaluate(base:Table,m:Machine,target:string,offers:Table,row:string[],values:Cells,item:OfferRow,today:string){
  timing(base,m,today)
  const external=measureRows(offers,[row]).metrics as SpecReading[]
  // Check revocations even on an otherwise empty or malformed quotation.
  const terms=verify(values,today,{currency:'元'})
  if(terms.revoked)issue(terms.detail)
  const price=quotedAmount(offers,item.priceField,external,values)
  const check=verify(values,today,price)
  if(check.reject)issue(check.detail)
  if(!roles(offers,'date').length&&!roles(offers,'end').length)issue('请补充明确的报价日期或有效期限，不能用设备记录日期推算。')
  for(const [f,x] of Object.entries(values)){
    if(!x||offers.groupCols.includes(offers.cols.indexOf(f))||f===item.priceField||supplier.test(norm(f))||idField.test(norm(f))||spec.test(norm(f)))continue
    if(!quoteRole(f)||quoteRole(f)==='note')issue('「'+f+'」可能影响报价条件，请核对后提供独立的设备单价与有效期。')
  }
  if(item.id&&!quoteId.test(item.id))issue('报价单号仅支持 45 位以内的数字、英文字母、点、短横和下划线。')
  const local=costCurrency(base,m,target,price.currency)
  const mismatch=checkSpecs(local,external,JSON.stringify(base.cols))
  if(mismatch)issue(mismatch.replace('公开资料','报价表'))
  const patch=changes(base,m,target,values,item,price.value,price.currency)
  const final={...m.cells,...patch}
  const verification=verify(final,today,price)
  if(verification.reject)issue(verification.detail)
  const cols=base.cols.includes(target)?base.cols:[...base.cols,target]
  const before=m.rows.slice(0,-1).map(r=>cols.map((_:string,j:number)=>r[j]??''))
  const metrics=measureRows({...base,cols},[...before,cols.map((name:string)=>final[name])]).metrics as SpecReading[]
  const result=metrics.find(v=>v.field===target)
  if(!result||!['元','万元','美元'].includes(result.unit)||Math.abs(result.value*(result.unit==='万元'?10000:1)-price.value)>.00001)
    issue('试查无法按本机历史单位读取新价格，请核对台账和报价的计价单位。')
  item.fill=patch[target]
  item.reason=check.detail
  return patch
}

export function mergeQuotes(ledger:string,raw:string,today:string,excluded:ReadonlySet<number>=new Set()):Proposal{
  const result:Proposal={count:0,items:[],missing:[],keys:[],field:''}
  try{
    if(!day(today)||day(today)!==today)issue('复核日期不明确，请检查本机时间。')
    const base=parse(ledger,'台账',1000),keys=equipmentKeys(ledger)
    if(!keys.length)issue('请在台账中加入设备编号、机台或设备型号。')
    result.keys=keys
    const groups=machines(base,keys)
    const offers=parse(raw,'报价表',120)
    const target=priceField(base,true),source=priceField(offers,false)
    result.field=target
    const idFields=offers.cols.filter((f:string)=>idField.test(norm(f)))
    if(idFields.length>1)issue('报价单号有多个字段，请保留唯一依据。')
    const absent=keys.filter(f=>!offers.cols.includes(f))
    const added=offers.groupCols.map((i:number)=>offers.cols[i]).filter((f:string)=>!keys.includes(f))
    const candidates=new Map<string,OfferRow[]>(),patches=new Map<number,Cells>()
    for(const [i,row] of offers.rows.entries()){
      const values=cells(offers.cols,row)
      const parts=keys.map(f=>values[f]??'')
      const group=parts.map(v=>v||'未提供').join(' / ')
      const item:OfferRow={source:i+1,group,price:values[source],priceField:source,id:values[idFields[0]],state:'unmatched',reason:''}
      result.items.push(item)
      const m=groups.get(group)
      if(absent.length||added.length||parts.some(v=>!v||v.includes(' / ')||v.includes(' · '))||!m){
        item.reason=absent.length?'报价表缺少「'+absent.join('、')+'」，无法确认同名设备。':
          added.length?'台账缺少「'+added.join('、')+'」，不能忽略额外标识。':'未匹配，请逐项核对完整标识，含大小写和前导零。'
        continue
      }
      const list=candidates.get(group)??[]
      list.push(item)
      candidates.set(group,list)
      item.record=m.record
      item.prior=m.cells[target]??''
      try{
        const patch=evaluate(base,m,target,offers,row,values,item,today)
        patches.set(item.source,patch)
        item.state='ready'
      }catch(e){item.state='rejected';item.reason=(e as Error).message}
      if(item.prior){
        item.reason='台账已有报价，保留原值。供方报价 · '+item.reason
        item.state='existing'
      }
    }
    const updates=new Map<number,Cells>(),cols=[...base.cols] as string[]
    for(const [group,m] of groups){
      const options=candidates.get(group)
      if(!options){
        if(!m.cells[target])result.missing.push(group)
        continue
      }
      for(const item of options){
        if(item.state!=='ready')continue
        if(options.some(o=>o!==item&&!(o.state==='rejected'&&/过期|到期|超过 30 天/.test(o.reason)&&o.id&&item.id&&o.id!==item.id))){
          item.state='conflict'
          item.reason='同机存在多份报价或状态冲突，请核实后仅保留一份有效单据。'
          continue
        }
        if(excluded.has(item.source))continue
        const patch=patches.get(item.source)!
        for(const f of Object.keys(patch))if(!cols.includes(f))cols.push(f)
        updates.set(m.record,patch)
      }
    }
    if(!updates.size)return result
    if(cols.length>60)issue('补入后超过 60 列，请先精简台账。')
    const rows=base.rows.map((r:string[],i:number)=>cols.map((name,j)=>updates.get(i+1)?.[name]??r[j]??''))
    const text=csv([cols,...rows])
    if(text.length>30000)issue('补入后超过 30,000 字，请先分批。')
    const checked=readTable(text)
    if(JSON.stringify([cols,rows])!==JSON.stringify([checked.cols,checked.rows]))issue('合并后表格不能完整复读，请先核对表头和分隔符。')
    result.csv=text
    result.count=updates.size
  }catch(e){result.error=e instanceof Error?e.message:'表格无法读取，请核对原件。'}
  return result
}
