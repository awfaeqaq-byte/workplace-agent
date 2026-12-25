// Adapted from OpenClaw, src/cron/default-proactive-job.ts (98f64c19).
// MIT, see LICENSE. No global session, sender or model environment is imported.
import { randomUUID } from 'node:crypto'

export function createDefaultProactiveJob(owner:string,nowMs:number,cadenceMs=30*60_000,{enabled}={enabled:false}){
  const sessionKey='sales:'+owner
  return {
    id:randomUUID(), agentId:owner, name:`Proactive check (${owner})`, enabled,
    createdAtMs:nowMs, updatedAtMs:nowMs, schedule:{kind:'every',everyMs:cadenceMs,anchorMs:nowMs},
    sessionTarget:`session:${sessionKey}`, sessionKey, wakeMode:'now',idleOnly:true,
    payload:{kind:'agentTurn',skipIfScratchEmpty:true},delivery:{mode:'private',target:'owner'},
    state:{nextRunAtMs:nowMs+cadenceMs}
  }
}
export function claimSlot(job:ReturnType<typeof createDefaultProactiveJob>,nowMs:number,owner:string,delegated:boolean) {
  if (!job.enabled || job.agentId!==owner || !delegated || nowMs<job.state.nextRunAtMs) return false
  const {anchorMs,everyMs}=job.schedule
  job.state.nextRunAtMs=anchorMs+(Math.floor((nowMs-anchorMs)/everyMs)+1)*everyMs
  job.updatedAtMs=nowMs
  return true
}
