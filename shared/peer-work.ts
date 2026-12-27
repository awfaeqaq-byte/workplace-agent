// Only the paired owner sees this projection. Nothing here is a relay command.
export const peerSources=['question','project','runtime','both'] as const
export type PeerSource=typeof peerSources[number]
export const peerModes=['review','receipt'] as const
export type PeerMode=typeof peerModes[number]
export const peerStatuses=['waiting','queued','running','ready','failed','sending','sent'] as const
export type PeerWork={
  id:string;source:PeerSource;status:typeof peerStatuses[number];updated:number;mode:PeerMode
  draft?:string;findings?:string;refs?:string[];followup?:string;receipt?:string;error?:string;automatic?:boolean
}
export type PeerDelegate={id:string;from:string;source:PeerSource;mode:PeerMode;expires:number}
export type PeerCommand=
  |{op:'investigate';id:string;source:PeerSource}
  |{op:'discard';id:string}
  |{op:'delegate';from:string;source:PeerSource;mode:PeerMode}
  |{op:'undelegate';id:string}
