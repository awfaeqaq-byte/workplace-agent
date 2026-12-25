import type {TeamRole} from './team.ts'
import type {LiveJob} from './live.ts'

export const guestLimits={recent:24,chars:320,max:3,offers:24}
export const guestTTL=[1,5,15,30] as const
export type Minutes=typeof guestTTL[number]
export type Passage={id:string;text:string}
export type GuestStatus='offered'|'joined'|'declined'|'revoked'|'left'|'expired'
export type GuestCard={
  id:string;rev:number;peer:TeamRole;state:GuestStatus;count:number;expires:string
  excerpts?:string[];checkedJob?:string
}
export type GuestView={
  enabled:boolean;now:string;roles:TeamRole[];incoming:GuestCard[];outgoing:GuestCard[]
  stage?:{id:string;rev:number;expires:string;lines:Passage[]}
}
type Consent={id:string;rev:number;confirmed:true}
export type GuestCommand=Consent&(
  | {op:'offer';request:string;role:TeamRole;lines:string[];minutes:Minutes}
  | {op:'accept'|'decline'|'revoke'|'leave'}
  | {op:'check';job:string;jobRev:number}
)

export function ownLocalJob(job:LiveJob|undefined):job is LiveJob{
  return !!job&&job.status==='active'&&!job.urls.length&&!job.query&&!job.research&&!job.crm&&!job.bid&&!job.onSignal&&
    !job.notes.startsWith('会议核查 ')&&!!(job.notes||job.feed)
}
