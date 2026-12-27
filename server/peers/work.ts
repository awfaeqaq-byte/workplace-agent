import {createHash,randomUUID} from 'node:crypto'
import {z} from 'zod'
import {peerModes,peerSources,peerStatuses,type PeerCommand,type PeerWork,type PeerDelegate} from '../../shared/peer-work.ts'
import {fail,type Context} from '../store.ts'
import {sensitive} from '../chat/content.ts'
import {validReceipt,type Investigation} from './investigate.ts'

export const label=z.string().regex(/^[a-z][a-z0-9_-]{1,31}$/)
export const asMember={as:label.optional()}
export const workActions=[
  z.strictObject({op:z.literal('investigate'),...asMember,id:z.uuid(),source:z.enum(peerSources)}),
  z.strictObject({op:z.literal('discard'),...asMember,id:z.uuid()}),
  z.strictObject({op:z.literal('delegate'),...asMember,from:label,source:z.enum(peerSources),mode:z.enum(peerModes)})
    .refine(c=>c.mode!=='receipt'||c.source!=='question'),
  z.strictObject({op:z.literal('undelegate'),id:z.uuid(),...asMember}),
] as const
const time=z.number().int().nonnegative()
const limit=12
const duration=8*60*60_000
const age=24*60*60_000
const base={source:z.enum(peerSources),mode:z.enum(peerModes),expires:time,revision:time}
const clean=(max:number)=>z.string().trim().min(1).max(max).refine(x=>x.isWellFormed()&&!sensitive(x))
const result=z.strictObject({draft:clean(600),findings:clean(800),refs:z.array(clean(160)).max(8),
  followup:clean(240).optional(),receipt:clean(300).optional()})
const workItem=z.strictObject({...base,...result.partial().shape,
  id:z.uuid(),run:z.uuid(),grant:z.uuid().optional(),until:time.optional(),status:z.enum(peerStatuses),updated:time,error:z.string().max(200).optional(),
  automatic:z.boolean(),fingerprint:z.string().length(64),review:z.string().length(64).optional()})
export const workFields={
  work:z.array(workItem).max(limit).optional(),
  delegate:z.strictObject({...base,id:z.uuid(),from:label,after:time,until:time}).optional(),
}
type Item=z.infer<typeof workItem>
type Owner={tenant:string;actor:Context['actor'];name?:string;work?:Item[];delegate?:z.infer<typeof workFields.delegate>}
type Ticket={id:string;to:string;from:string;status:'pending'|'answered'|'cancelled';question:string;answer?:string;created:number;expires:number}
type Mail={tickets:Ticket[];peers:string[];now:number}
export type Investigate=(s:Context,input:{source:PeerWork['source'];question:string;answer?:string},signal:AbortSignal)=>Promise<Investigation>
type IO<B extends Owner>={
  read:()=>Promise<B|undefined>;save:(b:B)=>Promise<void>;sync:(b:B)=>Promise<Mail>
  reply:(b:B,id:string,answer:string)=>Promise<void>
  exclusive:(fn:()=>Promise<void>)=>Promise<void>
  authorized:(tenant:string,actor:string,revision:number)=>Promise<boolean>
  signal:AbortSignal
}
const digest=(x:string)=>createHash('sha256').update(x).digest('hex')
const fingerprint=(t:Ticket)=>digest(JSON.stringify([t.from,t.to,t.created,t.expires,t.question]))
const terminal=(w:Item)=>w.status==='ready'||w.status==='sent'||w.status==='failed'
function valid(t:Ticket,box:Mail,b:Owner){
  return t.expires>box.now&&t.created<=box.now&&t.status!=='cancelled'&&t.to!==t.from&&
    box.peers.includes(t.from===b.name?t.to:t.from)
}
function pending(t:Ticket,w:Item,b:Owner){
  return t.from===b.name?(!w.review||t.status==='answered'&&!!t.answer&&w.review===digest(t.answer)):
    t.status==='pending'||(w.status==='sending'||w.status==='sent')&&!!w.receipt&&t.answer===w.receipt
}
function firstRequest(b:Owner,box:Mail){
  const g=b.delegate
  if(!g)return
  // A manual answer or withdrawal still consumes the first slot. Never
  // silently move an existing authorization to the next message.
  return box.tickets.filter(t=>t.from===g.from&&t.to===b.name&&t.created>g.after&&t.created<g.until)
    .sort((a,c)=>a.created-c.created||a.id.localeCompare(c.id))[0]
}
function publicWork(w:Item):PeerWork{
  const {id,source,status,updated,mode,automatic,draft,findings,refs,followup,receipt,error}=w
  return {id,source,status,updated,mode,automatic,draft,findings,refs,followup,receipt,error}
}
function change(w:Item,status:Item['status'],error?:string){
  w.status=status
  w.updated=Date.now()
  w.error=error
}
function task(t:Ticket,box:Mail,b:Owner,revision:number,source:Item['source'],grant?:Owner['delegate']):Item{
  const own=t.from===b.name
  const updated=Date.now()
  return {id:t.id,run:randomUUID(),grant:grant?.id,until:grant?.until,revision,source,mode:grant?.mode??'review',automatic:!!grant,
    status:own&&t.status==='pending'?'waiting':'queued',updated,fingerprint:fingerprint(t),
    expires:Math.min(updated+Math.min(age,t.expires-box.now),grant?.expires??Infinity),
    review:own&&t.answer?digest(t.answer):undefined}
}

// Only these two host-computed counters can cross the relay without a second click.
// A generated sentence, reference or filename is never a valid automatic receipt.
function publishable(w:Item){
  return w.mode==='receipt'&&w.automatic&&!!w.receipt&&validReceipt(w.receipt,w.source)
}

// All durable transitions run under the device lock. A model call never holds
// that lock. Its run id is a single-use claim, checked again after cancellation,
// a device change, a new session revision, a withdrawal or a fresh investigation.
export function workRuntime<B extends Owner>(io:IO<B>,investigate?:Investigate){
  let active:{run:string;controller:AbortController;done:Promise<void>}|undefined
  const stop=(run?:string)=>{if(active&&(!run||active.run===run))active.controller.abort()}
  function drop(b:B,id:string){
    const old=b.work?.find(w=>w.id===id)
    if(old){stop(old.run);b.work=b.work?.filter(w=>w.id!==id)}
  }
  function expire(b:B,rev:number){
    const now=Date.now()
    let dirty=false
    if(b.delegate&&(b.delegate.expires<=now||b.delegate.expires>now+duration||b.delegate.revision!==rev)){
      delete b.delegate;dirty=true
    }
    for(const w of b.work??[]){
      if(w.revision!==rev||w.expires<=now||w.expires>now+age){
        drop(b,w.id);dirty=true
      }else if(w.status==='running'&&w.run!==active?.run){
        change(w,'failed','上次调查被中断，请重新发起。');dirty=true
      }
    }
    return dirty
  }
  function reconcile(b:B,box:Mail){
    let dirty=false
    const next=firstRequest(b,box)
    if(b.delegate&&(!box.peers.includes(b.delegate.from)||box.now>=b.delegate.until||
       next&&(next.status!=='pending'||b.work?.some(w=>w.id===next.id)))){
      delete b.delegate;dirty=true
    }
    for(const w of b.work??[]){
      const t=box.tickets.find(t=>t.id===w.id)
      if(!t||!valid(t,box,b)||fingerprint(t)!==w.fingerprint||!pending(t,w,b)||
          w.automatic&&(!w.until||box.now>=w.until||!w.grant)){
        drop(b,w.id);dirty=true
      }else if(w.status==='waiting'&&t.status==='answered'&&t.answer){
        w.review=digest(t.answer);change(w,'queued');dirty=true
      }else if(w.status==='sending'&&t.status==='answered'){
        change(w,'sent');dirty=true
      }
    }
    return dirty
  }
  function snapshot(b:B,offline=false):{work?:PeerWork[];delegate?:PeerDelegate}{
    const d=b.delegate
    // No ticket, answer or draft when the relay cannot confirm visibility.
    // The owner can still stop their own work or revoke a future delegation.
    const work=offline?b.work?.filter(w=>!terminal(w)).map(({id,source,status,updated,mode})=>
      ({id,source,status,updated,mode})):b.work?.map(publicWork)
    return {work,delegate:d&&{id:d.id,source:d.source,from:d.from,mode:d.mode,expires:d.expires}}
  }
  async function manage(b:B,revision:number,cmd:PeerCommand){
    if(cmd.op==='discard')drop(b,cmd.id)
    else if(cmd.op==='undelegate'){
      if(b.delegate?.id===cmd.id)delete b.delegate
      else{
        const claimed=b.work?.find(w=>w.grant===cmd.id)
        if(!claimed||terminal(claimed))fail(409,'授权状态已变化，请刷新查看结果，已发出的内容无法撤回。')
        drop(b,claimed.id)
      }
    }else{
      if(!investigate)fail(409,'本机尚未启用 Codex 调查。')
      const box=await io.sync(b)
      reconcile(b,box)
      if(cmd.op==='delegate'){
        if(b.delegate)fail(409,'请先撤销上一次调查授权。')
        if(!box.peers.includes(cmd.from))fail(422,'请指定一位小组成员。')
        if(cmd.mode==='receipt'&&cmd.source==='question')fail(422,'仅阅读问答时无法自动返回统计。')
        if((b.work?.length??0)>=limit)fail(409,'本机最多保留 12 项调查，请先清除旧结果。')
        b.delegate={id:randomUUID(),from:cmd.from,source:cmd.source,mode:cmd.mode,after:box.now,until:box.now+duration,
          expires:Date.now()+duration,revision}
      }else{
        const t=box.tickets.find(t=>t.id===cmd.id)
        if(!t||!valid(t,box,b)||t.to===b.name&&t.status!=='pending')fail(409,'当前问题已失效或已答复。')
        const existing=b.work?.find(w=>w.id===t.id)
        if(existing&&!terminal(existing))fail(409,'这项调查已排队，请勿重复提交。')
        if(firstRequest(b,box)?.id===t.id)delete b.delegate
        if(!existing&&(b.work?.length??0)+(b.delegate?1:0)>=limit)fail(409,'本机最多保留 12 项调查，请先清除旧结果。')
        drop(b,t.id)
        b.work=[...b.work??[],task(t,box,b,revision,cmd.source)]
      }
    }
    await io.save(b)
  }
  async function dispatch(b:B,w:Item){
    if(!publishable(w)||!w.receipt||!await io.authorized(b.tenant,b.actor,w.revision)||w.expires<=Date.now())return
    try{
      await io.reply(b,w.id,w.receipt)
      change(w,'sent')
    }catch(e){
      // A lost response may mean success. Keep the identical receipt and id.
      if(![404,409,422].includes((e as {statusCode?:number}).statusCode??0))throw e
      change(w,'failed','对方的请求或授权已变化，未能确认回执。')
    }
    await io.save(b)
  }
  async function finish(run:string,output:Investigation|undefined){
    if(io.signal.aborted)return
    const b=await io.read()
    const w=b?.work?.find(item=>item.run===run&&item.status==='running')
    if(!b||!w)return
    if(w.expires<=Date.now()||!await io.authorized(b.tenant,b.actor,w.revision)){
      drop(b,w.id);await io.save(b);return
    }
    try{
      const box=await io.sync(b)
      if(reconcile(b,box))await io.save(b)
      if(!b.work?.includes(w)||w.expires<=Date.now())return
    }catch{
      change(w,'failed','无法确认工单仍有效，未保存调查结果。请重新调查。')
      await io.save(b);return
    }
    const parsed=result.safeParse(output)
    if(!parsed.success){
      change(w,'failed','Codex 未完成调查。请检查登录、占用或资料范围后重试。')
    }else{
      Object.assign(w,parsed.data)
      if(w.mode==='receipt'&&!publishable(w)){
        delete w.receipt
        change(w,'ready','没有可核实的统计，未自动发送。请检查本机草稿。')
      }else change(w,w.mode==='receipt'?'sending':'ready')
    }
    await io.save(b)
    if(w.status==='sending')await dispatch(b,w)
  }
  async function pump(b:B){
    if(!b.name||!investigate||!b.delegate&&!b.work?.length)return
    const rev=b.delegate?.revision??b.work![0].revision
    if(!await io.authorized(b.tenant,b.actor,rev)){
      stop();delete b.work;delete b.delegate;await io.save(b);return
    }
    if(expire(b,rev))await io.save(b)
    if(!b.delegate&&!b.work?.some(w=>!terminal(w)))return
    const box=await io.sync(b)
    let dirty=reconcile(b,box)
    const grant=b.delegate
    if(grant){
      const t=firstRequest(b,box)
      if(t&&valid(t,box,b)&&grant.expires>Date.now()){
        b.work=[...b.work??[],task(t,box,b,rev,grant.source,grant)]
        delete b.delegate
        dirty=true
      }
    }
    if(dirty)await io.save(b)
    const resend=b.work?.find(w=>w.status==='sending')
    if(resend)await dispatch(b,resend)
    if(active)return
    const w=b.work?.find(w=>w.status==='queued')
    if(!w)return
    const t=box.tickets.find(item=>item.id===w.id)!
    if(!clean(300).safeParse(t.question).success||w.review&&!clean(600).safeParse(t.answer).success){
      change(w,'failed','来信包含受限内容，未发送给 Codex。');await io.save(b);return
    }
    if(!await io.authorized(b.tenant,b.actor,w.revision)||w.expires<=Date.now())return
    change(w,'running')
    await io.save(b)
    const controller=new AbortController()
    const signal=AbortSignal.any([io.signal,controller.signal,AbortSignal.timeout(145_000)])
    const ctx={actor:b.actor,tenant:b.tenant,rev:w.revision}
    const input={source:w.source,question:t.question,answer:w.review?t.answer:undefined}
    const run=w.run
    const perform=investigate
    const done=Promise.resolve().then(()=>perform(ctx,input,signal)).catch(()=>undefined)
      .then(output=>io.exclusive(()=>finish(run,signal.aborted?undefined:output)))
      .catch(()=>{/* An interrupted claim is shown as failed on the next tick. */})
      .finally(()=>{if(active?.run===run)active=undefined})
    active={run,controller,done}
  }
  return {manage,pump,snapshot,expire,reconcile,drop,stop,wait:()=>active?.done}
}
