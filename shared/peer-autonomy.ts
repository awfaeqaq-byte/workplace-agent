import type {PeerAttempt,PeerSource} from './peer-work.ts'

export const peerClarification='你想查 Git 提交数还是任务数量？我会按授权核对。'
export const peerFollowUps={
  project:'请核对本项目的 Git 提交统计。',
  runtime:'请核对本机的任务状态统计。',
} as const
export type PeerFollowUp=keyof typeof peerFollowUps
export const peerTerms=['ticket','shift','week','month'] as const
export type PeerTerm=typeof peerTerms[number]
export const peerDay=24*60*60_000
export const peerWindows={
  ticket:{label:'仅此条来信',duration:peerDay/3,limit:1},
  shift:{label:'8 小时',duration:peerDay/3,limit:8},
  week:{label:'7 天',duration:peerDay*7,limit:24},
  month:{label:'30 天',duration:peerDay*30,limit:24},
} as const
export type PeerAutonomyCommand=
  |{op:'autonomy';from:string;source:PeerSource;term?:PeerTerm;id?:string;attempt?:PeerAttempt}
  |{op:'stopAutonomy';id:string}
  |{op:'stopFollowUp';id:string}
export type PeerAutonomyItem={
  id:string;peer:string;state:'waiting'|'thinking'|'sent'|'review'|'done'|'stopped'
  detail:string;nextId?:string;updated:number;stopId?:string
}
export type PeerAutonomy={
  grants:{id:string;from:string;source:PeerSource;expires:number;remaining:number;term?:PeerTerm;refillAt?:number}[]
  items:PeerAutonomyItem[]
}
