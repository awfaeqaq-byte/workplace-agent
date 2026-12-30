import type {AgencyRuntime} from './runtime.ts'
import type {
  AgencyAction,AgencyEntry,AgencyEvidence,AgencyInput,AgencyReceipt,AgencyResolution,AgencyState,Capability,Effect,
} from '../../shared/agency.ts'
import {detached,encode,hash,object} from './json.ts'
import {table} from '../tabular.ts'
import {catalogFor} from './catalog.ts'
import {parseRecord} from '../strict-json.ts'
import {recentMessages} from '../upstream/deepseek/checkpoint.ts'

export function isMutation(effect:Effect){
  return ['deliver','private','write','collaborate'].includes(effect)
}
const resultState=(r:Record<string,unknown>)=>typeof r.state==='string'?r.state.trim().toLowerCase():''
const refusedStates=new Set(['denied','forbidden','rejected','unauthorized','revoked'])
const cancelledStates=new Set(['cancelled','canceled'])
const deniedResult=(r:Record<string,unknown>)=>Object.hasOwn(r,'denied')||refusedStates.has(resultState(r))
const revoked=(r:unknown)=>object(r)&&(deniedResult(r)||cancelledStates.has(resultState(r)))
export function success(response:unknown){
  return object(response)&&!Object.hasOwn(response,'error')&&!revoked(response)&&
    (!Object.hasOwn(response,'ok')||response.ok===true)&&(!Object.hasOwn(response,'state')||
      typeof response.state==='string'&&!['','error','failed','unknown'].includes(resultState(response)))
}
// Preserve business intent if the host rotates a transport nonce. Do not
// infer whitespace or identifier semantics from argument names.
export function intentHash(action:AgencyAction,cap:Capability){
  const copy:AgencyAction={...action}
  if(cap.equivalence?.requestId)delete copy[cap.equivalence.requestId]
  for(const k of [...(cap.equivalence?.trim??[]),...(cap.checkedText?[cap.checkedText]:[])]){
    if(typeof copy[k]==='string')copy[k]=copy[k].trim()
  }
  return hash(copy)
}
function identifier(id:unknown):id is string{
  return typeof id==='string'&&!!id&&id.length<=512&&id.isWellFormed()&&id.trim()===id&&!/\p{Cc}/u.test(id)
}
// A server-issued CRUD receipt acknowledges only the write. Neither a grant
// nor successful delivery can follow from an application record number.
function receiptStatus(effect:Effect,response:Record<string,unknown>):AgencyReceipt['status']{
  if(isMutation(effect)){
    const negative=Object.hasOwn(response,'denied')||Object.hasOwn(response,'error')||response.ok===false
    const state=resultState(response)
    const explicitFailure=state==='failed'||state==='error'||refusedStates.has(state)||cancelledStates.has(state)
    if(resultState(response)==='unknown'||('state' in response&&!resultState(response))||
       ('ok' in response&&typeof response.ok!=='boolean')||response.denied===false||
       (negative&&('state' in response&&!explicitFailure||response.ok===true))||
       (explicitFailure&&response.ok===true))return 'unknown'
  }
  if(deniedResult(response))return 'rejected'
  if(resultState(response)==='unknown')return 'unknown'
  if(!success(response))return 'error'
  if(effect==='schedule'&&response.state==='scheduled')return 'scheduled'
  if(isMutation(effect)&&response.state==='queued')return 'queued'
  if(effect==='private'&&(response.state==='saved'||response.state==='private'))return 'private'
  if(effect==='deliver'&&identifier(response.id)&&
     (response.state==='delivered'||response.state==='already delivered'))return 'delivered'
  if(effect==='write'&&identifier(response.id)&&typeof response.state==='string'&&
     ['created','updated','deleted','applied','saved','recorded','completed'].includes(response.state))return 'accepted'
  if(effect==='read'||effect==='wait'||typeof response.state==='string'&&
     ['submitted','filed','accepted','pending'].includes(response.state))return 'accepted'
  return 'unknown'
}

function checkEvent(state:AgencyState|undefined,input:AgencyInput,runtime?:AgencyRuntime){
  const {event,binding='',eventId}=input
  if(!object(event)||typeof event.type!=='string'||!event.type.trim()||typeof event.time!=='string'||!event.time||
      Buffer.byteLength(encode(event))>(runtime?16*1024*1024:240000)||eventId!==undefined&&(!eventId||eventId.length>250))
    throw Error('没有可核实的输入事件。')
  if(!state){
    if(event.type!=='open'||typeof event.message!=='string'||!event.message.trim())throw Error('缺少本人委托。')
    return
  }
  if(state.version!==1||state.binding!==binding||state.status==='cancelled'||event.type==='open')
    throw Error('当前任务与岗位授权或委托不一致。')
  if(eventId&&state.entries.some(e=>e.eventId===eventId))throw Error('事件已处理，不重复执行。')
  const pending=unacknowledged(state)
  if(pending.length>1||pending.length&&input.resetEvidence)throw Error('还有未清算的执行结果，不得混用资料版本。')
  if(input.receiptFor!==undefined&&(event.type!=='decision'||pending[0]?.seq!==input.receiptFor))
    throw Error('回执与原动作编号不符。')
  if(event.type==='decision'&&(state.evidenceFrom||state.linkedReceipts)&&!input.receiptFor)throw Error('请明确关联回执与原动作。')
  // A storage boundary, independent of model context and action budgets.
  // The wider host needs room for a full input window and the terminal receipt.
  if((!runtime&&state.entries.length>=160)||Buffer.byteLength(encode(state))>(runtime?32*1024*1024:2_000_000))
    throw Error('当前任务已到达记录上限，请核查未结事项。')
}
function unacknowledged(state:AgencyState){
  const ack=new Set(state.entries.map(e=>e.resultFor))
  return state.entries.filter(e=>e.action&&e.effect&&e.effect!=='wait'&&!ack.has(e.seq))
}
function observe(state:AgencyState,entry:AgencyEntry){
  const event=entry.event
  if(event.type!=='decision')return
  const action=unacknowledged(state)[0]
  const r=event.response
  if(!action?.action||!action.effect||!object(r))throw Error('结果与本任务的待办动作不一致。')
  entry.resultFor=action.seq
  if(action.outgoingFields)entry.evidencePaths=action.outgoingFields.slice()
  if(action.outgoingExactFields)entry.exactEvidencePaths=action.outgoingExactFields.slice()
  const status=receiptStatus(action.effect,r)
  const receipt:AgencyReceipt={actionSeq:action.seq,eventSeq:entry.seq,effect:action.effect,op:action.action.op,status}
  if(identifier(r.id))receipt.id=r.id
  state.receipts.push(receipt)
  if(status==='delivered')state.status='delivered'
  else if(status==='queued')state.status='submitted'
  else if(status==='unknown'&&isMutation(action.effect))state.status='review'
  else if(status==='rejected')state.status='blocked'
  else state.status='working'
}
export function ingest(previous:AgencyState|undefined,input:AgencyInput,capabilities?:Capability[],runtime?:AgencyRuntime):AgencyState{
  checkEvent(previous,input,runtime)
  const state:AgencyState=previous?detached(previous):{
    version:1,binding:input.binding??'',status:'working',entries:[],usage:{calls:0,actions:0},receipts:[],criteria:[],
  }
  if(input.receiptFor!==undefined)state.linkedReceipts=true
  const seq=state.entries.length+1
  if(input.resetEvidence){
    if(input.event.type==='decision')throw Error('资料失效后不得把旧结果用作新依据。')
    state.evidenceFrom=seq
    delete state.lastPlan
    // Invalidation never erases evidence that a side effect may already have occurred.
    for(const old of state.entries.slice(1)){
      old.event={type:'retired',time:old.event.time}
      delete old.plan
    }
    for(const old of state.entries){
      delete old.plan
      delete old.action
    }
    state.criteria=[]
  }
  const entry:AgencyEntry={seq,inputHash:hash(input),event:detached(input.event),...(input.eventId?{eventId:input.eventId}:{})}
  if(input.receiptFor!==undefined)entry.linked=true
  observe(state,entry)
  state.entries.push(entry)
  retireReaders(state,capabilities??[...catalogFor(input.catalog).values()].map(c=>c.cap))
  return state
}
/** Persist a final host receipt without spending another model call. */
export function settleAgency(state:AgencyState,input:AgencyInput,runtime?:AgencyRuntime){
  if(input.event.type!=='decision')throw Error('最终回执必须来自执行方。')
  return ingest(state,input,undefined,runtime)
}
/** Reconcile once, from a trusted connector after an authoritative lookup.
 * Never pass untrusted tool data or a proposal here. The original envelope,
 * action hash and prior status remain available for audit. */
export function resolveAgency(previous:AgencyState,proof:AgencyResolution):AgencyState{
  const state=detached(previous)
  const r=state.receipts.find(x=>x.actionSeq===proof.actionSeq)
  const owner=r&&state.entries[r.actionSeq-1]
  if(!state.binding||state.binding!==proof.binding||state.status==='cancelled'||!state.linkedReceipts||
     !r||r.settled||!isMutation(r.effect)||!['queued','unknown'].includes(r.status)||
     !owner?.actionHash||owner.actionHash!==proof.actionHash||owner.effect!==r.effect||
     r.eventSeq!==proof.eventSeq||!state.entries[r.eventSeq-1]?.linked||state.entries[r.eventSeq-1]?.resultFor!==r.actionSeq||
     r.eventSeq<(state.evidenceFrom??1)||!identifier(proof.verification)||
     state.receipts.some(x=>x.settled?.verification===proof.verification)||
     (r.id!==undefined&&proof.id!==r.id)||(proof.id!==undefined&&!identifier(proof.id)))
    throw Error('无法将查单记录核销到当前委托的原操作。')
  if(r.status!=='queued'&&r.status!=='unknown')throw Error('不可更改已确认记录。')
  r.settled={status:r.status,verification:proof.verification}
  if(proof.outcome==='not_applied')r.status='rejected'
  else if(proof.outcome==='delivered'&&r.effect==='deliver'&&identifier(proof.id)){
    r.status='delivered'
    state.status='delivered'
  }else if(proof.outcome==='applied'&&r.effect!=='deliver'&&identifier(proof.id)){
    r.status=r.effect==='private'?'private':'accepted'
  }else throw Error('核销结论与操作类别或凭证编号不符。')
  if(proof.id!==undefined)r.id=proof.id
  if((state.status==='review'||state.status==='submitted')&&
    !state.receipts.some(x=>isMutation(x.effect)&&['queued','unknown'].includes(x.status)))state.status='working'
  return state
}
export function cancelAgency(state:AgencyState):AgencyState{
  // Retain only non-content audit markers. Reopening needs a fresh authority binding.
  return {version:1,binding:state.binding,status:'cancelled',entries:[],usage:{...state.usage},criteria:[],
    receipts:state.receipts.map(r=>({actionSeq:r.actionSeq,eventSeq:r.eventSeq,op:r.op,status:r.status,effect:r.effect}))}
}
function strings(v:unknown):string[]{
  if(Array.isArray(v))return v.flatMap(strings)
  if(object(v))return Object.values(v).flatMap(strings)
  return typeof v==='string'||typeof v==='number'?[String(v)]:[]
}
function fieldsAt(value:unknown,path:string[]):string[]{
  if(!path.length)return strings(value)
  if(Array.isArray(value))return value.flatMap(v=>fieldsAt(v,path))
  const [key,...tail]=path
  return object(value)&&Object.hasOwn(value,key)?fieldsAt(value[key],tail):[]
}
function valuesFor(entry:AgencyEntry){
  const r=entry.event.response
  if(!object(r)||!success(r)||r.matched===0||r.totalRows===0)return []
  if(!entry.evidencePaths)return strings(Object.hasOwn(r,'data')?r.data:r)
  return entry.evidencePaths.flatMap(p=>fieldsAt(r,p.split('.')))
}
function quantities(text:string){
  // Keep identifier digits separate from plain counts. Row labels and quoted tool arguments
  // may never justify a number absent from the actual evidence.
  return (text.normalize('NFKC').replace(/^\s*\d+[.)、]\s+/gm,'')
    .match(/[A-Za-z](?=[A-Za-z0-9_-]{0,96}\d)[A-Za-z0-9]*(?:[-_][A-Za-z0-9]+)*|[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?%?/g)??[])
    .map(n=>n.replaceAll(',','').replace(/(\.\d*?)0+(?=%?$)/,'$1').replace(/\.(?=%?$)/,''))
}
export function unverifiedQuantity(state:AgencyState,cited:Set<number>,text:string,basis?:AgencyEvidence[]){
  // Metadata, an uncited computation, or an earlier page cannot back a claim.
  // Counts belong in the declared data fields of a cited read or calculation.
  const values=[...cited].flatMap(i=>{
    const entry=state.entries[i-1]
    const r=entry.event.response
    if(object(r)&&entry.evidencePaths?.includes('content')&&typeof r.content==='string'&&/[\r\n,]/.test(r.content)){
      try{
        const sheet=table(r.content)
        if(sheet.keys.length&&sheet.body.every(row=>row.values.length===sheet.keys.length))
          return [...sheet.keys,...sheet.body.flatMap(row=>row.values)]
      }catch{/* Excerpts and ordinary text remain verbatim. */}
    }
    // Only the uniquely located records in a plain array can support a
    // quantity. Tabular readers instead have explicit paths and host checks.
    if(basis&&!entry.evidencePaths&&object(r)&&Array.isArray(r.data)&&r.data.every(object)){
      const hits=new Set<Record<string,unknown>>()
      for(const proof of basis.filter(b=>b.event===i)){
        const q=proof.quote.trim()
        const fields=recordQuote(q)?recordFields(q):undefined
        const found=r.data.filter(row=>fields?hasRecord(row,fields):strings(row).some(v=>matchesValue(v,q)))
        if(found.length===1)hits.add(found[0])
      }
      return [...hits].flatMap(strings)
    }
    return valuesFor(entry)
  })
  const known=new Set(values.flatMap(quantities))
  // A quoted, whole delimited row must not be parsed as a thousands separator.
  const lines=text.split(/\r?\n/).filter(line=>![...cited].some(i=>{
    const entry=state.entries[i-1]
    const r=entry.event.response
    if(!object(r))return false
    // Only a complete, server-declared display line can carry digits in
    // table headings or keys. Never treat those digits as general evidence.
    if(entry.exactEvidencePaths?.some(path=>fieldsAt(r,path.split('.')).includes(line.trim())))return true
    if(!line.includes(','))return false
    if(entry.evidencePaths?.includes('content')&&typeof r.content==='string')
      return r.content.split(/\r?\n/).includes(line)
    return entry.evidencePaths?.includes('rows.values')&&Array.isArray(r.rows)&&r.rows.some(row=>
      object(row)&&Array.isArray(row.values)&&row.values.join(',')===line)
  }))
  return quantities(lines.join('\n')).find(n=>!known.has(n))
}
// A structured citation must match one record. Looking for each value anywhere
// in the document would allow a subject and an amount from different rows.
function eligible(v:unknown,depth=0):boolean{
  if(depth>10)return false
  if(typeof v==='string')return !!v.trim()&&v.isWellFormed()
  if(typeof v==='number')return Number.isFinite(v)&&(!Number.isInteger(v)||Number.isSafeInteger(v))
  if(typeof v==='boolean')return true
  if(!object(v)&&!Array.isArray(v))return false
  const fields=Object.values(v)
  return fields.length>0&&fields.every(x=>eligible(x,depth+1))
}
function contains(record:unknown,fields:unknown,project=false):boolean{
  if(Array.isArray(fields))return Array.isArray(record)&&fields.length===record.length&&
    fields.every((v,i)=>contains(record[i],v))
  if(!object(fields))return record===fields
  return object(record)&&(project||Object.keys(fields).length===Object.keys(record).length)&&
    Object.keys(fields).every(k=>Object.hasOwn(record,k)&&contains(record[k],fields[k]))
}
function recordQuote(q:string){
  return /^\{\s*["}]/.test(q)||/^"(?:[^"\\]|\\.)*"\s*:/.test(q)
}
function recordFields(quote:string){
  try{
    // A complete object or a list of key/value pairs, with intact types and
    // token boundaries. Reject numbers whose surface value would be rounded.
    const literal=quote.startsWith('"')?'{'+quote+'}':quote
    const fields=parseRecord(literal)
    if(!object(fields)||!eligible(fields))return false
    encode(fields)
    const numbers=literal.replace(/"(?:[^"\\]|\\.)*"/g,'')
      .match(/-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/g)??[]
    if(numbers.some(n=>String(Number(n))!==n))return false
    return fields
  }catch{return false}
}
function hasRecord(data:unknown,fields:Record<string,unknown>){
  const work=[data]
  while(work.length){
    const v=work.pop()
    if(object(v)&&contains(v,fields,true))return true
    if(object(v)||Array.isArray(v))for(const item of Object.values(v)){
      if(object(item)||Array.isArray(item))work.push(item)
    }
  }
  return false
}
function matchesValue(value:string,q:string){
  if(value===q)return true
  if(q.length<2||!value.includes(q))return false
  // Numeric fragments cannot be prefixes of a longer count or identifier.
  // Only normalize the boundary test. The original text must still be verbatim.
  const token=q.normalize('NFKC')
  if(!/\p{Nd}/u.test(token))return true
  for(let pos=value.indexOf(q);pos>=0;pos=value.indexOf(q,pos+1)){
    const left=value.slice(Math.max(0,pos-4),pos).normalize('NFKC')
    const right=value.slice(pos+q.length,pos+q.length+4).normalize('NFKC')
    if(/^[A-Za-z\p{Nd}]/u.test(token)&&/[A-Za-z\p{Nd}_]-?$/u.test(left))continue
    if(/[A-Za-z\p{Nd}]$/u.test(token)&&/^-?[A-Za-z\p{Nd}_]/u.test(right))continue
    if(/^\p{Nd}/u.test(token)&&/(?:\p{Nd}[.,٫٬]|[+−-])$/u.test(left))continue
    if(/\p{Nd}$/u.test(token)&&/^(?:[.,٫٬]\p{Nd}|[%٪])/u.test(right))continue
    return true
  }
  return false
}
export function evidenceMatches(entry:AgencyEntry,quote:string){
  const q=quote.trim()
  if(!q||q.length>500)return false
  const r=entry.event.response
  if(!object(r)||!success(r)||r.matched===0||r.totalRows===0)return false
  // No envelope or ungranted metadata. A restricted reader has its own
  // whitelisted leaves and exact lines, never an implicit whole response.
  if(!entry.evidencePaths&&Object.hasOwn(r,'data')&&(object(r.data)||Array.isArray(r.data))&&recordQuote(q)){
    const fields=recordFields(q)
    return !!fields&&hasRecord(r.data,fields)
  }
  if(valuesFor(entry).some(value=>matchesValue(value,q)))return true
  // Display lines may justify a citation, never invent quantities for a body.
  return !!entry.exactEvidencePaths&&
    entry.exactEvidencePaths.some(path=>fieldsAt(r,path.split('.')).includes(q))
}
// An ID of a private artifact can support a later submission of that artifact.
// Keep its original factual basis, not the ID or a timer note, as the evidence.
export function bindEvidence(state:AgencyState,visible:Set<number>,basis:AgencyEvidence[]){
  const facts:AgencyEvidence[]=[]
  for(const b of basis){
    const entry=state.entries[b.event-1]
    if(visible.has(b.event)&&evidenceMatches(entry,b.quote)){facts.push(b);continue}
    const receipt=state.receipts.find(r=>r.eventSeq===b.event)
    if(receipt?.status==='private'&&receipt.id===b.quote){
      const original=state.entries[receipt.actionSeq-1]?.plan?.basis??[]
      if(original.length&&original.every(q=>visible.has(q.event)&&evidenceMatches(state.entries[q.event-1],q.quote))){
        facts.push(...original)
        continue
      }
    }
    // A verbatim instruction or notification can motivate an action. It is not a fact.
    if(entry&&entry.seq>=(state.evidenceFrom??1)&&!receipt&&['open','callback','alarm'].includes(entry.event.type)&&
      [entry.event.message,entry.event.note,entry.event.notice].some(v=>typeof v==='string'&&v.includes(b.quote)))continue
    return {problem:b.event,facts:[]}
  }
  return {facts:[...new Map(facts.map(f=>[hash(f),f])).values()].slice(0,20)}
}
// A withdrawn capability does not come back with its old observations if
// reintroduced later. A fresh read is required, even with the same name.
function retireReaders(state:AgencyState,capabilities:Capability[]){
  const active=new Map(capabilities.filter(c=>c.effect==='read').map(c=>[c.name,hash(c)]))
  const last=state.entries.at(-1)!
  // Also cover pre-upgrade ledgers where a negative envelope could still be
  // recorded as accepted. A later grant never re-enables a prior batch.
  const barriers=new Map<string,number>()
  for(const result of state.entries){
    if(!result.resultFor||!revoked(result.event.response))continue
    const source=state.entries[result.resultFor-1]
    if(source?.effect==='read'&&source.action)barriers.set(source.action.op,source.seq)
  }
  for(const e of state.entries){
    if(e.effect!=='read'||!e.action||e.retired)continue
    if(e.seq<(barriers.get(e.action.op)??0)){e.retired=true;continue}
    // Older snapshots without a reader fingerprint require a fresh read.
    if(!e.readerHash||e.finalReadAt!==undefined){e.retired=true;continue}
    if(e.readerHash===active.get(e.action.op))continue
    if(!active.has(e.action.op)&&last.resultFor===e.seq&&success(last.event.response)){
      // The host has just supplied an authorised result while withdrawing
      // future calls. Use it only now, even if the reader is later reinstated.
      e.finalReadAt=last.seq
    }else e.retired=true
  }
}
// The original receipt and intent hash stay in durable state for idempotency.
// Neither a draft's arguments, echoed fields nor its ID may smuggle back the
// content of a withdrawn reader into the next planner or review request.
function withdrawnBasis(state:AgencyState,action:AgencyEntry|undefined){
  return action?.plan?.basis.some(b=>{
    const read=state.entries[b.event-1]?.resultFor
    return read!==undefined&&state.entries[read-1]?.retired
  })
}
export function visibleEntries(state:AgencyState,wide=false){
  // Compression never erases original receipts or bypasses revocation.
  const from=state.contextFrom??1
  const omit=(seq:number,cost:number)=>seq!==state.entries.length&&(seq<from||!wide&&used+cost>48000)
  // A denial can overlap an earlier batch with different arguments. Without
  // a narrower grant from the host, retire older results of that reader only.
  // A new authorised response can re-establish the facts. Ordinary errors cannot revoke access.
  const denied=new Set<string>()
  const seen=new Set<string>()
  const valid=new Set<number>()
  let latest:{key:string;digest:string}|undefined
  let repeated=false,keptAnswer=false
  let used=0
  const rows=[]
  const omitted:{event:number;op:string;offset?:number;size:number}[]=[]
  for(const e of [...state.entries].reverse()){
    if(e.seq<(state.evidenceFrom??1)&&e.seq!==1)continue
    const source=e.resultFor?state.entries[e.resultFor-1]:undefined
    if(source?.retired||withdrawnBasis(state,source))continue
    const blocked=source?.effect==='read'&&revoked(e.event.response)
    const record={event:e.seq,observation:blocked?{...e.event,response:{denied:true}}:e.event,
      ...(source?.action?{inReplyTo:blocked?{op:source.action.op}:source.action}:{})}
    const bytes=encode(record).length
    if(source?.effect==='read'&&source.action){
      const key=hash(source.action)
      if(denied.has(source.action.op))continue
      const r=e.event.response
      if(blocked)denied.add(source.action.op)
      if(seen.has(key)){
        // Compare only the latest two successful results of this query
        // within one uninterrupted grant. A denial retires both hints.
        if(latest?.key===key&&success(r)){
          repeated=latest.digest===hash(r)
          latest=undefined
        }
        continue
      }
      if(success(r)&&e.seq===state.entries.length)latest={key,digest:hash(r)}
      if(success(r)||denied.has(source.action.op))seen.add(key)
      if(omit(e.seq,bytes)){
        // Only successful, currently authorised, non-superseded queries reach
        // this index. Do not make omitted arguments or result text available
        // to the model or evidence binder through an alternative path.
        const offset=source.action.offset
        if(success(r))omitted.unshift({event:e.seq,op:source.action.op,size:bytes,
          ...(typeof offset==='number'&&Number.isSafeInteger(offset)&&offset>=0&&{offset})})
        continue
      }
      if(success(r))valid.add(e.seq)
    }else if(e.seq!==1){
      // Pin the latest private clarification from the current mandate, never
      // an attachment field called "answer". This is deliberately not citable.
      const r=e.event.response
      const clarification=wide&&!keptAnswer&&source?.effect==='private'&&source.action?.op==='ask'&&
        e.event.type==='decision'&&object(r)&&r.state==='private'&&typeof r.answer==='string'&&!!r.answer.trim()
      if(clarification)keptAnswer=true
      else if(omit(e.seq,bytes))continue
    }
    rows.unshift(record)
    used+=bytes
  }
  const checkpoint=omitted.length?{omitted:omitted.length,
    reads:recentMessages(omitted,3000,item=>encode(item).length+1),
    scope:'这些读取因长度限制已移出原文。索引只帮助定位，不是证据。确需其内容时在现行授权内补读，不能凭索引推断。'}:undefined
  return {rows,valid,repeated,checkpoint}
}
// Continuity is confined to the active grant. A successful refresh may be
// needed for a before/after comparison. Only its latest result can be cited
// as current evidence. Never forward the prior notification or tool arguments.
export function priorReadings(state:AgencyState,current:Set<number>,caps:Capability[]){
  const latest=new Map<string,{seq:number;reader:string;content:string}>()
  const denied=new Set<string>()
  const active=new Map(caps.filter(c=>c.effect==='read').map(c=>[c.name,hash(c)]))
  const history:{currentEvent:number;previousTime:string;previousResponse:Record<string,unknown>}[]=[]
  let remaining=10000
  for(let i=state.entries.length-1;i>0&&history.length<4;i--){
    const e=state.entries[i]
    if(e.seq<Math.max(state.contextFrom??1,state.evidenceFrom??1))break
    if(!e.resultFor)continue
    const source=state.entries[e.resultFor-1]
    if(source.retired||source.effect!=='read'||!source.action||!source.readerHash)continue
    const op=source.action.op,r=e.event.response
    if(denied.has(op)||!object(r))continue
    if(revoked(r)||active.get(op)!==source.readerHash){
      denied.add(op)
      continue
    }
    if(!success(r))continue
    const key=hash(source.action)
    if(current.has(e.seq)){
      latest.set(key,{seq:e.seq,reader:source.readerHash,content:hash(r)})
      continue
    }
    const after=latest.get(key)
    if(!after||after.reader!==source.readerHash||after.content===hash(r))continue
    latest.delete(key)
    const record={currentEvent:after.seq,previousTime:e.event.time,previousResponse:r}
    const bytes=Buffer.byteLength(encode(record))
    if(bytes>remaining)continue
    history.push(record)
    remaining-=bytes
  }
  return history
}
export function auditPrior(state:AgencyState,valid:Set<number>){
  const pending=unacknowledged(state)
  const unresolved=pending.filter(e=>e.effect&&isMutation(e.effect)).map(e=>({seq:e.seq,op:e.action?.op}))
  const receipts=state.receipts.filter(r=>r.effect!=='read'&&r.effect!=='wait')
    .map(r=>r.eventSeq<(state.evidenceFrom??1)||withdrawnBasis(state,state.entries[r.actionSeq-1])?{op:r.op,effect:r.effect,status:r.status}:
      r.settled?{...r,settled:{previous:r.settled.status}}:r)
  const noData=state.entries.filter(e=>valid.has(e.seq)&&e.resultFor&&
    state.entries[e.resultFor-1]?.effect==='read'&&object(e.event.response)&&success(e.event.response)&&
    (Object.values(e.event.response).some(v=>Array.isArray(v)&&!v.length)||
      object(e.event.response.data)&&Object.values(e.event.response.data).some(v=>Array.isArray(v)&&!v.length)))
    .map(e=>e.seq)
  return {unresolved,receipts,emptyCollectionsAt:noData.slice(-4)}
}
// A connector may coalesce a read result and another public event. Only
// a change on the host envelope can justify rechecking a snapshot. It
// cannot authorize an action, invalidate a grant, or attest to success.
export function concurrentUpdate(state:AgencyState){
  const entry=state.entries.at(-1)
  if(entry?.event.type!=='decision')return false
  const prior=state.entries.at(-2)
  const before=prior&&prior.seq>=(state.evidenceFrom??1)&&prior.event.type==='decision'?prior.event:{}
  // Only the documented co-event channels. IDs, clocks, progress counters,
  // availability and all fields inside the tool response are ineligible.
  for(const key of ['message','notice','note','notification','changes']){
    const value=entry.event[key]
    const present=typeof value==='string'?!!value.trim():key==='changes'&&Array.isArray(value)
      ?value.some(v=>typeof v==='string'&&!!v.trim()||object(v)&&Object.keys(v).length>0)
      :key==='notification'&&object(value)&&Object.keys(value).length>0
    if(present&&(!Object.hasOwn(before,key)||hash(value)!==hash((before as Record<string,unknown>)[key])))return true
  }
  return false
}
export function previousIssue(state:AgencyState,action:AgencyAction,effect:Effect,cap?:Capability,planned=false){
  const signature=hash(action)
  if(effect!=='wait'&&unacknowledged(state).length)return '仍在等待上次执行结果，暂不能分派另一步。'
  if(isMutation(effect)){
    // A new idempotency key cannot make a pending submission safe to repeat.
    // The host must reconcile that receipt or start a distinct mandate first.
    if(effect==='deliver'&&state.receipts.some(r=>r.effect==='deliver'&&['accepted','queued','delivered'].includes(r.status)))
      return '本次交付已受理，不能换编号重交。先核实回执，或等待确认。'
    if(state.receipts.some(r=>r.status==='queued'&&r.effect===effect))
      return '本次操作已排队，未证实前不能重复提交。'
    if(unacknowledged(state).some(e=>e.effect&&isMutation(e.effect))||
       state.receipts.some(r=>isMutation(r.effect)&&r.status==='unknown'))
      return '已有结果不明的副作用。先核实原请求，不能再次提交。'
    const key=cap?intentHash(action,cap):signature
    if(state.receipts.some(r=>{
      if(r.effect!==effect||r.status==='rejected'||r.status==='error')return false
      const previous=state.entries[r.actionSeq-1]
      return previous.actionHash===signature||previous.intentHash===key||
        !!(cap&&previous.action&&previous.action.op===action.op&&intentHash(previous.action,cap)===key)
    }))
      return '这个动作已有受理记录，不要重复。'
  }
  if(effect==='read'&&!planned){
    let same=0
    for(let i=state.entries.length-1;i>=0;i--){
      const e=state.entries[i]
      if(e.event.type!=='decision'||e.seq<(state.evidenceFrom??1))break
      const past=e.resultFor&&state.entries[e.resultFor-1]
      // Retired grants must not consume a new reader's local repeat guard.
      // A refusal alone never resets the quota or the overall budget.
      if(past&&!past.retired&&past.effect==='read'&&past.action&&hash(past.action)===signature)same++
    }
    if(same>=2)return '同一范围已重复读取，等待新的事件或改用其他合法证据。'
  }
}

// Count consecutive identical requests inside a single grant. Fresh pages
// have different arguments and do not count toward a repeat reminder.
export function consecutiveReads(state:AgencyState){
  let prior='',count=0
  for(let i=state.entries.length-1;i>=0;i--){
    const e=state.entries[i]
    if(e.seq<(state.evidenceFrom??1)||e.event.type!=='decision'||!e.resultFor)break
    const src=state.entries[e.resultFor-1]
    if(src.effect!=='read'||src.retired||!src.actionHash||prior&&prior!==src.actionHash)break
    prior=src.actionHash
    count++
  }
  return count
}
