import type {Actor} from './flows.ts'
import type {LiveJob} from './live.ts'
import type {DecisionCard} from './agency.ts'
import type {HandoffStatus} from './handoff.ts'
import {meetingClaim} from './meeting-minutes.ts'

// Only a plain, previously inspected duty can serve as a source. Specialised
// workflows have their own local-only data contracts and approval boundaries.
export function agencySource(job:LiveJob){
  return !job.bindingLost && !job.feed && !job.bid && !job.crm && !job.policy && !job.research
    && !job.urls.length && !job.query && (!!job.workFile!==!!job.notes) && !meetingClaim(job.notes,job.id)
}

export type AgencyProfile={profile:string;title:string}
export type AgencyPresentation={pin:string;labels:string[]}
export type AgencySourceChoice={job:string;revision:number;title:string}
export type AttentionKind='review'|'decision'|'resume'
export type AttentionSummary={day:string;activeMs:number;byKind:Record<AttentionKind,number>;tasks:number}
export type AgencyStart={
  op:'start';id:string;job:string;revision:number;profile:string;goal:string;dueAt:string;
  recipient?:Actor;updates:boolean;measure:boolean;confirmed:true;presentationPin?:string
}
type Stamp={id:string;rev:number}
export type RuleChange={mode:'replace';text:string;confirmed:true}|{mode:'clear'}
export type AgencyLiveCommand=AgencyStart
  | (Stamp & {op:'cancel'|'dismiss'|'preview'|'stopMeasure'|'clearRule'})
  | (Stamp & {op:'send';preview:string;confirmed:true})
  | (Stamp & {op:'reply';answer:string;confirmed:true;rule?:RuleChange})
  | {op:'activity';id:string;kind:AttentionKind;durationMs:number;record:string}

export type AgencyDelivery={
  id:string;outcome:'complete'|'partial';body:string;at:string;basis:string[];calculations?:string[]
}
export type AgencyPreview={id:string;recipient:Actor;question:string;validUntil:string;expires:string}
export type AgencyTaskStatus='queued'|'running'|'waiting'|'decision'|'delivered'|'blocked'|'expired'
export type AgencyLiveItem=Stamp & {
  job:string;title:string;status:AgencyTaskStatus;goal:string;dueAt:string;updated:string;profile:string
  updates:boolean;measure:boolean;recipient?:Actor;actionCount:number;callCount:number
  presentationPin?:string
  rule?:{text:string;confirmedAt:string}
  card?:DecisionCard;question?:'handoff'|'ask';preview?:AgencyPreview
  handoff?:{id:string;recipient:Actor;status:HandoffStatus|'expired'}
  delivered?:AgencyDelivery;nextAt?:string;note?:string;basis?:string[]
  operations:{op:string;at:string;result:string}[]
}
export type AgencyBoard={
  model?:AgencyProfile;recipients:Actor[];tasks:AgencyLiveItem[];attention:AttentionSummary
  presentation?:AgencyPresentation
}
