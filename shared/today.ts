import type {Actor} from './flows.ts'

export type ReviewEntry={
  id:string
  area:'live'|'studio'
  title:string
  at:string
  decision:'initial'|'notice'|'quiet'|'due'|'record'
  changed:boolean
  limited:boolean
}
export type ReviewFeed={actor:Actor;entries:ReviewEntry[];more:boolean}
export type BriefTopic='due'|'bidCandidate'|'bidResult'|'bidHold'|'policyDraft'|'policyHold'|'policy'|'crm'|
  'quoteConflict'|'equipment'|'estimate'|'gap'|'signal'|'recovered'|'recheck'|'web'
export type BriefRound=Pick<ReviewEntry,'at'|'decision'|'changed'|'limited'>&{topic?:BriefTopic|null}
export type BriefSubject=Pick<ReviewEntry,'id'|'area'|'title'>&{
  state:'watching'|'busy'|'failed'
  // Newest first. Results from earlier goals and file bindings are counted
  // separately. No detail from a different binding is sent to the browser.
  rounds:BriefRound[]
  prior:number
  capped:boolean
}
export type ReviewBriefing={actor:Actor;at:string;start:string;subjects:BriefSubject[];more:boolean}

export type Area = 'meeting' | 'live' | 'handoff' | 'bridge' | 'studio' | 'companion'
export const areas: Record<Area, string> = {
  meeting:'会议邀请', live:'主动调查', handoff:'岗位协作', bridge:'企业办理', studio:'执行中心', companion:'个人收件箱'
}
export type Attention = {
  id:string; area:Area; title:string; reason:string; href:string; at:string
  level:'verify' | 'reply' | 'info'
  // Only a plain informational change can be cleared with the local read mark.
  // Deadlines, approvals and open cases always require their own resolution.
  readStamp?:string
}
export type NextCheck = {
  title:string; at:string; href:string; kind:'调查'|'复算'|'到期核实'|'个人提醒'; busy:boolean
}
export type ReusableMethod = {id:string; title:string; at:string; versions:number}
export type Snapshot = {
  actor:Actor; at:string; focus:Attention[]; history:Attention[]; next:NextCheck[]
  waiting:Attention[]; running:Attention[]; reuse:ReusableMethod[]; paused?:Attention[]
  metrics:{checks:number; silent:number; live:number; tracking:number; tools:number; files:number}
  counts:{waiting:number; working:number}; quiet:boolean
}
