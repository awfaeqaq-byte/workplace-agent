import type {PeerAutonomyCommand} from './peer-autonomy.ts'
// Only the paired owner sees this projection. Nothing here is a relay command.
export const peerSources=['question','project','runtime','both'] as const
export type PeerSource=typeof peerSources[number]
export const peerModes=['review','receipt'] as const
export type PeerMode=typeof peerModes[number]
export const peerStatuses=['waiting','queued','running','confirming','ready','failed','sending','sent'] as const
export type PeerWork={
  id:string;source:PeerSource;status:typeof peerStatuses[number];updated:number;mode:PeerMode
  draft?:string;findings?:string;refs?:string[];followup?:string;receipt?:string;error?:string;automatic?:boolean
}
export type PeerDelegate={id:string;from:string;source:PeerSource;mode:PeerMode;expires:number}
// The task list can point back to a ticket, but cannot read its content.
export type PeerTask={
  id:string;source:'peer';title:string;detail:string;href:string;updatedAt:number;expiresAt:number
  state:'waiting'|'running'|'review'|'done'|'failed'
}
export type PeerTasks={items:PeerTask[];offline?:boolean}
export type PeerAttempt={id:string;issuedAt:number}
export type PeerWorkCommand=
  |{op:'investigate';id:string;source:PeerSource;attempt?:PeerAttempt}
  |{op:'discard';id:string}
  |{op:'delegate';from:string;source:PeerSource;mode:PeerMode;attempt?:PeerAttempt}
  |{op:'undelegate';id:string}
export type PeerCommand=PeerWorkCommand|PeerAutonomyCommand
