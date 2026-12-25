// The full grant is explicit user input. A responsibility, spreadsheet, model
// response or web result cannot enable, renew or widen it.
export type ResearchGrant={
  confirmed:true
  topic:'equipment'|'inventory'|'profit'|'public'
  subject:string
  domains:string[]
  provider:'bing'|'brave'
  budget:number
}
export const topicNames={equipment:'设备与换新',inventory:'库存与交付',profit:'利润与成本',public:'自定公开主题'}
export const providerNames={bing:'必应',brave:'Brave Search'}
export const catalog={
  equipment:{base:'工业设备',terms:['新机报价','设备价格','报价 更正','停机 维护','设备 召回','供货周期']},
  inventory:{base:'供应链',terms:['库存 交付周期','库存 短缺','库存 积压','供应恢复','价格 走势','更正 公告']},
  profit:{base:'制造业',terms:['利润 统计','原材料 价格','需求 订单','成本 下调','修订 数据','价格 走势']},
  public:{base:'',terms:['','公告','更新','更正','撤销','澄清']}
}
export const researchSeconds=35
export type ResearchStep={
  action:'search'|'open'|'follow'|'verify'
  target:string
  reason:string
  outcome:'ok'|'rejected'|'failed'
  detail:string
  source?:number
}
export type ResearchSource={
  source:number
  role:'quote'|'context'|'counter'|'lead'
  line:string
  normalized?:boolean
  reason:string
  quote?:{model:string;value:number;currency:'元'|'美元';asOf:string}
}
export type ResearchReport={
  status:'complete'|'partial'|'blocked'|'quiet'
  summary:string
  topic:ResearchGrant['topic']
  provider:ResearchGrant['provider']
  budget:number
  requests:number
  elapsedMs:number
  steps:ResearchStep[]
  sources:ResearchSource[]
  // Only a current, scoped, unambiguous and unchallenged quote may enter
  // arithmetic. One-based source numbers refer to the actual evidence list.
  pricing?:{source:number;model:string;group:string;groupBy:string;value:number;currency:'元'|'美元'}
  rejected?:string[]
  key?:string
}
