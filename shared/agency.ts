// A host grants a catalogue, observes the outcome and owns all side effects.
// A model may propose arguments only. Nothing in a document grants authority.
export type Effect='read'|'schedule'|'wait'|'private'|'deliver'|'collaborate'|'write'
export type Bag=Record<string,unknown>
export type Capability={
  name:string
  description:string
  inputSchema:Bag
  effect:Effect
  /** Granted by the trusted host only. The host still checks object scope at commit. */
  reviewed?:true
  /** Host-defined fact fields in a successful read. Envelope metadata is not evidence. */
  evidencePaths?:string[]
  /** Deterministic display lines issued by the tool, accepted only in full. */
  exactEvidencePaths?:string[]
  /** For extractive documents, the field whose numeric claims must be found in source facts. */
  checkedText?:string
  /** Host-declared completion claims require a resolved plan before review. */
  completeWhen?:{field:string;equals:string}
  /** Host commit semantics only. Preserve exact identifiers and whitespace unless declared. */
  equivalence?:{trim?:string[];requestId?:string}
}
export type AgencyAction=Bag & {op:string}
/** A decision may carry a concurrent public signal beside response. Only
 * message, note, notice (text), notification (text or record), or changes
 * (text or a list) hint at a possible race. They do not convey authority,
 * refresh a budget, count as evidence or themselves change the ledger. */
export type AgencyEvent=Bag & {type:string;time:string}
export type AgencyBudget={calls:number;actions:number;tokens?:number}
export type AgencyInput={
  event:AgencyEvent
  catalog:Capability[]
  /** Host-approved style labels for planning and review. Never persisted as event evidence. */
  presentation?:string[]
  remaining?:AgencyBudget
  /** Host-issued, never taken from a tool's payload. A different binding requires a fresh mandate. */
  binding?:string
  /** Stable host event ID for exactly-once proposal recording, not taken from document contents. */
  eventId?:string
  /** Trusted projection boundary, e.g. a new document revision with invalidated prior evidence. */
  resetEvidence?:boolean
  /** A durable connector binds a response to the original proposal sequence. */
  receiptFor?:number
}
export type AgencyMessage={role:'system'|'user'|'assistant';content:string}
export type AgencyModel=(messages:AgencyMessage[],signal:AbortSignal,schema?:Bag)=>Promise<string>
export type AgencyEvidence={event:number;quote:string}
export type AgencyPlan={criteria:string[];pending:string[];basis:AgencyEvidence[];expected:string}
export type AgencyStatus='working'|'waiting'|'review'|'submitted'|'delivered'|'blocked'|'cancelled'
export type AgencyEntry={
  seq:number; event:AgencyEvent; action?:AgencyAction; effect?:Effect
  resultFor?:number; plan?:AgencyPlan; eventId?:string; inputHash:string
  evidencePaths?:string[]; outgoingFields?:string[]; actionHash?:string
  exactEvidencePaths?:string[]; outgoingExactFields?:string[]
  intentHash?:string; readerHash?:string; linked?:true; retired?:true; finalReadAt?:number
}
export type AgencyReceipt={
  actionSeq:number;eventSeq:number;effect:Effect;op:string
  status:'rejected'|'error'|'unknown'|'accepted'|'private'|'queued'|'delivered'|'scheduled'
  id?:string
  settled?:{status:'queued'|'unknown';verification:string}
}
export type AgencyResolution={
  binding:string;actionSeq:number;actionHash:string;eventSeq:number
  id?:string;verification:string
  outcome:'applied'|'not_applied'|'delivered'
}
export type AgencyState={
  version:1;binding:string;status:AgencyStatus;entries:AgencyEntry[]
  usage:{calls:number;actions:number};receipts:AgencyReceipt[]
  /** Items in criteria remain fixed until a new explicit mandate replaces this ticket. */
  criteria:string[]
  /** Old read observations are available only by re-reading through the current grant. */
  contextFrom?:number
  evidenceFrom?:number
  linkedReceipts?:true
  lastPlan?:AgencyPlan
}
export type AgencyTrace={
  seq:number;inputHash:string;contextHash:string;catalogHash:string;stateHash:string;status:AgencyStatus
  actionHash:string;operation:string;effect:Effect;usage:AgencyState['usage']
  attempts:{role:'planner'|'reviewer';responseHash:string;requestHash:string;issue?:string;proposed?:string}[]
  evidenceEvents:number[];replayed:boolean
}
export type AgencyOptions={model:AgencyModel;signal:AbortSignal;onTrace?:(trace:AgencyTrace)=>void}
export type AgencyStep={state:AgencyState;action:AgencyAction;trace:AgencyTrace}
export type DecisionInput={key:string;revision:string;title:string;detail:string;decideBy?:string}
export type DecisionCard=DecisionInput & {
  id:string;version:number;status:'pending'|'withdrawn';changedAt:string
}
