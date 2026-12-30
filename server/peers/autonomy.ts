import {randomUUID} from 'node:crypto'
import {z} from 'zod'
import {peerSources,type PeerTask} from '../../shared/peer-work.ts'
import {peerDay,peerTerms,peerWindows,type PeerAutonomy,type PeerAutonomyCommand,type PeerAutonomyItem,type PeerTerm} from '../../shared/peer-autonomy.ts'
import {fail} from '../store.ts'
import {afterSync,firstArrival,grantDuration,grantWindow} from './arrivals.ts'
import {followFields,followStatus,livePlan,nextFollowUp,reconcilePlans,stopFollowUp} from './follow-up.ts'
import {judgePeer} from './judgment.ts'
import {submitted} from './submissions.ts'
import {asMember,fingerprint,label,workFields,type Mail,type Ticket} from './work.ts'

export const autonomyActions=[
  z.strictObject({op:z.literal('autonomy'),...asMember,...submitted,from:label,source:z.enum(peerSources),term:z.enum(peerTerms).optional(),id:z.uuid().optional()})
    .refine(cmd=>cmd.term!=='ticket'||!!cmd.id),
  z.strictObject({op:z.literal('stopAutonomy'),...asMember,id:z.uuid()}),
  z.strictObject({op:z.literal('stopFollowUp'),...asMember,id:z.uuid()}),
] as const

const time=z.number().int().nonnegative()
// An older grant has no term. Preserve its eight original slots, including
// manual reviews, as well as the original set of accepted questions.
const legacyLimit=8
const mailboxSize=200
const claim=z.strictObject({
  id:z.uuid(),hash:z.string().length(64),updated:time,ticketUntil:time.optional(),chargedAt:time.optional(),
  status:z.enum(['new','reply','sent','work','review']),
})
const grant=z.strictObject({
  id:z.uuid(),from:label,source:z.enum(peerSources),revision:time,expires:time,...grantWindow,
  term:z.enum(peerTerms).optional(),claims:z.array(claim).max(mailboxSize+peerWindows.month.limit),
}).refine(g=>g.term!=='ticket'||g.claims.length===1)
const standingLimit=8
export const autonomyFields={
  grants:z.array(grant).max(mailboxSize+standingLimit).refine(gs=>gs.filter(g=>g.term!=='ticket').length<=standingLimit).optional(),
  ...followFields,
}
const schema=z.object({...autonomyFields,...workFields})
type Device=z.infer<typeof schema>&{name?:string;tenant:string;actor:string;permit?:{from:string}}
type Grant=z.infer<typeof grant>
type Claim=z.infer<typeof claim>
type IO<B extends Device>={
  sync:(b:B)=>Promise<Mail>;save:(b:B)=>Promise<void>
  authorized:(tenant:string,actor:string,revision:number)=>Promise<boolean>
  post:(b:B,op:'ask'|'reply',fields:object)=>Promise<void>
  enqueue:(b:B,t:Ticket,box:Mail,g:NonNullable<B['delegate']>)=>boolean
  drop:(b:B,id:string)=>void
}
const live=(x:{revision:number;expires:number;term?:PeerTerm},rev:number,now=Date.now())=>
  x.revision===rev&&x.expires>now&&x.expires<=now+(x.term?peerWindows[x.term].duration:grantDuration)
function budget(g:Grant,now=Date.now()){
  if(!g.term)return {remaining:Math.max(0,legacyLimit-g.claims.length)}
  const charges=g.claims.flatMap(c=>c.chargedAt!==undefined&&c.chargedAt>now-peerDay?[c.chargedAt]:[])
  const remaining=Math.max(0,peerWindows[g.term].limit-charges.length)
  const refill=remaining===0?Math.min(...charges)+peerDay:undefined
  return {remaining,refillAt:refill&&refill<g.expires?refill:undefined}
}
// A ticket grant has exactly one pre-reserved claim. Neither a failure nor
// the withdrawal of that ticket can move the grant to another message.
const available=(g:Grant)=>g.term!=='ticket'&&budget(g).remaining>0&&g.claims.length<mailboxSize+peerWindows.month.limit
// Keep handoffs until their ticket expires. A used slot can outlive a ticket
// processed just before its expiry, so keep the timestamp until refill.
function compact(g:Grant,box:Mail){
  if(!g.term||g.term==='ticket')return false
  const cutoff=Date.now()-peerDay
  const retained=g.claims.filter(c=>!c.ticketUntil||c.ticketUntil>box.now||c.chargedAt!==undefined&&c.chargedAt>cutoff)
  if(retained.length===g.claims.length)return false
  g.claims=retained
  return true
}
const within=(g:Grant,box:Mail)=>box.peers.includes(g.from)&&box.now>=g.after&&box.now<g.until
const open=(c:Claim)=>c.status==='reply'||c.status==='new'

function incoming(b:Device,g:Grant,c:Claim,box:Mail){
  return box.tickets.find(t=>t.id===c.id&&t.from===g.from&&t.to===b.name&&t.created<=box.now&&
    t.expires>box.now&&t.status!=='cancelled'&&fingerprint(t)===c.hash)
}
function reserve(g:Grant,t:Ticket){
  const c:Claim={id:t.id,hash:fingerprint(t),status:'new',updated:Date.now(),ticketUntil:t.expires}
  g.claims.push(c)
  return c
}
// A local user who starts a manual investigation has already taken over
// that message. A later discard must not return it to the automatic queue.
export function claimManual(b:Device,t:Ticket,box:Mail){
  const g=b.grants?.find(g=>g.from===t.from&&within(g,box)&&(g.term!=='ticket'||g.claims[0].id===t.id))
  if(!g||t.to!==b.name)return
  compact(g,box)
  const c=g.claims.find(c=>c.id===t.id)
  if(c){c.status='review';return}
  if((g.term||available(g))&&firstArrival(g,b.name,[t],box.now))reserve(g,t).status='review'
}

export function permitsWork(b:Device,w:NonNullable<Device['work']>[number],t:Ticket,box:Mail){
  const g=b.grants?.find(g=>g.id===w.grant&&g.from===t.from)
  if(!g||!live(g,w.revision)||!within(g,box)||t.to!==b.name||
     !g.claims.some(c=>c.id===t.id&&c.hash===w.fingerprint&&c.status==='work'))return false
  const result=judgePeer(t.question,g.source,b.name!,!!g.term)
  return result.kind==='investigate'&&result.source===w.source
}

function progress(b:Device,g:Grant,c:Claim,box:Mail):PeerAutonomyItem|undefined{
  const t=incoming(b,g,c,box)
  if(!t)return
  const w=b.work?.find(w=>w.grant===g.id&&w.id===t.id)
  const item=(state:PeerAutonomyItem['state'],detail:string):PeerAutonomyItem=>
    ({id:t.id,peer:g.from,state,detail,updated:w?.updated??c.updated,
      ...(g.term==='ticket'&&state==='thinking'?{stopId:g.id}:{})})
  const result=judgePeer(t.question,g.source,b.name!,!!g.term)
  if(t.answer){
    if(c.status==='work'&&t.answer===w?.receipt)return item('sent','已回复本机核实的统计')
    if((c.status==='reply'||c.status==='sent')&&'answer' in result&&t.answer===result.answer)
      return item('sent',result.kind==='identity'?'已回复公开身份介绍':'已询问对方要核对的统计范围')
    return item('done','这条来信已有答复')
  }
  if(c.status==='work'){
    if(!w)return item('review','调查已停止，请本人处理')
    if(w.status==='failed'||w.status==='ready')return item('review','未能核实全部统计，请本人处理')
    return item('thinking','正在调查并核对回执')
  }
  if(c.status==='review')return item('review',result.kind==='review'?result.reason:'管家未自动答复，请本人处理')
  return item('thinking','正在核对来信与授权')
}

export function autonomySnapshot(b:Device,rev:number,box?:Mail):PeerAutonomy|undefined{
  const grants=b.grants?.filter(g=>live(g,rev)&&(!box||within(g,box)))??[]
  const plans=b.followUps?.filter(p=>live(p,rev))??[]
  if(!grants.length&&!plans.length)return
  const items:PeerAutonomyItem[]=[]
  for(const g of grants)for(const c of g.claims){
    if(box){
      const item=progress(b,g,c,box)
      if(item)items.push(item)
    }else if(g.term==='ticket'&&open(c)){
      items.push({id:c.id,peer:g.from,state:'thinking',detail:'本机单条授权',updated:c.updated,stopId:g.id})
    }
  }
  for(const p of plans){
    const item=followStatus(b,p,box)
    if(item)items.push(item)
  }
  return {grants:grants.filter(g=>g.term!=='ticket').map(g=>({id:g.id,from:g.from,source:g.source,expires:g.expires,term:g.term,...budget(g)})),items}
}

// A clarification is not the result. Preserve manual review and execution
// states while making an outstanding second turn visible on the root task.
export function projectTasks(tasks:PeerTask[],snapshot?:PeerAutonomy){
  for(const item of snapshot?.items??[]){
    const task=tasks.find(t=>t.id==='peer:'+item.id)
    if(!task||task.state==='failed'||task.state==='running'||item.state==='stopped')continue
    if(item.state==='thinking'&&task.state==='review')task.state='running'
    if(item.state==='sent'&&item.nextId||item.state==='waiting')task.state='waiting'
    if(item.state==='done')task.state='done'
    task.detail=item.detail
    task.updatedAt=Math.max(task.updatedAt,item.updated)
  }
  return tasks
}

export function autonomyRuntime<B extends Device>(io:IO<B>){
  function revoke(b:B,id:string){
    for(const w of b.work??[])if(w.standing&&w.grant===id)io.drop(b,w.id)
    b.grants=b.grants?.filter(g=>g.id!==id)
  }
  function expire(b:B,rev=b.grants?.[0]?.revision??b.followUps?.[0]?.revision){
    if(rev===undefined)return false
    let dirty=false
    for(const g of b.grants??[])if(!live(g,rev)){revoke(b,g.id);dirty=true}
    if(b.followUps?.some(p=>!live(p,rev))){
      b.followUps=b.followUps.filter(p=>live(p,rev));dirty=true
    }
    return dirty
  }
  function reconcile(b:B,box:Mail){
    let dirty=reconcilePlans(b,box)
    for(const g of b.grants??[]){
      if(!within(g,box)){revoke(b,g.id);dirty=true;continue}
      if(compact(g,box))dirty=true
      for(const c of g.claims.filter(open)){
        const t=incoming(b,g,c,box)
        if(t?.status==='pending'&&!b.work?.some(w=>w.id===c.id))continue
        c.status=t?.answer&&c.status==='reply'?'sent':'review'
        c.updated=Date.now();dirty=true
      }
    }
    return dirty
  }
  async function manage(b:B,rev:number,cmd:PeerAutonomyCommand){
    if(cmd.op==='stopFollowUp')return stopFollowUp(b,cmd.id)
    if(cmd.op==='stopAutonomy'){
      if(!b.grants?.some(g=>g.id===cmd.id))fail(409,'授权已变更，请刷新核对。')
      return revoke(b,cmd.id)
    }
    const box=await io.sync(b)
    if(!await io.authorized(b.tenant,b.actor,rev))fail(409,'身份已更新，请刷新后重试。')
    if(!box.peers.includes(cmd.from))fail(422,'请选择小组中的其他管家。')
    if(b.grants?.some(g=>g.term!=='ticket'&&g.from===cmd.from)||b.delegate?.from===cmd.from||b.permit?.from===cmd.from)
      fail(409,'请先关闭该联系人的原有授权。')
    if(cmd.term==='ticket'&&!cmd.id)fail(422,'请选择一条来信。')
    if(cmd.term!=='ticket'&&(b.grants?.filter(g=>g.term!=='ticket').length??0)>=standingLimit)
      fail(409,'最多同时为 8 位联系人开启自主协作。')
    const g:Grant={id:randomUUID(),from:cmd.from,source:cmd.source,revision:rev,claims:[],
      term:cmd.term,...afterSync(box,cmd.from,cmd.attempt?.issuedAt,cmd.term?peerWindows[cmd.term].duration:grantDuration)}
    if(cmd.id){
      const t=box.tickets.find(t=>t.id===cmd.id&&t.status==='pending'&&t.to===b.name&&t.from===g.from&&
        t.created<=box.now&&t.expires>box.now)
      if(!t||b.work?.some(w=>w.id===cmd.id))fail(409,'这条来信已变化或已有调查，请刷新后重新选择。')
      const prior=b.grants?.find(g=>g.term==='ticket'&&g.claims[0].id===t.id)
      if(prior){
        // A discarded investigation no longer has a work record. Only a
        // fresh explicit confirmation may hand the same ticket back.
        const status=prior.claims[0].status
        if(status!=='review'&&status!=='work')fail(409,'管家已接手这条来信。')
        revoke(b,prior.id)
      }
      if(g.term==='ticket'){
        if((b.grants?.filter(g=>g.term==='ticket').length??0)>=mailboxSize)fail(409,'单条授权已满，请稍后再试。')
        delete g.seen
        g.until=Math.min(g.until,t.expires)
        g.expires=Math.min(g.expires,Date.now()+t.expires-box.now)
      }
      reserve(g,t)
    }
    b.grants=[...b.grants??[],g]
  }
  async function authorized(b:B,rev:number){
    if(await io.authorized(b.tenant,b.actor,rev))return true
    for(const g of b.grants??[])revoke(b,g.id)
    delete b.followUps
    await io.save(b)
    return false
  }
  async function deliver(b:B,op:'ask'|'reply',body:object,scope:Grant|NonNullable<B['followUps']>[number],finish:(ok:boolean)=>void){
    // Write the claim / next ticket UUID before sending. Only retry the same
    // operation, after another sync and a fresh owner check.
    await io.save(b)
    if(!await authorized(b,scope.revision)||!live(scope,scope.revision))return
    try{await io.post(b,op,body);finish(true)}
    catch(error){
      if(![409,422,429].includes((error as {statusCode?:number}).statusCode??0))throw error
      finish(false)
    }
    await io.save(b)
  }
  async function handle(b:B,box:Mail,g:Grant,c:Claim,t:Ticket){
    const result=judgePeer(t.question,g.source,b.name!,!!g.term)
    c.updated=Date.now()
    if(b.work?.some(w=>w.id===t.id)||result.kind==='review')c.status='review'
    else if(result.kind==='investigate'){
      // A long-lived contact grant never lengthens a single investigation.
      const expires=Math.min(g.expires,c.updated+grantDuration)
      c.status=io.enqueue(b,t,box,{...g,expires,source:result.source,mode:'receipt'})?'work':'review'
      if(g.term&&c.status==='work')c.chargedAt=c.updated
    }else{
      c.status='reply'
      if(g.term)c.chargedAt??=c.updated
      return deliver(b,'reply',{id:t.id,answer:result.answer},g,ok=>{
        c.status=ok?'sent':'review'
        if(!ok)delete c.chargedAt
      })
    }
    await io.save(b)
  }
  async function pump(b:B){
    const rev=b.grants?.[0]?.revision??b.followUps?.[0]?.revision
    if(rev===undefined||!b.name||!b.grants?.some(g=>available(g)||g.claims.some(open))&&
      !b.followUps?.some(livePlan))return
    if(!await authorized(b,rev))return
    const box=await io.sync(b)
    if(!await authorized(b,rev))return
    if(reconcile(b,box))await io.save(b)
    const next=nextFollowUp(b,box)
    if(next)return deliver(b,'ask',next.fields,next.plan,next.finish)
    // Process one ticket per wake. A recorded review never re-enters the queue.
    for(const g of b.grants??[]){
      if(!live(g,rev))continue
      const active=g.claims.find(open)
      if(active)return handle(b,box,g,active,incoming(b,g,active,box)!)
      if(!available(g))continue
      const t=firstArrival(g,b.name,box.tickets,box.now,t=>t.status==='pending'&&!g.claims.some(c=>c.id===t.id))
      if(t)return handle(b,box,g,reserve(g,t),t)
    }
  }
  return {manage,expire,reconcile,pump}
}
