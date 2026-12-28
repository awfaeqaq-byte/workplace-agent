import {randomUUID} from 'node:crypto'
import {setTimeout as wait} from 'node:timers/promises'
import type {FastifyInstance,FastifyRequest} from 'fastify'
import type {Pool} from 'pg'
import {z} from 'zod'
import {teamRoles,type TeamRole} from '../../shared/team.ts'
import {fragments} from '../../shared/meeting-desk.ts'
import {guestLimits,type GuestCard,type GuestCommand,type GuestStatus,type GuestView,type Passage} from '../../shared/meeting-guests.ts'
import {sensitive} from '../chat/content.ts'
import {fail,setScope,type Client,type Context} from '../store.ts'
import {otherTeamRoles,withTeamRoster,type MemberDevice as Device} from '../team/roster.ts'
import {checkParticipantJob,type Room} from './room.ts'

type Invitation={
  id:string;rev:number;request:string;recipient:TeamRole;devices:string[];acceptedBy?:string;checkedJob?:string
  count:number;excerpts:string[];offeredAt:number;expires:number;state:GuestStatus
}
export type Sharing={host:Context;lines:Passage[];sent:Invitation[]}
type Hosted=Room&{sharing:Sharing}
const positive=z.number().int().positive()
const consent={id:z.uuid(),rev:positive,confirmed:z.literal(true)}
const schema=z.discriminatedUnion('op',[
  z.strictObject({...consent,op:z.literal('offer'),request:z.uuid(),role:z.enum(teamRoles),
    lines:z.array(z.uuid()).min(1).max(guestLimits.max).refine(ids=>new Set(ids).size===ids.length),
    minutes:z.union([z.literal(1),z.literal(5),z.literal(15),z.literal(30)])}),
  z.strictObject({...consent,op:z.enum(['accept','decline','revoke','leave'])}),
  z.strictObject({...consent,op:z.literal('check'),job:z.uuid(),jobRev:positive})
])
const active=(g:Invitation)=>g.state==='offered'||g.state==='joined'
const iso=(time:number)=>new Date(time).toISOString()
const self=(r:Hosted,s:Context)=>r.sharing.host.device===s.device&&r.sharing.host.rev===s.rev
const invited=(g:Invitation,s:Context)=>s.actor===g.recipient&&!!s.device&&
  (g.acceptedBy?g.acceptedBy===s.device:g.devices.includes(s.device))
const present=(g:Invitation,devices:Device[],now:number)=>devices.some(d=>
  d.actor===g.recipient&&d.expires.getTime()>now&&(g.acceptedBy?g.acceptedBy===d.id:g.devices.includes(d.id)))
const valid=(r:Room,s:Context,devices:Device[],now:number):r is Hosted=>{
  const host=r.sharing?.host
  return !!host&&host.tenant===s.tenant&&r.view.state==='listening'&&Date.parse(r.view.expires)>now&&
    devices.some(d=>d.id===host.device&&d.rev===host.rev&&d.actor===host.actor&&d.expires.getTime()>now)
}
function close(g:Invitation,state:GuestStatus){
  g.rev++;g.state=state;g.excerpts=[];delete g.checkedJob
}
export type GuestWake=(tenant:string,devices:ReadonlySet<string>)=>void
const audience=(g:Invitation)=>g.acceptedBy?[g.acceptedBy]:g.devices

// Wake only the devices that could see a changed card. An acceptance also
// removes the offer from the other original devices. A check is private.
export function guestsChanged(before:Sharing|undefined,after:Sharing|undefined,wake?:GuestWake){
  const host=before?.host??after?.host
  if(!wake||!host?.device)return
  const devices=new Set<string>()
  const previous=new Map(before?.sent.map(g=>[g.id,g]))
  const next=new Map(after?.sent.map(g=>[g.id,g]))
  for(const id of new Set([...previous.keys(),...next.keys()])){
    const old=previous.get(id),current=next.get(id)
    if(old?.state===current?.state){
      if(old?.checkedJob!==current?.checkedJob&&current?.acceptedBy)devices.add(current.acceptedBy)
      continue
    }
    const visible=old&&active(old)?old:current&&active(current)?current:undefined
    if(!visible)continue
    devices.add(host.device)
    for(const device of audience(visible))devices.add(device)
  }
  if(devices.size)wake(host.tenant,devices)
}

export function expireInvitations(sharing:Sharing,now:number,wake?:GuestWake){
  const devices=new Set<string>()
  for(const g of sharing.sent)if(active(g)&&now>=g.expires){
    for(const device of audience(g))devices.add(device)
    close(g,'expired')
  }
  if(devices.size&&sharing.host.device){
    devices.add(sharing.host.device)
    wake?.(sharing.host.tenant,devices)
  }
}

// Store only complete, short statements from final captions, never the
// original batch. Reject credentials, URLs, invisible controls and markup.
export function appendPassages(sharing:Sharing,raw:string){
  for(const part of fragments(raw)){
    const text=(part.speaker?part.speaker+'：':'')+part.text
    if(text.length>guestLimits.chars||sensitive(text)||/[\p{Cc}\p{Cf}<>]|https?:|www\.|密码|口令|令牌|密钥|邀请码|恢复码|配对码|验证码|凭证号|cookie|bearer|api[-_ ]?key|token|password|secret|N[XR](?:-[A-F0-9]{5}){4}|[a-f0-9]{24}|[\w-]{12,}\.[\w-]{12,}\.[\w-]{10,}/iu.test(text.normalize('NFKC')))continue
    sharing.lines.push({id:randomUUID(),text})
  }
  sharing.lines=sharing.lines.slice(-guestLimits.recent)
}

function offer(r:Hosted,s:Context,cmd:Extract<GuestCommand,{op:'offer'}>,devices:Device[],now:number){
  if(cmd.rev!==r.view.rev)fail(409,'字幕已更新，请重新核对预览。')
  const candidates=devices.filter(d=>d.actor===cmd.role&&d.expires.getTime()>now).map(d=>d.id)
  if(!candidates.length||cmd.role===s.actor)fail(422,'请选择本工作区已有有效设备的其他岗位。')
  const sharing=r.sharing
  if(sharing.sent.some(g=>g.request===cmd.request))fail(409,'这份邀请已处理，请重新确认后再发出。')
  const excerpts=sharing.lines.filter(line=>cmd.lines.includes(line.id)).map(line=>line.text)
  if(excerpts.length!==cmd.lines.length)fail(409,'选段已不在本场可选范围内。')
  if(sharing.sent.length>=guestLimits.offers)fail(422,'已达本场邀请上限。')
  if(sharing.sent.some(g=>g.recipient===cmd.role&&active(g)))fail(409,'这个岗位已有邀请。请先撤回，再确认新的分享范围。')
  sharing.sent.unshift({id:randomUUID(),request:cmd.request,rev:1,state:'offered',recipient:cmd.role,devices:candidates,
    count:excerpts.length,excerpts,offeredAt:now,expires:Math.min(now+cmd.minutes*60000,Date.parse(r.view.expires))})
}

function card(g:Invitation,peer:TeamRole,sender:boolean):GuestCard{
  // Sender never receives recipient job identifiers or evidence. Recipient
  // never receives room, caption or owner-job identifiers, even after joining.
  return {id:g.id,rev:g.rev,state:g.state,count:g.count,peer,expires:iso(g.expires),
    ...(active(g)&&(sender||g.state==='joined')?{excerpts:[...g.excerpts]}:{}),
    ...(!sender&&g.state==='joined'&&g.checkedJob?{checkedJob:g.checkedJob}:{})}
}

export function registerGuests(app:FastifyInstance,pool:Pool,identity:(req:FastifyRequest)=>Promise<Context>,
  rooms:Map<string,Room>,busy:Set<string>,sweep:()=>void,wake?:GuestWake){
  // The membership lock and device rows fence a concurrent revoke against a
  // check. Switch to the recipient's RLS role before reading a single job.
  async function withRoster<T>(s:Context,fn:(c:Client,devices:Device[])=>Promise<T>){
    return withTeamRoster(pool,s,fn)
  }
  async function view(s:Context,invitation?:string):Promise<GuestView>{
    sweep()
    const result:GuestView={enabled:!!s.device,now:iso(Date.now()),roles:[],incoming:[],outgoing:[]}
    if(!s.device)return result
    return withRoster(s,async(_c,devices)=>{
      const now=Date.now()
      result.now=iso(now)
      for(const r of rooms.values()){
        if(!valid(r,s,devices,now))continue
        if(self(r,s)){
          if(invitation)continue
          result.roles=otherTeamRoles(devices,s,now)
          result.stage={id:r.view.id,rev:r.view.rev,expires:r.view.expires,lines:r.sharing.lines.map(l=>({...l}))}
          result.outgoing=r.sharing.sent.map(g=>{
            const status=active(g)&&!present(g,devices,now)?'left':active(g)&&g.expires<=now?'expired':g.state
            return card({...g,state:status},g.recipient,true)
          })
        }else for(const g of r.sharing.sent){
          if(invitation&&invitation!==g.id)continue
          if(!invited(g,s)||g.expires<=now||!active(g))continue
          result.incoming.push(card(g,r.sharing.host.actor as TeamRole,false))
        }
      }
      return result
    })
  }

  async function act(s:Context,cmd:GuestCommand){
    if(!s.device)fail(403)
    sweep()
    const entry=[...rooms].find(([,r])=>r.sharing?.host.tenant===s.tenant&&(
      cmd.op==='offer'?r.view.id===cmd.id&&r.sharing.host.device===s.device:
      r.sharing.sent.some(g=>g.id===cmd.id&&(cmd.op==='revoke'?r.sharing?.host.device===s.device:invited(g,s)))))
    if(!entry)fail(404)
    const [key]=entry
    // A short, in-flight acceptance or caption should not force the issuer
    // to repeat a revocation. Always re-read the room after waiting.
    if(cmd.op==='revoke'){
      const limit=Date.now()+2500
      while(busy.has(key)&&Date.now()<limit)await wait(15)
    }
    if(busy.has(key))fail(409,'本场正在更新，请刷新后重试。')
    const original=rooms.get(key)
    if(!original)fail(404)
    busy.add(key)
    try{
      const copy=structuredClone(original)
      await withRoster(s,async(c,devices)=>{
        const now=Date.now()
        if(!valid(copy,s,devices,now))fail(404)
        expireInvitations(copy.sharing,now)
        if(cmd.op==='offer'){
          if(!self(copy,s))fail(404)
          for(const g of copy.sharing.sent)if(active(g)&&!present(g,devices,now))close(g,'left')
          return offer(copy,s,cmd,devices,now)
        }
        const g=copy.sharing.sent.find(g=>g.id===cmd.id)
        if(!g||!active(g))fail(409,'邀请已处理、过期或撤销。')
        // An accept can race the host's withdrawal during the polling window.
        // An invitation's audience and passages are immutable. Acceptance must
        // never defeat a concurrent revocation of that very same invitation.
        const acceptedWhileRevoking=cmd.op==='revoke'&&self(copy,s)&&g.state==='joined'&&cmd.rev===1&&g.rev===2
        if(cmd.rev!==g.rev&&!acceptedWhileRevoking)fail(409,'邀请已更新，请刷新后再试。')
        if(cmd.op==='revoke'&&self(copy,s))return close(g,'revoked')
        if(!invited(g,s))fail(404)
        if(cmd.op==='decline'&&g.state==='offered')return close(g,'declined')
        if(cmd.op==='accept'&&g.state==='offered'){
          g.rev++;g.acceptedBy=s.device;g.state='joined';return
        }
        if(cmd.op==='leave'&&g.state==='joined')return close(g,'left')
        if(cmd.op==='check'&&g.state==='joined'&&!g.checkedJob){
          await setScope(c,s.tenant,'live-'+s.actor)
          await checkParticipantJob(c,cmd.job,cmd.jobRev,g.expires)
          if(Date.now()>=g.expires)fail(409,'授权已过期，未提交复查。')
          g.checkedJob=cmd.job
          return
        }
        fail(409,'请核对当前参会状态。每份邀请仅可复查一次。')
      })
      if(rooms.get(key)!==original)fail(409,'本次会议已失效。')
      rooms.set(key,copy)
      guestsChanged(original.sharing,copy.sharing,wake)
    }finally{busy.delete(key)}
  }
  const selection=z.strictObject({invitation:z.uuid().optional()})
  function selected(req:FastifyRequest){
    const query=selection.safeParse(req.query)
    if(!query.success)fail(422,'请选择一份会议邀请。')
    if(query.data.invitation&&!req.headers['x-workspace-scope'])fail(409,'请确认本设备的工作区。')
    return query.data.invitation
  }
  app.get('/v1/meetings/guests',async(req,reply)=>{
    reply.header('Cache-Control','private, no-store')
    return view(await identity(req),selected(req))
  })
  app.post('/v1/meetings/guests',{bodyLimit:2048},async(req,reply)=>{
    reply.header('Cache-Control','private, no-store')
    const parsed=schema.safeParse(req.body)
    if(!parsed.success)fail(422,'请确认接收岗位、选段范围和有效期。')
    const s=await identity(req)
    const invitation=selected(req)
    if(invitation&&(parsed.data.id!==invitation||parsed.data.op==='offer'||parsed.data.op==='revoke'))
      fail(422,'请仅处理当前收到的邀请。')
    await act(s,parsed.data)
    return view(s,invitation)
  })
  async function pending(s:Context){
    if(!s.device||!rooms.size)return []
    sweep()
    return withRoster(s,async(_c,devices)=>{
      const result:{id:string;at:string}[]=[]
      const now=Date.now()
      for(const r of rooms.values())if(valid(r,s,devices,now))
        for(const g of r.sharing.sent)if(g.state==='offered'&&g.expires>now&&invited(g,s))
          result.push({id:g.id,at:iso(g.offeredAt)})
      return result
    })
  }
  return {pending,count:async(s:Context)=>(await pending(s)).length}
}
