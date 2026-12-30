import {createHash} from 'node:crypto'
import {measureRows,readTable} from '../../shared/monitor.mjs'
import {projected,replacement,resaleIssue} from '../../shared/equipment-cost.ts'
import {verify} from '../../shared/equipment-quote-terms.ts'
import type {LiveEvidence,LiveRun} from '../../shared/live.ts'
import type {DiscoverySignal as Signal,Economics,EquipmentReview,EquipmentReviewItem} from '../../shared/discovery.ts'
import {equipmentPrice,deviceIdentity,comparableQuoteHistory,type QuoteContext} from './discovery-quotes.ts'

type Table=ReturnType<typeof readTable>
type Metric={label:string;groupBy:string;field:string;value:number;unit:string;recent?:number[]}
type DeviceRows={id:string;group:string;values:string[][];record:number}
type Device=DeviceRows&{
  metrics:Metric[];warnings:string[];dates:string[];observedOn?:string;period?:string
  timingIssue?:string;costIssue?:string;context:QuoteContext;unconfirmedHistory:boolean;invalid:Set<string>
}
type Prepared={groupBy:string;devices:Device[];total:number;invalidRows:number;costReview:boolean}
const digest=(data:unknown)=>createHash('sha256').update(JSON.stringify(data)).digest('hex').slice(0,24)
const fmt=(n:number)=>n.toLocaleString('zh-CN',{maximumFractionDigits:4})
const device=/^(?:设备|机台|机器|机械臂|机组|资产|device|machine|equipment|asset)/i
const time=/^(?:(?:统计|记录|观测|采集|采样|监测|测量|运行)?(?:日期|月份|期间)|统计周期|年月|date|month)$/i
const costWindow=/^(?:现有|原有|新机|新设备|旧机|旧设备|现有设备)?(?:成本|费用|计费|支出|维护费|停机损失)(?:月份|所属月|周期|期间)$|^(?:新机|旧机|新设备|旧设备)月份$/
export const operating=(m:Pick<Metric,'field'|'unit'>)=>!['元','万元','美元'].includes(m.unit)&&
  !projected(m.field)&&!replacement.test(m.field)&&!/报价|采购|损失|支出|金额|费用|赔偿|原因|备注|负责人|说明/.test(m.field)&&
  /停机|停工|宕机|故障|中断|不良|次品|废品|报废|返工|缺陷|不合格|损耗|良品率|合格率|直通率|通过率|节拍|耗时|时延|效率|产量|产出|产能|稼动率|利用率|开动率|吞吐|downtime|outage|defect|scrap|yield|latency|OEE|output|throughput/i.test(m.field)
function invalidReading(m:Metric){
  if(!operating(m))return false
  if(/良品率|合格率|不良率|次品率|报废率|开动率|利用率|稼动率|直通率|通过率|OEE|yield/i.test(m.field)&&m.unit!=='%')return true
  if(!m.unit&&/(停机|时长|时间|中断|节拍|耗时|时延|downtime|latency)$/i.test(m.field))return true
  return [m.value,...m.recent??[]].some(v=>v<0||m.unit==='%'&&v>100)
}
const day=(raw:string)=>{
  const parts=raw.trim().match(/^(20\d\d)[./年-](\d{1,2})(?:[./月-](\d{1,2})日?|月?)$/)
  if(!parts)return ''
  const month=parts[1]+'-'+parts[2].padStart(2,'0')
  const full=month+'-'+(parts[3]??'1').padStart(2,'0')
  const stamp=Date.parse(full)
  if(!Number.isFinite(stamp)||new Date(stamp).toISOString().slice(0,10)!==full)return ''
  return parts[3]?full:month
}
function partition(table:Table){
  const groups=new Map<string,DeviceRows>()
  const keys=new Set<string>()
  let invalidRows=0
  for(const [i,row] of table.rows.entries()){
    const values:string[]=table.groupCols.map((k:number)=>row[k])
    if(values.some(v=>!v||v.length>80||v.includes(' / ')||v.includes(' · '))){invalidRows++;continue}
    const group=values.join(' / ')
    keys.add(group)
    if(!groups.has(group)){
      if(groups.size===12)continue
      const id=deviceIdentity(table.groupBy,group)
      groups.set(group,{group,id,values:[],record:0})
    }
    const bucket=groups.get(group)!
    bucket.values.push(row)
    bucket.record=i+1
  }
  return {groups,total:keys.size,invalidRows}
}

function calendar(rows:DeviceRows,table:Table,today:string){
  const indices=(pattern:RegExp):number[]=>table.cols.flatMap((name:string,i:number)=>pattern.test(name)?[i]:[])
  const d=indices(time),c=indices(costWindow)
  const last=rows.values.at(-1)!
  const dates=d.length===1?rows.values.map(row=>day(row[d[0]])):[]
  const valid=dates.length&&dates.every((date,i)=>date&&date.length===dates[0].length&&date<=today&&(!i||date>dates[i-1]))
  const timingIssue=d.length&&!valid?'观测日期缺失、无效、重复、晚于复查日或顺序不明，请核对原表。':undefined
  const periods=c.map(i=>day(last[i]))
  const unique=new Set(periods)
  const conflict=periods.length&&(unique.size!==1||!periods[0]||periods[0]>today)
  const costIssue=timingIssue||(conflict?'本机费用月份缺失或不一致，请统一新旧设备的计费周期。':undefined)
  return {dates:valid?dates:[],observedOn:valid?dates.at(-1):undefined,period:!conflict?periods[0]:undefined,timingIssue,costIssue}
}

// Measure each device independently. A different machine's missing value or
// currency cannot invalidate, supply, or change an amount on this one.
export function prepareEquipment(doc:LiveEvidence,goal:string,at:string):Prepared|undefined{
  if(doc.excerpt.includes('…\n'))return
  const table=readTable(doc.excerpt)
  const names=table.groupBy.split(' / ')
  if(!table.structured||!names.some((name:string)=>device.test(name)||
    name==='型号'&&/设备|机械|产线|停机|维修|换新|维保/.test(goal+table.cols.join(' '))))return
  const {groups,total,invalidRows}=partition(table)
  if(!total)return
  const costReview=/换新|更新设备|设备更新|替换|购置|更换|采购|报价|残值|新机|旧机|新设备|旧设备|可变现|机械臂价格|设备价格/.test(goal+' '+table.cols.join(' '))
  const tables=new Map([[doc,table]])
  const clock=Date.parse(at||doc.at)
  const today=Number.isFinite(clock)?new Date(clock+8*3600000).toISOString().slice(0,10):''
  const devices=[...groups.values()].map(group=>{
    const {warnings,metrics}=measureRows(table,group.values)
    const info=calendar(group,table,today)
    if(!info.costIssue&&warnings.some((w:string)=>/单位不一致/.test(w)&&/报价|价格|残值|安装|切换|停机损失|维护|维保/.test(w)))
      info.costIssue='本机费用单位与表头或其他记录冲突，请确认币种和计费单位。'
    const context:QuoteContext={tables,groupBy:table.groupBy,deviceId:group.id,costIssue:info.costIssue,
      resaleIssue:resaleIssue(table.cols,group.values.at(-1)!,today,metrics)}
    const invalid=new Set<string>(metrics.filter(invalidReading).map(m=>m.field))
    const unconfirmedHistory=metrics.some(m=>equipmentPrice(m.field)&&m.n>=3&&
      !comparableQuoteHistory(table.cols,group.values,info.dates,m.unit,m.recent??[]))
    return {...group,metrics,warnings,...info,context,unconfirmedHistory,invalid}
  })
  return {groupBy:table.groupBy,devices,total,invalidRows,costReview}
}

// A second reading from another device is not a new sample here. A dated
// snapshot contributes once per device and day, an undated one once per
// distinct set of measurements. A rolling history never borrows snapshots.
export function equipmentHistory(prepared:Prepared,prior:LiveRun[],id:(m:Metric)=>string){
  const series=new Map<string,number[]>()
  const snapshots=new Set<string>()
  const current=new Map<string,Device>()
  const seen=new Set<string>()
  const fingerprint=(group:string,metrics:Metric[],date?:string)=>{
    const fields=metrics.filter(operating)
    const values=(fields.length?fields:metrics).map(m=>[m.field,m.value,m.unit]).sort()
    return digest([group,date||values])
  }
  for(const d of prepared.devices){
    if(d.timingIssue)continue
    if(d.values.length===1){
      current.set(d.group,d)
      seen.add(fingerprint(d.group,d.metrics,d.observedOn))
    }
    for(const m of d.metrics){
      series.set(id(m),m.recent??[])
      if(d.values.length===1)snapshots.add(id(m))
    }
  }
  for(const run of current.size?prior:[]){
    const doc=run.evidence[0]
    if(!doc||doc.excerpt.length>30000||doc.excerpt.includes('…\n'))continue
    const table=readTable(doc.excerpt)
    if(!table.structured||table.groupBy!==prepared.groupBy)continue
    for(const g of partition(table).groups.values()){
      const d=current.get(g.group)
      if(!d||g.values.length!==1)continue
      const {observedOn,timingIssue}=calendar(g,table,d.observedOn||'9999-12-31')
      if(timingIssue||!!d.observedOn!==!!observedOn||d.observedOn&&observedOn&&d.observedOn.length!==observedOn.length)continue
      const {metrics}=measureRows(table,g.values)
      const key=fingerprint(g.group,metrics,observedOn)
      if(seen.has(key))continue
      seen.add(key)
      for(const m of metrics){
        if(invalidReading(m)||!snapshots.has(id(m)))continue
        if(equipmentPrice(m.field)){
          // A distinct snapshot of the machine does not by itself prove a
          // valid quote. Check the saved decision and its observation date.
          const old=run.discovery?.equipmentReview?.items.find(i=>i.id===d.id)?.economics??run.discovery?.economics
          const currency=m.unit==='美元'?'美元':'元'
          const price=m.value*(m.unit==='万元'?10000:1)
          const cells=Object.fromEntries(table.cols.map((f:string,i:number)=>[f,g.values[0][i]]))
          if(!observedOn||observedOn.length!==10||old?.group!==d.group||
            !old.quoteChecks?.some(c=>c.source===1&&c.state==='used'&&c.currency===currency&&c.value===price)||
            verify(cells,observedOn,{currency}).reject)continue
        }
        series.get(id(m))?.unshift(m.value)
      }
    }
  }
  return {series,snapshots}
}

export function evaluateEquipment(prepared:Prepared,signals:Signal[],series:Map<string,number[]>,
    identity:(m:Metric)=>string,calculate:(group:Device)=>Economics):EquipmentReview{
  const support=new Map<string,string>()
  const items=prepared.devices.map((d):EquipmentReviewItem=>{
    const economics=calculate(d)
    const checks=economics.quoteChecks??[]
    const used=checks.find(c=>c.state==='used')
    const quoteState=used?(used.validTo?'dated':'conditional'):checks.some(c=>c.state==='unresolved')?'conflict':
      economics.quoteIssue?'blocked':'missing'
    const quoteKey=used&&digest([d.id,used.currency,used.value])
    const local=signals.filter(s=>s.group===d.group&&s.groupBy===prepared.groupBy)
    const readings=d.metrics.filter(m=>operating(m)&&!d.invalid.has(m.field)).map(m=>{
      const key=identity(m),values=series.get(key)??[],count=values.length
      const signal=local.find(s=>identity({...s,label:s.group+' · '+s.field})===key)
      const ordered=values.toSorted((a,b)=>a-b)
      const baseline=signal?.baseline??(count>=3?(ordered[Math.floor(count/2)]+ordered[Math.floor((count-1)/2)])/2:undefined)
      const label=m.field.replace(/[（(](?:分钟|小时|%|％|秒)[）)]$/,'').replace(/停机(?:分钟|小时|秒)$/,'停机时长')
      const text=label+' '+fmt(m.value)+m.unit+(baseline!=null?'，历史中位数 '+fmt(baseline)+m.unit:'')
      return {signal,count,text,column:[m.field,m.unit]}
    })
    const gaps:string[]=[]
    if(d.invalid.size)gaps.push([...d.invalid].slice(0,3).join('、')+' 的单位或数值范围待核实，已排除这些读数。')
    if(d.costIssue&&(prepared.costReview||d.timingIssue))gaps.push(d.costIssue)
    if(d.context.resaleIssue&&prepared.costReview)gaps.push(d.context.resaleIssue)
    if(d.unconfirmedHistory)gaps.push('历史报价的状态或适用日期无法核实，本轮不推断价格走势。')
    const short=readings.filter(r=>r.count<3)
    if(!readings.length)gaps.push('缺少本机本次停机、质量或产出等实测读数。')
    else if(short.length&&!d.timingIssue)gaps.push(short.slice(0,3).map(r=>r.column[0]).join('、')+' 不足 3 次同口径历史读数，无法建立可靠基线。')
    if(d.warnings.some(w=>/单位不一致/.test(w)))gaps.push('本机存在单位冲突，相应字段已停止比较。')
    if(local.some(s=>s.state==='missing'))gaps.push('缺少与上次异常可比的新读数，尚不能确认恢复。')
    const adverse=readings.filter(r=>r.signal?.state==='adverse')
    const dimensions=[...new Set(adverse.map(r=>r.signal!.dimension))].sort()
    const evidence=[...adverse,...readings.filter(r=>r.signal?.state!=='adverse')].slice(0,4).map(r=>r.text)
    const priceChange=used?.source===1&&local.find(s=>equipmentPrice(s.field)&&
      (s.state==='adverse'||s.state==='opportunity')&&s.value*(s.unit==='万元'?10000:1)===used.value)
    if(priceChange)evidence.push('新机报价 '+fmt(priceChange.value)+priceChange.unit+'，历史中位数 '+fmt(priceChange.baseline)+priceChange.unit)
    if(!d.invalid.size&&d.dates.length>=4&&readings.length&&readings.every(r=>r.count===Math.min(10,d.dates.length-1)))
      support.set(d.id,JSON.stringify([d.dates.slice(-11),readings.map(r=>r.column).sort()]))
    const checksToRun=[
      dimensions.includes('可用性')?'对照检修单排除计划停机':'',
      dimensions.includes('质量')?'复核同批次抽检量和返工记录':'',
      dimensions.includes('效率')?'核对该班次的排产和工时':''
    ].filter(Boolean).join('，')
    const action=d.timingIssue?'按观测日期整理本机记录，核实最新一条。':d.invalid.size?
      '请核对比例和时长的单位，排除负值与超出范围的读数。':dimensions.length?
      (checksToRun||'核查同班次设备日志和检修单')+'。'+(priceChange&&(economics.annualDifference??0)>0?
        '若确认设备是瓶颈，再核实报价期限、旧机残值与维修成本。':''):
      !prepared.costReview?(gaps.length?'补充同一机台的历史实测记录。':'继续按相同口径记录本机数据。'):
      d.costIssue?'统一费用月份与币种后再试算。':
      economics.quoteIssue?'核对本机型号、原报价单与有效期，再更新报价。':
      economics.missing.length?'先补齐本机的'+economics.missing.slice(0,2).join('、')+'。':
      gaps.length?'补充同一机台、同一单位的实测记录。':'核对供应商配置、税费和旧机可兑现残值。'
    return {id:d.id,group:d.group,rows:d.values.length,record:d.record,observedOn:d.observedOn,period:d.period,
      dimensions,evidence,gaps,quoteState,quoteKey,economics,action}
  })
  const omitted=prepared.total-items.length
  const {firstIds,reason}=prioritize(items,support,!!omitted||!!prepared.invalidRows)
  // A default expanded row is not a priority recommendation.
  const picked=new Set(firstIds)
  items.sort((a,b)=>Number(picked.has(b.id))-Number(picked.has(a.id))||a.group.localeCompare(b.group,'zh-CN'))
  return {items,groupBy:prepared.groupBy,costReview:prepared.costReview,focusId:firstIds[0]??items[0].id,firstIds,reason,omitted,
    total:prepared.total,invalidRows:prepared.invalidRows}
}

function prioritize(items:EquipmentReviewItem[],support:Map<string,string>,incomplete:boolean){
  const none=(reason:string)=>({firstIds:[] as string[],reason})
  if(incomplete)return none('本轮未覆盖完整清单，请先补齐分组或拆分表格，不排先后。')
  if(support.size!==items.length||new Set(support.values()).size!==1)
    return none('观测日期、历史样本或指标口径不足以做同期对比，分机核查，不排先后。')
  const multiple=items.filter(item=>item.dimensions.length>=2)
  const candidates=multiple.length?multiple:items.filter(item=>item.dimensions.length)
  if(!candidates.length)return none('同一观测窗口内未见明确的运行偏离，不排先后。')
  if(candidates.length===items.length)return none('各组有同级运行偏离，并列核查，不区分先后。')
  const firstIds=candidates.map(item=>item.id).sort()
  const reason=(multiple.length?'同期至少两类运行指标恶化，':'同期有运行指标恶化，')+
    (firstIds.length>1?firstIds.length+' 组并列优先核查。':'先核查标记的设备。')
  return {firstIds,reason}
}
