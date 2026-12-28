// Adapted from deepseek-ai/dsh-superagent-prototype, 8c32a9d, MIT (see LICENSE).
// src/core/stage.ts and src/core/assignments.ts. No repository or shell access.
// Unlike a worker's "ready", a verified personal delivery only ends the delivery
// obligation. The external business outcome remains a separate host decision.
export type Stage='ended'|'person'|'working'|'idle'
export function ticketStage(ticket:{
  ended?:boolean;attention?:boolean;blocked?:boolean;followedUp?:boolean
  waiting?:boolean;pending?:boolean
}):Stage{
  if(ticket.ended)return 'ended'
  if(ticket.attention||ticket.blocked&&!ticket.followedUp)return 'person'
  if(ticket.pending)return 'working'
  if(ticket.waiting)return 'idle'
  return 'working'
}
// A materially revised request keeps its identity, but replaces stale buttons.
// A withdrawn and later reopened question must acquire a new identity.
export function attentionTransition(previous:{key:string;status:string}|undefined,key:string|undefined){
  if(!key)return previous?.status==='pending'?'withdraw':'keep'
  if(previous?.status==='pending'&&key===previous.key)return 'update'
  return 'new'
}
