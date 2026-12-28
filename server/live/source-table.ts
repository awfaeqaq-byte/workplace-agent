import {measure,readTable} from '../../shared/monitor.mjs'
import {sensitive} from '../chat/content.ts'

// A successful HTTP status can still carry an API failure envelope. Do not
// quote provider error text or turn its numeric error code into a measurement.
export function sourceJSON(value:unknown){
  if(!value||typeof value!=='object'||!Object.keys(value).length)throw Error('接口没有返回可读记录。')
  if(Array.isArray(value))return value
  const row=value as Record<string,unknown>
  if(row.success===false||row.ok===false||/^(?:error|fail|failed|failure)$/i.test(String(row.status))||row.error&&(
    Number(row.code)>=400||Number(row.status)>=400||Object.keys(row).every(k=>['error','message','code','status'].includes(k))
  ))throw Error('接口明确返回失败，未采用其中的数值。')
  if(Object.hasOwn(row,'data')&&row.data==null)throw Error('接口没有返回可读记录。')
  // The portable calculator reads the first array of an object. Select the
  // explicit table before serialization, so a warnings list never wins by
  // property order. Only retain the records used for the calculation.
  if(row.data&&typeof row.data==='object')return row.data
  const lists=Object.entries(row).filter(([,v])=>Array.isArray(v))
  const named=lists.filter(([k])=>/^(?:rows|records|items)$/i.test(k))
  if(named.length===1)return named[0][1]
  if(lists.length>1)throw Error('接口包含多张表，无法确定监测对象。请指定一张数据表。')
  if(lists.length&&/^(?:errors?|warnings?|messages?|meta)$/i.test(lists[0][0]))throw Error('接口没有返回可读记录。')
  return value
}

const observation=/^(?:采样时间|采样日期|观测时间|观测日期|数据时间|时间戳|日期|timestamp|sampled_at|observed_at|date)$/i
type Table=ReturnType<typeof readTable>
function latestByGroup(table:Table,column:number){
  const samples=new Map<string,string>()
  for(const row of table.rows){
    const group=JSON.stringify(table.groupCols.map((index:number)=>row[index]))
    samples.set(group,row[column])
  }
  return samples
}
function observed(raw:string){
  // A date and an instant are different precisions. Do not infer a timezone,
  // interpret locale-dependent dates, or impose a fixed shelf life on reports.
  if(!/^\d{4}-\d\d-\d\d(?:T\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d))?$/.test(raw))return
  const date=raw.slice(0,10),day=Date.parse(date),time=Date.parse(raw)
  if(!Number.isFinite(time)||!Number.isFinite(day)||new Date(day).toISOString().slice(0,10)!==date)return
  return {dayOnly:raw.length===10,time}
}
function checkOrder(current:Table,previous:string[]){
  const cols=current.cols.filter((name:string)=>observation.test(name))
  if(cols.length>1)return
  const pending=latestByGroup(current,current.cols.indexOf(cols[0]))
  for(const text of previous){
    const prior=readTable(text)
    if(!prior.structured||prior.groupBy!==current.groupBy)break
    const names=prior.cols.filter((name:string)=>observation.test(name))
    if(names.length!==1||cols.length&&cols[0]!==names[0])break
    const name=names[0]
    for(const [group,sample] of latestByGroup(prior,prior.cols.indexOf(name))){
      if(!pending.has(group))continue
      const old=observed(sample),fresh=observed(pending.get(group)??'')
      pending.delete(group)
      if(!old)continue
      if(!fresh)throw Error('字段 '+name+' 缺失或无法识别，无法判断最新采样。')
      if(old.dayOnly===fresh.dayOnly&&fresh.time<old.time)
        throw Error('字段 '+name+' 早于上次同组读数，未采用这份旧数据。')
    }
    if(!pending.size)break
  }
}

export function jsonType(raw:string,mime:string,direct:boolean){
  return mime.endsWith('/json')||mime.endsWith('+json')||(!mime&&/^[{[]/.test(raw))||
    (direct&&mime==='text/plain'&&/^(?:\{\s*["}]|\[\s*[[\]{}])/.test(raw))
}

// Direct data feeds must survive intact for the same calculator used offline.
// Keyword-ranked prose excerpts can drop the final row or split quoted fields.
export function isTable(body:string,mime:string,previous:string[]){
  const declared=['text/csv','text/tab-separated-values'].includes(mime)
  const json=jsonType(body,mime,true)
  if(!declared&&!json){
    if(mime&&mime!=='text/plain')return false
    if(!body.includes('\n'))return false
    // Plain prose can have a comma in every sentence. Require actual numeric
    // fields before treating it as a table. A bounded sample can identify an
    // oversized feed, but only the complete input below can become evidence.
    const end=body.length>30_000?body.lastIndexOf('\n',30_000):body.length
    if(end<1||!measure(body.slice(0,end)).fields.length)return false
  }
  const table=readTable(body)
  if(!table.structured){
    if(!declared&&!json)return false
    throw Error(table.warnings[0]??(json?'接口没有返回可读记录。':'表格没有可核对的数据行。'))
  }
  if(sensitive(body))throw Error('表格含受限内容。')
  const values=table.cols.flatMap((name:string,i:number)=>table.groupCols.includes(i)||observation.test(name)?[]:[i])
  if(!table.cols.length||values.length&&!table.rows.some((row:string[])=>values.some((i:number)=>row[i])))
    throw Error('表格缺少可核对的数据，未将空白视为零。')
  if(previous.length&&previous[0]!==body)checkOrder(table,previous)
  return true
}
