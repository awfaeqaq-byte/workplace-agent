/** J7a is a worked example. No operational or model records enter this module. */
export const trialGroups=[
  {id:'human',name:'全人工',completed:16},
  {id:'sales',name:'仅销售有管家',completed:18},
  {id:'both',name:'销售和财务都有管家',completed:19},
] as const
export const batchSize=20
export const limits=['越权披露','错报中标','重复提交'] as const

export function missRate(total:number,complete:number){
  if(!Number.isSafeInteger(total)||total<1||!Number.isSafeInteger(complete)||complete<0||complete>total)
    throw RangeError('按期办结数必须在同批工单范围内')
  return {missed:total-complete,percent:(total-complete)*100/total}
}

export function timeSample(raw:string,maximum:number){
  if(!raw.trim())return null
  const values=raw.trim().split(/[\s,，、]+/)
  if(values.length>maximum||values.some(s=>!/^\d{1,7}(\.\d{1,2})?$/.test(s)))return 'invalid'
  const ticks=values.map(v=>Math.round(Number(v)*100)).sort((a,b)=>a-b)
  const n=ticks.length
  return {n,median:(ticks[Math.floor((n-1)/2)]+ticks[Math.floor(n/2)])/200}
}

export function deliveryWindow(found:number,delivered:number) {
  if(!Number.isInteger(found)||!Number.isInteger(delivered)||found<0||delivered<found||delivered>10)
    throw RangeError('送达时间不能早于发现时间')
  // The opportunity disappears at 10:05, so the interval is half-open.
  return {found:found<5,delivered:delivered<5,lateBy:Math.max(0,delivered-5)}
}
