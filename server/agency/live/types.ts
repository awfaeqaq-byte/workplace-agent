import type {AgencyAction,AgencyEvent,AgencyInput,AgencyState,AgencyModel,AgencyTrace} from '../../../shared/agency.ts'
import type {AgencyLiveItem,AgencyProfile} from '../../../shared/agency-live.ts'
import type {Actor} from '../../../shared/flows.ts'
import type {LiveJob} from '../../../shared/live.ts'
import type {WorkGrant} from '../../live/work-files.ts'
import type {Context} from '../../store.ts'
import type {AgencyRuntime} from '../runtime.ts'

export type AgencyLiveOptions={
  // These dependencies may be supplied at server construction only. No HTTP
  // request, document, model response or query string can install a driver.
  model:AgencyModel & Partial<AgencyProfile> & {runtime?:AgencyRuntime}
  runtime?:AgencyRuntime
  onTrace?:(trace:AgencyTrace)=>void
  onStep?:(step:{state:AgencyState|undefined;input:AgencyInput;action:AgencyAction;trace:AgencyTrace})=>void
}
export type Model=AgencyModel & AgencyProfile & {runtime?:AgencyRuntime}
// undefined selects today's policy for a new task, null restores a legacy
// task. An object is the server-owned snapshot from the original mandate.
export type ModelSource=(snapshot?:AgencyRuntime|null)=>Model|undefined
export type SourceRow={body:LiveJob;work_binding:WorkGrant|null}
export type Stored={
  // Deliberately distinct from the public projection. In particular, no
  // raw workspace documents or chat transcript belong in an API response.
  view:AgencyLiveItem
  requestHash:string
  version:string
  binding:string
  epoch:number
  runtime?:AgencyRuntime
  state?:AgencyState
  event?:AgencyEvent
  eventId:string
  previewRev?:number
  declined?:boolean
  wakeAt?:string
  wakeCalls:number
  wakeActions:number
  wakeStartedAt?:number
  failures:number
  retryAt?:string
  lastWindow:boolean
}
export type Row={id:string;job:string;doc:Stored;lease:string|null;valid:boolean;ready:boolean}
export type Candidate=Context & {id:string;job:string}
export type Claimed={owner:Context;id:string;job:string;lease:string;doc:Stored;text:string;role?:Actor;presentation?:string[]}
export type ReadSource={text:string;version:string}
export const day=86_400_000
// Legacy injected drivers keep the original lifetime and per-wake contract.
export const limits={calls:32,actions:24,wakeCalls:13,wakeActions:12}
export const operationHistory=24
export const iso=(at=Date.now())=>new Date(at).toISOString()
export const current=(s:Context)=>'live-'+s.actor
// Use the host's persisted totals, including failed requests and earlier
// revisions. A fresh evidence epoch must not grant a second finite budget.
export function remaining(d:Stored,runtime?:AgencyRuntime){
  const v=d.view
  if(!runtime)return {
    calls:Math.min(limits.calls-v.callCount,limits.wakeCalls-d.wakeCalls),
    actions:Math.min(limits.actions-v.actionCount,limits.wakeActions-d.wakeActions),
  }
  if(runtime.actionLimit===null&&runtime.requestLimit===null)return
  return {
    calls:runtime.requestLimit===null?Number.MAX_SAFE_INTEGER:runtime.requestLimit-v.callCount,
    actions:runtime.actionLimit===null?Number.MAX_SAFE_INTEGER:runtime.actionLimit-v.actionCount,
  }
}
export function exhausted(d:Stored,runtime?:AgencyRuntime){
  if(!runtime)return d.view.callCount>=limits.calls||d.view.actionCount>=limits.actions
  const budget=remaining(d,runtime)
  return !!budget&&(budget.calls<=0||budget.actions<=0)
}
export function wakeDeadline(d:Stored,runtime?:AgencyRuntime){
  if(runtime&&runtime.turnTimeoutMs!==null&&d.wakeStartedAt!==undefined)
    return d.wakeStartedAt+runtime.turnTimeoutMs
  return Infinity
}
export const closed=(item:AgencyLiveItem)=>item.status==='delivered'||item.status==='expired'||item.status==='blocked'
