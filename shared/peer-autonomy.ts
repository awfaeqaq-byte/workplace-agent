import type {PeerAttempt,PeerSource} from './peer-work.ts'

export const peerClarification='你想查 Git 提交数还是任务数量？我会按授权核对。'
export const peerFollowUps={
  project:'请核对本项目的 Git 提交统计。',
  runtime:'请核对本机的任务状态统计。',
} as const
export type PeerFollowUp=keyof typeof peerFollowUps
export type PeerAutonomyCommand=
  |{op:'autonomy';from:string;source:PeerSource;id?:string;attempt?:PeerAttempt}
  |{op:'stopAutonomy';id:string}
  |{op:'stopFollowUp';id:string}
export type PeerAutonomyItem={
  id:string;peer:string;state:'waiting'|'thinking'|'sent'|'review'|'done'|'stopped'
  detail:string;nextId?:string;updated:number
}
export type PeerAutonomy={
  grants:{id:string;from:string;source:PeerSource;expires:number;remaining:number}[]
  items:PeerAutonomyItem[]
}
