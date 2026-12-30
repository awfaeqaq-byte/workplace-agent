import {createHash,randomUUID} from 'node:crypto'
import {z} from 'zod'
import {peerModes,peerSources,peerStatuses,type PeerWorkCommand,type PeerWork,type PeerDelegate,type PeerTask} from '../../shared/peer-work.ts'
import {fail,type Context} from '../store.ts'
import {sensitive} from '../chat/content.ts'
import {validReceipt,type Investigation} from './investigate.ts'
import {afterSync,firstArrival,grantDuration,grantWindow} from './arrivals.ts'
import {submitted} from './submissions.ts'

export const label=z.string().regex(/^[a-z][a-z0-9_-]{1,31}$/)
export const asMember={as:label.optional()}
export const workActions=[
  z.strictObject({op:z.literal('investigate'),...asMember,...submitted,id:z.uuid(),source:z.enum(peerSources)}),
  z.strictObject({op:z.literal('discard'),...asMember,id:z.uuid()}),
  z.strictObject({op:z.literal('delegate'),...asMember,...submitted,from:label,source:z.enum(peerSources),mode:z.enum(peerModes)})
    .refine(c=>c.mode!=='receipt'||c.source!=='question'),
  z.strictObject({op:z.literal('undelegate'),id:z.uuid(),...asMember}),
] as const
const time=z.number().int().nonnegative()
const limit=12
const age=24*60*60_000
const withdrawalCheck=60_000
const base={source:z.enum(peerSources),mode:z.enum(peerModes),expires:time,revision:time}
const clean=(max:number)=>z.string().trim().min(1).max(max).refine(x=>x.isWellFormed()&&!sensitive(x))
const result=z.strictObject({draft:clean(600),findings:clean(800),refs:z.array(clean(160)).max(8),
  followup:clean(240).optional(),receipt:clean(300).optional()})
const workItem=z.strictObject({...base,...result.partial().shape,prepared:result.optional(),
  id:z.uuid(),run:z.uuid(),grant:z.uuid().optional(),until:time.optional(),status:z.enum(peerStatuses),updated:time,error:z.string().max(200).optional(),
  standing:z.boolean().optional(),automatic:z.boolean(),fingerprint:z.string().length(64),review:z.string().length(64).optional()})
  .refine(w=>(w.status==='confirming')===!!w.prepared)
export const workFields={
  work:z.array(workItem).max(limit).optional(),
  delegate:z.strictObject({...base,id:z.uuid(),from:label,...grantWindow}).optional(),
}
type Item=z.infer<typeof workItem>
type Owner={tenant:string;actor:Context['actor'];name?:string;work?:Item[];delegate?:z.infer<typeof workFields.delegate>}
export type Ticket={id:string;to:string;from:string;status:'pending'|'answered'|'cancelled';question:string;answer?:string;created:number;expires:number}
export type Mail={tickets:Ticket[];peers:string[];now:number}
export type Investigate=(s:Context,input:{source:PeerWork['source'];question:string;answer?:string},signal:AbortSignal)=>Promise<Investigation>
type IO<B extends Owner>={
  read:()=>Promise<B|undefined>;save:(b:B)=>Promise<void>;sync:(b:B)=>Promise<Mail>
  reply:(b:B,id:string,answer:string)=>Promise<void>
  exclusive:(fn:()=>Promise<void>)=>Promise<void>
  authorized:(tenant:string,actor:string,revision:number)=>Promise<boolean>
  signal:AbortSignal
  claimManual:(b:B,t:Ticket,box:Mail)=>void
  permitsWork:(b:B,w:Item,t:Ticket,box:Mail)=>boolean
}
const digest=(x:string)=>createHash('sha256').update(x).digest('hex')
export const fingerprint=(t:Ticket)=>digest(JSON.stringify([t.from,t.to,t.created,t.expires,t.question]))
const terminal=(w:Item)=>w.status==='ready'||w.status==='sent'||w.status==='failed'
function valid(t:Ticket,box:Mail,b:Owner){
  return t.expires>box.now&&t.created<=box.now&&t.status!=='cancelled'&&t.to!==t.from&&
    (t.from===b.name||t.to===b.name)&&box.peers.includes(t.from===b.name?t.to:t.from)
}
function pending(t:Ticket,w:Item,b:Owner){
  return t.from===b.name?(!w.review||t.status==='answered'&&!!t.answer&&w.review===digest(t.answer)):
    t.status==='pending'||(w.status==='sending'||w.status==='sent')&&!!w.receipt&&t.answer===w.receipt
}
function matches(t:Ticket,w:Item,b:Owner,box:Mail){
  return fingerprint(t)===w.fingerprint&&pending(t,w,b)&&
    (!w.automatic||!!w.until&&box.now<w.until&&!!w.grant)
}
function expired(w:Item,rev:number,now:number){
  return w.revision!==rev||w.expires<=now||w.expires>now+(w.automatic?grantDuration:age)
}
function nextStep(sent:boolean,answered:boolean,w?:Item):Pick<PeerTask,'state'|'detail'>{
  if(!sent&&answered)return {state:'done',detail:'中继已收到答复，请回到工单查看'}
  if(sent&&!answered)return {state:'waiting',detail:w?.status==='waiting'?
    '已委托队友，收到答复后由本机复核':'中继已接收，等待队友答复'}
  switch(w?.status){
    case 'waiting':return {state:'waiting',detail:'已收到答复，等待本机开始复核'}
    case 'queued':return {state:'running',detail:sent?'已收到答复，本机复核已排队':'本机调查已排队'}
    case 'running':return {state:'running',detail:sent?'正在本机复核队友的答复':'正在本机调查队友的问题'}
    case 'confirming':return {state:'waiting',detail:sent?'复核已完成，等待中继核对工单':'调查已完成，等待中继核对工单'}
    case 'ready':return {state:'review',detail:sent?'复核已完成，请核对依据和下一步':'草稿已生成，请核对后再答复'}
    case 'failed':return {state:'failed',detail:'本机调查未完成，请查看原因后重试'}
    case 'sending':return {state:'waiting',detail:'等待中继确认统计回执，请勿重复发送'}
    default:return {state:'review',detail:sent?'队友已答复，请核对原问题与依据':'队友发来问题，请核对后答复'}
  }
}
function firstRequest(b:Owner,box:Mail){
  const g=b.delegate
  if(!g)return
  // A manual answer or withdrawal still consumes the first slot. Never
  // silently move an existing authorization to the next message.
  return firstArrival(g,b.name,box.tickets,box.now)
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
  return w.mode==='receipt'&&w.automatic&&!!w.receipt&&validReceipt(w.receipt,w.source,w.standing)
}

// A prepared result is private to the device. Only a fresh mailbox match can
// move it to the visible fields or enable delivery of a host-computed receipt.
function releaseResult(w:Item){
  Object.assign(w,w.prepared)
  delete w.prepared
  if(w.mode==='receipt'&&!publishable(w)){
    delete w.receipt
    change(w,'ready','没有可核实的统计，未自动发送。请检查本机草稿。')
  }else change(w,w.mode==='receipt'?'sending':'ready')
}

// All durable transitions run under the device lock. A model call never holds
// that lock. Its run id is a single-use claim, checked again after cancellation,
// a device change, a new session revision, a withdrawal or a fresh investigation.
export function workRuntime<B extends Owner>(io:IO<B>,investigate?:Investigate){
  let active:{run:string;controller:AbortController;done:Promise<void>}|undefined
  let lastSync:number|undefined
  const stop=(run?:string)=>{if(active&&(!run||active.run===run))active.controller.abort()}
  async function current(b:B,revision:number){
    if(await io.authorized(b.tenant,b.actor,revision))return true
    stop();delete b.work;delete b.delegate
    await io.save(b)
    return false
  }
  function drop(b:B,id:string){
    const old=b.work?.find(w=>w.id===id)
    if(old){stop(old.run);b.work=b.work?.filter(w=>w.id!==id)}
  }
  function enqueue(b:B,t:Ticket,box:Mail,grant:NonNullable<Owner['delegate']>){
    if(!investigate||b.work?.some(w=>w.id===t.id))return false
    if((b.work?.length??0)+(b.delegate?1:0)>=limit){
      // The relay still holds the answer and the grant retains its claim.
      // Recycle only the oldest confirmed standing delivery, never a draft,
      // manual job, one-shot delegation or a receipt still awaiting delivery.
      const oldest=b.work?.filter(w=>w.standing&&w.automatic&&w.status==='sent')
        .sort((a,b)=>a.updated-b.updated)[0]
      if(!oldest)return false
      drop(b,oldest.id)
    }
    b.work=[...b.work??[],{...task(t,box,b,grant.revision,grant.source,grant),standing:true}]
    return true
  }
  function expire(b:B,rev=b.delegate?.revision??b.work?.[0]?.revision){
    if(rev===undefined)return false
    const now=Date.now()
    let dirty=false
    if(b.delegate&&(b.delegate.expires<=now||b.delegate.expires>now+grantDuration||b.delegate.revision!==rev)){
      delete b.delegate;dirty=true
    }
    for(const w of b.work??[]){
      if(expired(w,rev,now)){
        drop(b,w.id);dirty=true
      }else if(w.status==='running'&&w.run!==active?.run){
        change(w,'failed','上次调查被中断，请重新发起。');dirty=true
      }
    }
    return dirty
  }
  function reconcile(b:B,box:Mail){
    lastSync=Date.now()
    let dirty=false
    const next=firstRequest(b,box)
    if(b.delegate&&(!box.peers.includes(b.delegate.from)||box.now>=b.delegate.until||
       next&&(next.status!=='pending'||b.work?.some(w=>w.id===next.id)))){
      delete b.delegate;dirty=true
    }
    for(const w of b.work??[]){
      const t=box.tickets.find(t=>t.id===w.id)
      if(expired(w,w.revision,lastSync)||!t||!valid(t,box,b)||!matches(t,w,b,box)||
          w.standing&&!io.permitsWork(b,w,t,box)){
        drop(b,w.id);dirty=true
      }else if(w.status==='confirming'){
        releaseResult(w);dirty=true
      }else if(w.status==='waiting'&&t.status==='answered'&&t.answer){
        w.review=digest(t.answer);change(w,'queued');dirty=true
      }else if(w.status==='sending'&&t.status==='answered'){
        change(w,'sent');dirty=true
      }
    }
    return dirty
  }
  // A read must never queue work, claim a delegation or persist a change.
  function visibleWork(b:B,box:Mail,rev:number){
    const now=Date.now()
    return (b.work??[]).filter(w=>{
      const t=box.tickets.find(ticket=>ticket.id===w.id)
      return t&&valid(t,box,b)&&!expired(w,rev,now)&&matches(t,w,b,box)&&
        (!w.standing||io.permitsWork(b,w,t,box))
    })
  }
  function contactWork(b:B,box:Mail,rev:number){
    return visibleWork(b,box,rev).map(w=>{
      // Mirror recovery of interrupted investigations without mutating them.
      if(w.status==='running'&&w.run!==active?.run)return {...w,status:'failed' as const}
      if(w.status==='confirming'){
        const copy={...w}
        releaseResult(copy)
        return copy
      }
      return w
    })
  }
  // The relay has no reply timestamp. Only use a known local update or the
  // original request time; never replace either with the polling time.
  function tasks(b:B,box:Mail,rev:number):PeerTask[]{
    const items:PeerTask[]=[]
    const available=visibleWork(b,box,rev)
    for(const t of box.tickets){
      if(!valid(t,box,b)||!t.question.trim()||(t.status==='answered')!==!!t.answer?.trim())continue
      const sent=t.from===b.name
      const work=available.find(w=>w.id===t.id)
      const step=work?.status==='running'&&work.run!==active?.run?
        {state:'failed' as const,detail:'上次调查已中断，请重新发起'}:nextStep(sent,t.status==='answered',work)
      items.push({id:'peer:'+t.id,source:'peer',title:(sent?'向队友提问':'队友来信')+' · '+t.id.slice(0,6),
        href:'#/handoff?peers=1&ticket='+t.id,updatedAt:work?.updated??t.created,expiresAt:t.expires,...step})
    }
    return items
  }
  function snapshot(b:B,offline=false):{work?:PeerWork[];delegate?:PeerDelegate}{
    const d=b.delegate
    // No ticket, answer or draft when the relay cannot confirm visibility.
    // The owner can still stop their own work or revoke a future delegation.
    const work=offline?b.work?.filter(w=>!terminal(w)).map(({id,source,status,updated,mode})=>
      ({id,source,status,updated,mode})):b.work?.map(publicWork)
    return {work,delegate:d&&{id:d.id,source:d.source,from:d.from,mode:d.mode,expires:d.expires}}
  }
  // The caller commits this change together with its local retry receipt.
  async function manage(b:B,revision:number,cmd:PeerWorkCommand){
    if(cmd.op==='discard')drop(b,cmd.id)
    else if(cmd.op==='undelegate'){
      if(b.delegate?.id===cmd.id)delete b.delegate
      else{
        const claimed=b.work?.find(w=>w.grant===cmd.id)
        if(!claimed||claimed.standing||terminal(claimed))fail(409,'授权状态已变化，请刷新查看结果，已发出的内容无法撤回。')
        drop(b,claimed.id)
      }
    }else{
      if(!investigate)fail(409,'本机尚未启用 Codex 调查。')
      const box=await io.sync(b)
      if(!await current(b,revision))fail(409,'身份已更新，请刷新后重试。')
      reconcile(b,box)
      if(cmd.op==='delegate'){
        if(b.delegate)fail(409,'请先撤销上一次调查授权。')
        if(!box.peers.includes(cmd.from))fail(422,'请指定一位小组成员。')
        if(cmd.mode==='receipt'&&cmd.source==='question')fail(422,'仅阅读问答时无法自动返回统计。')
        if((b.work?.length??0)>=limit)fail(409,'本机最多保留 12 项调查，请先清除旧结果。')
        b.delegate={id:randomUUID(),from:cmd.from,source:cmd.source,mode:cmd.mode,revision,
          ...afterSync(box,cmd.from,cmd.attempt?.issuedAt)}
      }else{
        const t=box.tickets.find(t=>t.id===cmd.id)
        if(!t||!valid(t,box,b)||t.to===b.name&&t.status!=='pending')fail(409,'当前问题已失效或已答复。')
        const existing=b.work?.find(w=>w.id===t.id)
        if(existing&&!terminal(existing))fail(409,'这项调查已排队，请勿重复提交。')
        if(firstRequest(b,box)?.id===t.id)delete b.delegate
        if(!existing&&(b.work?.length??0)+(b.delegate?1:0)>=limit)fail(409,'本机最多保留 12 项调查，请先清除旧结果。')
        io.claimManual(b,t,box)
        drop(b,t.id)
        b.work=[...b.work??[],task(t,box,b,revision,cmd.source)]
      }
    }
  }
  async function dispatch(b:B,w:Item){
    if(!publishable(w)||!w.receipt||!await current(b,w.revision)||w.expires<=Date.now())return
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
    if(!await current(b,w.revision))return
    if(expired(w,w.revision,Date.now())){
      drop(b,w.id);await io.save(b);return
    }
    const parsed=result.safeParse(output)
    if(!parsed.success){
      change(w,'failed','Codex 未完成调查。请检查登录、占用或资料范围后重试。')
      await io.save(b);return
    }
    // Persist before touching the network. A disconnect or restart now
    // resumes verification of this run, never the model call itself.
    w.prepared=parsed.data
    change(w,'confirming')
    await io.save(b)
    const box=await io.sync(b)
    if(!await current(b,w.revision))return
    if(reconcile(b,box))await io.save(b)
    if(b.work?.includes(w)&&w.status==='sending')await dispatch(b,w)
  }
  async function pump(b:B){
    if(!b.name||!investigate||!b.delegate&&!b.work?.length)return
    const rev=b.delegate?.revision??b.work![0].revision
    if(!await current(b,rev))return
    // A closed browser would otherwise retain withdrawn results until local
    // expiry. Check at most once a minute while only completed work remains.
    const elapsed=lastSync===undefined?Infinity:Date.now()-lastSync
    if(!b.delegate&&b.work?.every(terminal)&&elapsed>=0&&elapsed<withdrawalCheck)return
    const box=await io.sync(b)
    if(!await current(b,rev))return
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
      .catch(()=>{/* A persisted result resumes on the next tick. Unfinished calls fail closed. */})
      .finally(()=>{if(active?.run===run)active=undefined})
    active={run,controller,done}
  }
  return {manage,enqueue,pump,snapshot,tasks,contactWork,expire,reconcile,drop,stop,wait:()=>active?.done}
}
