import type {Run} from '../shared/kernel.ts'

const operations=['合计','平均值','最小值','最大值','记录数'] as const
type Reading={label:string;value:number}
export type Series={metric:string;points:Reading[]}
export type Difference={label:string;now?:number;before?:number;delta?:number}
export type Compared={metric:string;rows:Difference[];matched:number;unchanged:number}

// Compare the grouped table contract only. Free-form answers, user-generated
// nested code results, ambiguous units and duplicate groups are left verbatim.
export function grouped(raw?:string):Series|undefined {
  if(!raw)return
  let rows:unknown
  try{rows=JSON.parse(raw)}catch{return}
  if(!Array.isArray(rows)||!rows.length||rows.length>150)return
  const first=rows[0]
  if(!first||typeof first!=='object')return
  const metric=operations.find(k=>Object.hasOwn(first,k))
  if(!metric)return
  const names=new Set<string>()
  const points:Reading[]=[]
  const fields=Object.keys(first).sort()
  if(fields.some(k=>!['组',metric,'记录数'].includes(k)))return
  for(const row of rows){
    if(!row||typeof row!=='object'||Array.isArray(row))return
    const keys=Object.keys(row).sort()
    if(keys.length!==fields.length||keys.some((key,i)=>key!==fields[i]))return
    const label=row['组'],value=row[metric]
    if(typeof label!=='string'||!label.trim()||label.length>180||names.has(label))return
    if(!Number.isFinite(value)||Math.abs(value)>Number.MAX_SAFE_INTEGER)return
    if('记录数' in row&&(!Number.isSafeInteger(row['记录数'])||row['记录数']<0))return
    names.add(label)
    points.push({label,value})
  }
  return {metric,points}
}

// No matching row is not evidence of a zero. Retain unique names and let
// the reader decide whether two input files cover comparable periods.
export function compareSeries(now:Series,previous:Series):Compared|undefined{
  if(now.metric!==previous.metric)return
  const before=new Map(previous.points.map(p=>[p.label,p.value]))
  const rows:Difference[]=[]
  let matched=0,unchanged=0
  for(const p of now.points){
    const last=before.get(p.label)
    if(last===undefined)rows.push({label:p.label,now:p.value})
    else{
      const delta=Number((p.value-last).toPrecision(12))
      rows.push({label:p.label,now:p.value,before:last,delta})
      matched++
      if(delta===0)unchanged++
      before.delete(p.label)
    }
  }
  for(const [label,value] of before)rows.push({label,before:value})
  return {metric:now.metric,rows,matched,unchanged}
}

export function compareRuns(current:Run,previous?:Run):Compared|undefined {
  if(!previous||!current.previousTrial||current.previousTrial.id!==previous.id||
    previous.started!==current.previousTrial.at||current.id===previous.id||
    !current.code||previous.code!==current.code||current.dataVersion===previous.dataVersion||
    !current.dataVersion||!previous.dataVersion||
    JSON.stringify(current.columns)!==JSON.stringify(previous.columns)||
    [previous,current].some(r=>r.issue||r.mode==='skill'||r.status!=='done'||r.summaryOnly))return
  const now=grouped(current.computed),last=grouped(previous.computed)
  return now&&last?compareSeries(now,last):undefined
}
