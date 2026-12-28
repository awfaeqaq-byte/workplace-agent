import type {MemoryKind} from './companion.ts'

// A short-lived view for this user's screen. It carries no source excerpts,
// authority to act, or model context. nextAt is a follow-up, never a poll.
export type RecallItem={
  id:string;kind:MemoryKind;text:string;href:string
  state:'preference'|'interest'|'open'|'due'|'tracking'|'review'
  nextAt?:string;expiresAt?:string
}
export type CompanionRecall={enabled:boolean;items:RecallItem[];asOf:string;truncated?:boolean}
