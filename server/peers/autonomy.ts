import {randomUUID} from 'node:crypto'
import {z} from 'zod'
import {peerSources,type PeerTask} from '../../shared/peer-work.ts'
import type {PeerAutonomy,PeerAutonomyCommand,PeerAutonomyItem} from '../../shared/peer-autonomy.ts'
import {fail} from '../store.ts'
import {afterSync,firstArrival,grantDuration,grantWindow} from './arrivals.ts'
import {followFields,followStatus,livePlan,nextFollowUp,reconcilePlans,stopFollowUp} from './follow-up.ts'
import {judgePeer} from './judgment.ts'
import {submitted} from './submissions.ts'
import {asMember,fingerprint,label,workFields,type Mail,type Ticket} from './work.ts'

export const autonomyActions=[
  z.strictObject({op:z.literal('autonomy'),...asMember,...submitted,from:label,source:z.enum(peerSources),id:z.uuid().optional()}),
  z.strictObject({op:z.literal('stopAutonomy'),...asMember,id:z.uuid()}),
  z.strictObject({op:z.literal('stopFollowUp'),...asMember,id:z.uuid()}),
] as const

const time=z.number().int().nonnegative()
const limit=8
const claim=z.strictObject({
  id:z.uuid(),hash:z.string().length(64),updated:time,
  status:z.enum(['new','reply','sent','work','review']),
})
const grant=z.strictObject({
  id:z.uuid(),from:label,source:z.enum(peerSources),revision:time,expires:time,...grantWindow,
  claims:z.array(claim).max(limit),
})
export const autonomyFields={grants:z.array(grant).max(8).optional(),...followFields}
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
const live=(x:{revision:number;expires:number},rev:number,now=Date.now())=>
  x.revision===rev&&x.expires>now&&x.expires<=now+grantDuration
const within=(g:Grant,box:Mail)=>box.peers.includes(g.from)&&box.now>=g.after&&box.now<g.until
const open=(c:Claim)=>c.status==='reply'||c.status==='new'

function incoming(b:Device,g:Grant,c:Claim,box:Mail){
  return box.tickets.find(t=>t.id===c.id&&t.from===g.from&&t.to===b.name&&t.created<=box.now&&
    t.expires>box.now&&t.status!=='cancelled'&&fingerprint(t)===c.hash)
}
function reserve(g:Grant,t:Ticket){
  const c:Claim={id:t.id,hash:fingerprint(t),status:'new',updated:Date.now()}
  g.claims.push(c)
  return c
}
// A local user who starts a manual investigation has already taken over
// that message. A later discard must not return it to the automatic queue.
export function claimManual(b:Device,t:Ticket,box:Mail){
  const g=b.grants?.find(g=>g.from===t.from&&within(g,box))
  if(!g||t.to!==b.name)return
  const c=g.claims.find(c=>c.id===t.id)
  if(c){c.status='review';return}
  if(g.claims.length<limit&&firstArrival(g,b.name,[t],box.now))reserve(g,t).status='review'
}

export function permitsWork(b:Device,w:NonNullable<Device['work']>[number],t:Ticket,box:Mail){
  const g=b.grants?.find(g=>g.id===w.grant&&g.from===t.from)
  if(!g||!live(g,w.revision)||!within(g,box)||t.to!==b.name||
     !g.claims.some(c=>c.id===t.id&&c.hash===w.fingerprint&&c.status==='work'))return false
  const result=judgePeer(t.question,g.source,b.name!)
  return result.kind==='investigate'&&result.source===w.source
}

function progress(b:Device,g:Grant,c:Claim,box:Mail):PeerAutonomyItem|undefined{
  const t=incoming(b,g,c,box)
  if(!t)return
  const w=b.work?.find(w=>w.grant===g.id&&w.id===t.id)
  const item=(state:PeerAutonomyItem['state'],detail:string):PeerAutonomyItem=>
    ({id:t.id,peer:g.from,state,detail,updated:w?.updated??c.updated})
  const result=judgePeer(t.question,g.source,b.name!)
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
  if(box)for(const g of grants)for(const c of g.claims){
    const item=progress(b,g,c,box)
    if(item)items.push(item)
  }
  for(const p of plans){
    const item=followStatus(b,p,box)
    if(item)items.push(item)
  }
  return {grants:grants.map(({id,from,source,expires,claims})=>({id,from,source,expires,remaining:limit-claims.length})),items}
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
    if(b.grants?.some(g=>g.from===cmd.from)||b.delegate?.from===cmd.from||b.permit?.from===cmd.from)
      fail(409,'请先关闭该联系人的原有授权。')
    if((b.grants?.length??0)>=8)fail(409,'最多同时为 8 位联系人开启自主协作。')
    const g:Grant={id:randomUUID(),from:cmd.from,source:cmd.source,revision:rev,claims:[],
      ...afterSync(box,cmd.from,cmd.attempt?.issuedAt)}
    if(cmd.id){
      const t=box.tickets.find(t=>t.id===cmd.id&&t.status==='pending'&&t.to===b.name&&t.from===g.from&&
        t.created<=box.now&&t.expires>box.now)
      if(!t||b.work?.some(w=>w.id===cmd.id))fail(409,'这条来信已变化或已有调查，请刷新后重新选择。')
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
    const result=judgePeer(t.question,g.source,b.name!)
    c.updated=Date.now()
    if(b.work?.some(w=>w.id===t.id)||result.kind==='review')c.status='review'
    else if(result.kind==='investigate'){
      c.status=io.enqueue(b,t,box,{...g,source:result.source,mode:'receipt'})?'work':'review'
    }else{
      c.status='reply'
      return deliver(b,'reply',{id:t.id,answer:result.answer},g,ok=>{c.status=ok?'sent':'review'})
    }
    await io.save(b)
  }
  async function pump(b:B){
    const rev=b.grants?.[0]?.revision??b.followUps?.[0]?.revision
    if(rev===undefined||!b.name||!b.grants?.some(g=>g.claims.length<limit||g.claims.some(open))&&
      !b.followUps?.some(livePlan))return
    if(!await authorized(b,rev))return
    const box=await io.sync(b)
    if(!await authorized(b,rev))return
    if(reconcile(b,box))await io.save(b)
    const next=nextFollowUp(b,box)
    if(next)return deliver(b,'ask',next.fields,next.plan,next.finish)
    // Bound the work of a single wake. Messages left for a human also count
    // against the per-contact budget and cannot re-trigger on later polls.
    for(const g of b.grants??[]){
      if(!live(g,rev))continue
      const active=g.claims.find(open)
      if(active)return handle(b,box,g,active,incoming(b,g,active,box)!)
      if(g.claims.length===limit)continue
      const t=firstArrival(g,b.name,box.tickets,box.now,t=>t.status==='pending'&&!g.claims.some(c=>c.id===t.id))
      if(t)return handle(b,box,g,reserve(g,t),t)
    }
  }
  return {manage,expire,reconcile,pump}
}
