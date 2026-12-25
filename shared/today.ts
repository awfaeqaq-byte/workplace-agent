import type {Actor} from './flows.ts'
export type Area='meeting'|'live'|'handoff'|'bridge'|'studio'|'companion'
export const areas:Record<Area,string>={meeting:'会议邀请',live:'主动调查',handoff:'岗位协作',bridge:'企业办理',studio:'执行中心',companion:'个人收件箱'}
export type Attention={id:string;area:Area;title:string;reason:string;href:string;at:string;level:'verify'|'reply'|'info'}
export type NextCheck={title:string;at:string;href:string;kind:'调查'|'复算'|'到期核实';busy:boolean}
export type Snapshot={
  actor:Actor;at:string;focus:Attention[];next:NextCheck[];history:Attention[]
  metrics:{checks:number;silent:number;live:number;tracking:number;tools:number;files:number}
  counts:{waiting:number;working:number};quiet:boolean
}
