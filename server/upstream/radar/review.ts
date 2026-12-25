// TypeScript adaptation of Hermes Proactive Radar (f045ed4b), pipeline/process.py
// review_task and jobs/firewall.py. MIT, see LICENSE. No signal is needed for review.
// Nexus uses fixed verbs, no shell, and disallows all external actions in this worker.
import type { Status } from '../../../shared/sales.ts'
import { lookAroundConnectorVerbAllowed } from '../orca/support.ts'

export function reviewTask(task:{status:Status;dueAt:number|null;delegated:boolean},now:number,signals:string[]){
  if (!task.delegated || task.status==='stopped') return {skip:'closed_or_muted',reasons:[]}
  const timed = task.dueAt!==null && task.dueAt<=now && ['waiting','retry'].includes(task.status)
  const reasons=Array.from(new Set([...signals,...(timed?['到期复查']:[])]))
  return {skip:reasons.length?'':'no_change', reasons}
}
const localOperations = new Set(['create_draft','update_draft'])
export function permitted(tool:string,mode:'read'|'local',args:{join?:boolean;download?:unknown}={}){
  if (mode==='local' && localOperations.has(tool)) return true
  return (tool==='read' || tool==='check' || tool==='find') && lookAroundConnectorVerbAllowed(tool,args)
}
