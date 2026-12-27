import type {Ticket} from './handoff.ts'

export type MeetingTicket=Pick<Ticket,'id'|'recipient'|'expires'>&{
  status:Exclude<Ticket['status'],'preview'|'withdrawn'>
}
// Own-role receipt only. No transcript, reminder contents, evidence, reply,
// other party's job id or account details are needed to show these states.
export type MeetingProgressItem={
  id:string;title:string;createdAt:string;reviewAt?:string;checkedAt?:string;closedAt?:string
  state:'checking'|'scheduled'|'tracking'|'due'|'reviewed'|'failed'|'paused'|'closed'
  tickets:MeetingTicket[];ended?:true
}
export type MeetingProgressView={
  now:string;team:boolean;incoming:number;rows:MeetingProgressItem[]
}
