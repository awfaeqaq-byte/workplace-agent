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
}
export type CrmPeriod={count:number;total:number;organic:number;clients:number;from:string;through:string}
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
}
export function crmLines(crm:CrmInsight){
  return ['询盘来源　'+crm.source,...crm.fields,...crm.sample.map(s=>s.row+'　'+s.date+'　'+s.topic+'　'+s.id),
    ...crm.projects.flatMap(p=>['项目 '+p.id+'　'+p.reason,'原文 '+p.sources.join('、'),
      ...(p.rows.length?['询盘 '+p.rows.join('、')]:[]),...(p.draft?['内部跟进草稿　'+p.draft]:[])])]
}
