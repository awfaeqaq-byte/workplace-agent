import type {PeerAutonomyItem} from './peer-autonomy.ts'
import type {PeerWork} from './peer-work.ts'

export type WorkState=Pick<PeerWork,'mode'|'status'>
export type PeerContact={
  name:string
  pending:number
  lastAt?:number
  last?:'sent'|'received'|'automatic'|'answered'|'replied'|'cancelled'
}

// Delivery alone cannot tell who's handling a ticket. Only work this device
// has actually claimed can remove a pending request from the owner's queue.
export function peerReplyState(t:{status:'pending'|'answered'|'cancelled'},own:boolean,work?:WorkState,task?:PeerAutonomyItem){
  if(t.status==='cancelled')return 'cancelled'
  if(t.status==='answered')return 'answered'
  if(own)return 'outgoing'
  if(task?.state==='thinking'||work?.mode==='receipt'&&['queued','running','confirming','sending'].includes(work.status))return 'automatic'
  return 'manual'
}
