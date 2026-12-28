import type {RuntimeReport} from './runtime-health.ts'
// Read-only metadata. Content and action authority stay with the owner module.
export type RuntimeItem={
  id:string
  source:'meeting'|'live'|'studio'|'bridge'|'handoff'|'peer'
  title:string
  detail:string
  // For bridge actions, done confirms the submission receipt only.
  state:'running'|'waiting'|'review'|'done'|'stopped'|'failed'
  updatedAt:number
  nextAt?:number
  expiresAt?:number
  href:string
}
export type RuntimeOverview={items:RuntimeItem[];truncated?:boolean;runtime?:RuntimeReport}
