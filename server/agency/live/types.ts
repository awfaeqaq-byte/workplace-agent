import type {AgencyAction,AgencyEvent,AgencyInput,AgencyState,AgencyModel,AgencyTrace} from '../../../shared/agency.ts'
import type {AgencyLiveItem,AgencyProfile} from '../../../shared/agency-live.ts'
import type {Actor} from '../../../shared/flows.ts'
import type {LiveJob} from '../../../shared/live.ts'
import type {WorkGrant} from '../../live/work-files.ts'
import type {Context} from '../../store.ts'

export type AgencyLiveOptions={
  // These dependencies may be supplied at server construction only. No HTTP
  // request, document, model response or query string can install a driver.
  model:AgencyModel & Partial<AgencyProfile>
  onTrace?:(trace:AgencyTrace)=>void
  onStep?:(step:{state:AgencyState|undefined;input:AgencyInput;action:AgencyAction;trace:AgencyTrace})=>void
}
export type Model=AgencyModel & AgencyProfile
// Transports with asynchronous preparation revalidate immediately before I/O.
export type ModelSource=(beforeSend?:()=>Promise<void>)=>Model|undefined
export type SourceRow={body:LiveJob;work_binding:WorkGrant|null}
export type Stored={
  // Deliberately distinct from the public projection. In particular, no
  // raw workspace documents or chat transcript belong in an API response.
  view:AgencyLiveItem
  requestHash:string
  version:string
  binding:string
  epoch:number
  state?:AgencyState
  event?:AgencyEvent
  eventId:string
  previewRev?:number
  declined?:boolean
  wakeAt?:string
  wakeCalls:number
  wakeActions:number
  failures:number
  retryAt?:string
  lastWindow:boolean
}
export type Row={id:string;job:string;doc:Stored;lease:string|null;valid:boolean;ready:boolean}
export type Candidate=Context & {id:string;job:string}
export type Claimed={owner:Context;id:string;job:string;lease:string;doc:Stored;text:string;role?:Actor}
export type ReadSource={text:string;version:string}
export const day=86_400_000
// A 30,000-character note needs up to nine 3,500-character reads, then a
// proposal and review. Reserve a second proposal and a second review if the
// first one is rejected. The lifetime caps are unchanged.
export const limits={calls:32,actions:24,wakeCalls:13,wakeActions:12}
export const iso=(at=Date.now())=>new Date(at).toISOString()
export const current=(s:Context)=>'live-'+s.actor
export const exhausted=(d:Stored)=>d.view.callCount>=limits.calls||d.view.actionCount>=limits.actions
export const closed=(item:AgencyLiveItem)=>item.status==='delivered'||item.status==='expired'||item.status==='blocked'
