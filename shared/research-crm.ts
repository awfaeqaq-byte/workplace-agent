// Public outbound choices are fixed and independent of imported values.
// No company name, local project number, employee name or free text is used.
export const crmThemes=['工业机器人','冷链仓储','物流配送','工业自动化','储能设备','新能源汽车','精密加工','医疗器械','软件采购','数据中心','建筑工程','节能改造','行业招标'] as const
export const crmHeaders='询盘编号,项目编号,客户编号,客户全称,地区,确认日期,状态,主题,渠道'
export const noticeHeaders='来源,项目编号,主体全称,地区,发布日期,状态,主题'
export type CrmGrant={
  confirmed:true
  source:string
  complete:boolean
  publications:string
  region?:string
}
export type CrmPeriod={count:number;total:number;organic:number;clients:number;from:string;through:string}
export type CrmRegionPeriod=CrmPeriod & {untagged:number}
export type CrmRegion={
  region:string
  previous:CrmRegionPeriod
  current:CrmRegionPeriod
  state:'denominator'|'channel'|'channelUnknown'|'volume'|'concentrated'|'increase'|'other'|'missing'|'hold'
  largestGain?:number
  reason:string
  next:string
}
export type CrmRegional={
  requested?:string
  items:CrmRegion[]
  total:number
  notable:number
}
export type CrmRow={
  row:string
  id:string
  customer:string
  date:string
  region:string
  channel:string
  status:string
  bucket:'current'|'previous'|'duplicate'|'withdrawn'|'outside'|'conflict'|'unknown'|'inactive'|'future'
  sameAs?:string
  issue?:'identity'|'region'
}
export const crmDisposition:Record<CrmRow['bucket'],string>={
  current:'本期计入',previous:'上期计入',duplicate:'合并至',withdrawn:'已撤销或失效',outside:'超出两期',
  conflict:'项目或询盘字段冲突',unknown:'状态未识别',inactive:'未进入确认池',future:'日期在未来'
}
export const crmShare=({count,total}:CrmPeriod)=>total?Number((100*count/total).toFixed(2))+'%':'无分母'
export const crmRegionKey=(s:string)=>s.normalize('NFKC').toLowerCase().replace(/\s+/g,'')
export function regionSummary(item:CrmRegion){
  const {region,previous:a,current:b,state,reason}=item
  if(state==='missing'||state==='hold')return region+' · '+reason
  return region+'占比 '+crmShare(a)+' → '+crmShare(b)+'，项目 '+a.count+' → '+b.count+'。'+reason
}
export type CrmProject={
  id:string
  state:'linked'|'ambiguous'|'blocked'|'unmatched'
  reason:string
  sources:string[]
  rows:string[]
  party?:string
  draft?:string
}
export type CrmInsight={
  source:string; fields:string[]; rows:number; duplicates:number; excluded:number
  sample:{row:string;topic:string;date:string;id:string}[]
  hits:number; focus?:string; current?:CrmPeriod; previous?:CrmPeriod
  trend:'increase'|'denominator'|'channel'|'flat'|'unknown'
  projects:CrmProject[]; withheld:string[]
  complete?:boolean
  completeDate?:string
  batch?:string
  regional?:CrmRegional
  audit?:CrmRow[]
}
export function crmLines(crm:CrmInsight){
  const regional=crm.regional
  return ['询盘来源　'+crm.source,...crm.fields,...crm.sample.map(s=>s.row+'　'+s.date+'　'+s.topic+'　'+s.id),
    ...(regional?['按地区核对　'+(regional.requested?'指定地区':'自动筛查 · 共 '+regional.total+' 个标签，列出 '+regional.items.length+' 个'),
      ...regional.items.flatMap(t=>[regionSummary(t),...[t.previous,t.current].map(v=>
        v.from+' 至 '+v.through+'　该地区 '+v.count+' / '+v.total+'，其他地区 '+(v.total-v.count)+'，客户编号 '+v.clients+'，明确非展会 '+v.organic+'，渠道待核 '+v.untagged),
      '下一步　'+t.next])]:[]),
    ...(crm.audit??[]).map(v=>'[1] '+v.row+'　'+v.id+'　'+v.date+'　'+(v.region||'地区未填')+'　'+crmDisposition[v.bucket]+(v.sameAs??'')+
      (v.issue==='identity'?'　主档待核':v.issue==='region'?'　地区待核':'')),
    ...crm.projects.flatMap(p=>['项目 '+p.id+'　'+p.reason,'原文 '+p.sources.join('、'),
      ...(p.rows.length?['询盘 '+p.rows.join('、')]:[]),...(p.draft?['内部跟进草稿　'+p.draft]:[])])]
}
