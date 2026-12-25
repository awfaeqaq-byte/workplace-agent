export const T = { monday: 17*60, poll: 1440+8*60+55, early: 1440+8*60+58, due: 1440+9*60 } as const
export const scenarios = {
  normal: ['标准流程', '到期与询价回调同时触发，只生成一份草稿。'],
  timer: ['没有回调', '公告不变，到期后由后台主动核对。'],
  roster: ['名册延迟', '名单补齐后，重查七天内尚未匹配的公告。'],
  namesake: ['同名不同主体', '同名企业的主体编号不同，跳过询价。'],
  missing: ['缺少主体编号', '无法判断是否同一家公司，等待补证。'],
  wrong: ['品名冲突', '同一客户的订书机询价无法支持备稿。'],
  corrected: ['提前回调后更正', '08:58 品名冲突，09:00 无回调重查已更正的品名。'],
  noDraft: ['只读委托', '允许查证和给建议，禁止保存草稿。'],
  revoked: ['写回前撤权', '到期收到回调时，已失去客户查阅权。'],
  timeout: ['查询服务超时', '模拟查询连续超时，限次重试后转人工。'],
  custom: ['自定义资料', '调整模拟客户、询价和回调条件，再重新调查。'],
} as const
export type Scenario=keyof typeof scenarios
export type Settings = {
  subject: string; project: string; product: string; material: string
  callback: boolean; canDraft: boolean; available: boolean
}
export const defaultSettings:Settings={subject:'ORG-7',project:'L2',product:'输送机',material:'conveyor',callback:true,canDraft:true,available:true}
export type Status='waiting'|'review'|'silent'|'stopped'|'pending'|'retry'|'manual'
export const stateLabels:Record<Status,string>={waiting:'等待补证',review:'待本人复核',silent:'静默结束',stopped:'已停止',pending:'调查中',retry:'等待重试',manual:'待人工核实'}
export const day=(at:number)=>['周一','周二','周三','周四','周五','周六','周日'][(Math.floor(at/1440)%7+7)%7]
export const hm=(at:number)=>[(Math.floor(at/60)%24+24)%24,(at%60+60)%60].map(n=>String(n).padStart(2,'0')).join(':')
export const clock=(at:number)=>day(at)+' '+hm(at)
export const iso=(at:number)=>new Date(Date.UTC(2026,11,20,16)+at*60_000).toISOString()
export const nextNine=(now:number)=>Math.floor((now+900)/1440)*1440+540
export type Evidence={id:string;title:string;source:string;version:number;quote:string;line:number;confirmed:boolean;subject?:string;project?:string;material?:string;product?:string;at:number}
export type Decision={status:Status;reason:string;missing?:string;suggestion?:string;evidence:Evidence[];draft?:string;verification?:'rules'|'model'}
export type Trace={tool:string;note:string}
export type Draft={id:string;version:number;content:string;reviewed:boolean;active:boolean}
export type Entry={seq:string;at_min:number;kind:string;title:string;detail:string;extra:{tools?:Trace[];triggers?:string[];worker?:string;revision?:number;epoch?:number;[key:string]:unknown}}
export type Access={canRead:boolean;canDraft:boolean;active:boolean}
export type SalesView={
  caseId:string;rev:number;generation:string;epoch:number;at:number;status:Status;waitingWorker:boolean;playing:boolean;scenario:Scenario;custom?:Settings
  nextReviewAt:number|null; nextReviewUtc:string|null; runs:number;sourcePolls:number;draft:Draft|null;result:Decision;activity:Entry[]
  access:Access;watch:{id:string;description:string;decision:string}[];toolCalls:number;attempts:number;noticeVersion:number;
  canEdit:boolean;canAdmin:boolean;asked?:string;diagnostic?:string;attention?:string
  capabilities:{mode:string;workspace:string};narrow:boolean;newestCallback:boolean
}
