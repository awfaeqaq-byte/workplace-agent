import type {ResearchGrant,ResearchReport} from './research.ts'
import type {CalendarSchedule} from './live-calendar.ts'
import type {PolicyInput,PolicyReport,PolicyReview} from './policy.ts'
import type {Discovery} from './discovery.ts'
import type {CrmGrant} from './research-crm.ts'
import type {PolicyProof,ProofCommand} from './policy-proof.ts'
import type {BidGrant,BidReport} from './bid.ts'
// Public contract for the live workbench. No simulated time, demo transitions or credentials.
export type Mission = {
  policyVersion?:string
  key:string; title:string; goal?:string; proposedAt:string; expiresAt:string; origin:string; basis:string[]
  state:'suggested'|'tracking'|'dismissed'|'closed'|'expired'
  followAt?:string; reminded?:boolean; receipt?:string; changedAt:string
  // Only while the read for this particular followAt is outstanding.
  followRecovery?:ReviewRecovery
}
export type AlertCycle={id:string;sequence:number;active:boolean}
export type Notebook = {
  checks:number; silent:number; entries:{at:string; text:string}[]
  pinned:string; cases:Mission[]
  samples?:{id:string;at:string;values:{label:string;unit:string;value:number}[]}[]
  withheldProjects?:string[]; rejectedPrices?:string[]
  alertCycles?:AlertCycle[]
  lastSignal?:string
}
export type LiveInput = {
  calendar?:CalendarSchedule
  workFile?:{name:string;version:string;confirmed:true}
  bid?:BidGrant
  crm?:CrmGrant
  policy?:PolicyInput
  research?:ResearchGrant
  goal:string; urls:string[]; query:string; notes:string; everyMinutes:number; feed?:boolean; onFileChange?:boolean; reviewAt?:string; onSignal?:boolean
}
export type LiveEvidence = {
  title:string; url:string; excerpt:string; digest:string; at:string; parent?:string
  searchSummary?:true
}
export type LiveMetric = {
  label:string; value:number; unit:string; previous?:number; source:number
}
export type LiveProgram = {
  groupBy?:string
  fields:{name:string; unit:string; op:string; limit?:number; warning?:string; formula?:string}[]
  terms:string[]
}
export type LiveTool = {
  program?:LiveProgram
  name:string; description:string; kind:'table'|'watch'; version:string
  rules:string[]; checks:string[]; fields:string[]
}
export type LiveRun = {
  sourceEpoch?:string
  workVersion?:string
  // Opaque version of the observed file. Never a path or a reusable grant.
  feedVersion?:string
  // Persist the outcome before a later acknowledgement clears attention.
  receipt?:'initial'|'notice'|'quiet'
  bid?:BidReport
  cycleChanges?:AlertCycle[]
  policy?:PolicyReport
  research?:ResearchReport
  goal?:string; reviewAt?:string; attention?:{at:string; text:string}
  replaces?:string; reassessment?:string
  /** Local cycle key for a material change on any reviewed machine. */
  equipmentCycle?:string
  discovery?:Discovery; signal?:string; researched?:string; drift?:string; single?:boolean; steps?:string[]
  at:string; summary:string; findings:string[]; next:string[]; changes:string[];
  evidence:LiveEvidence[]; metrics:LiveMetric[]; warnings:string[]; trace:string[];
  tool?:LiveTool; model?:string; reused:boolean
}
// reviewedAt acknowledges an alarm. A successful retry needs a separate
// evidence timestamp, including when the source digest has not changed.
export type ReviewRecovery={
  reviewAt:string
  state:'scheduled'|'regular'|'exhausted'|'recovered'
  attempts:number
  retryAt?:string
  recoveredAt?:string
}
export type LiveJob = LiveInput & {
  reviewRecovery?:ReviewRecovery
  bindingLost?:true
  bindingLostAt?:string
  // Opaque comparison boundary. This is never the storage key of a file.
  sourceEpoch?:string
  policyProofs?:PolicyProof[]
  policyReviews?:PolicyReview[]
  fileCheckAt?:string; lastFileCheckAt?:string
  periodAt?:string; pendingDue?:{at:string;text:string}
  book?:Notebook; id:string; rev:number; reviewedAt?:string; status:'queued'|'running'|'active'|'paused'|'failed'|'revoked'
  nextAt:string|null; createdAt:string; runs:LiveRun[]; error?:string; approved?:string
}
export type LiveState={jobs:LiveJob[];createdId?:string;replayed?:boolean}
export type LiveCommand =
  | {op:'policyProof';id:string;rev:number;entry:ProofCommand}
  | {op:'policyReview';id:string;rev:number;entry:Omit<PolicyReview,'at'>}
  | {op:'create'; key?:string; input:LiveInput}
  | {op:'remember'; id:string; rev:number; note:string}
  | {op:'case'; id:string; rev:number; key:string; action:'accept'|'dismiss'|'close'|'reschedule'|'reopen'; receipt?:string; followAt?:string}
  | {op:'update'; id:string; rev:number; input:LiveInput}
  | {op:'run'|'approve'|'pause'|'resume'|'revoke'|'delete'; id:string; rev:number}
