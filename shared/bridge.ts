import type {ReportRef} from './computer.ts'
export const actionLabels={ticket_note:'追加工单记录',crm_followup:'登记客户跟进'}
export const eventLabels={updated:'资料已更新',accepted:'已受理',blocked:'处理受阻',resolved:'报告已处理',cancelled:'已取消'}
export const statusLabels={preview:'待批准',sending:'提交中',unknown:'待核对',pending:'对方处理中',confirmed:'回执已核实',rejected:'对方拒绝',cancelled:'已作废'}
export type Kind=keyof typeof actionLabels
export type Incoming={event:string;target:string;version:number;state:keyof typeof eventLabels}
export type BusinessAction={id:string;kind:Kind;target:string;message:string;digest:string}
export type ActionView=BusinessAction&{
  job?:string;caseId?:string;rev:number;status:keyof typeof statusLabels;receipt:string;note:string;expires:string;updated:string
  report?:ReportRef
}
// Presentation hints only. Approval still revalidates the destination,
// original job, report and revision in the server-side transaction.
export type BridgeEntry=ActionView&{currentService:boolean;previewReady:boolean;autoCheck?:boolean;checking?:boolean}
export type ReceiptView={
  entry:Omit<BridgeEntry,'digest'>
  service?:string
  origin?:{id:string;paused:boolean}
}
export type BridgeState={
  service?:{name:string;kinds:Kind[]}
  reports:boolean
  jobs:{id:string;goal:string;rev:number;active:boolean;paused:boolean;cases:{id:string;title:string}[]}[]
  keys:{id:string;job:string;target:string;expires:string}[]
  inbox:(Incoming&{job:string;at:string;processed:boolean})[]
  outbox:BridgeEntry[]
  audit:{at:string;detail:string;ref:string}[]
  issued?:{secret:string;id:string}
}
export const objectName=/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/
export function redact(raw:string){
  return raw.trim()
    .replace(/https?:\/\/[^\s，。]+/giu,'[网址已隐去]')
    .replace(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi,'[邮箱已隐去]')
    .replace(/(?:\+?86[- ]?)?1[3-9]\d(?:[- ]?\d){8}|\d{7,}[Xx]?/g,'[号码已隐去]')
}
