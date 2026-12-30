import {randomUUID} from 'node:crypto'
import {setTimeout as wait} from 'node:timers/promises'
import type {FastifyInstance,FastifyRequest} from 'fastify'
import type {Pool} from 'pg'
import {z} from 'zod'
import {fail,scoped,type Context} from '../store.ts'
import {sensitive} from '../chat/content.ts'
import {hasTranscript,roomLimits,type RoomCommand,type RoomResponse} from '../../shared/meeting-room.ts'
import {openRoom,closeRoom,duplicate,ingest,recordSpeech,recordFeishu,inspectSpeech,remindSpeech,verifySpeech,type Room} from './room.ts'
import {feishuApp,feishuJoin,feishuMeetings,type FeishuFactory,type FeishuLine} from './feishu.ts'
import type {TranscriptLine} from '../../shared/meeting-minutes.ts'
import {registerBriefs} from './brief.ts'
import {registerMedia,type HeardSpeech} from './media-http.ts'
import type {MacAudioDriver} from './mac-audio.ts'
import {appendPassages,expireInvitations,guestsChanged,registerGuests,type GuestWake} from './guests.ts'
import {confirmFollowup,expireConfirmations} from './followup.ts'
import {meetingProgress} from './progress.ts'

const id={id:z.uuid(),rev:z.number().int().positive()}
const event={...id,eventId:z.uuid(),text:z.string().trim().min(1).max(roomLimits.batch).refine(t=>!sensitive(t))}
const link=z.strictObject({...id,alias:z.string().trim().min(2).max(32).regex(/^[\p{L}\p{N} -]+$/u)
  .refine(t=>!sensitive(t)),recheck:z.boolean()})
const grant=z.strictObject({consent:z.literal(true),auto:z.boolean(),link:link.optional(),share:z.literal(true).optional(),minutes:z.literal(true).optional()})
const localGrant=grant.extend({transcript:z.literal(true).optional()}).refine(g=>!(g.transcript&&g.minutes))
const feishuInvite=z.strictObject({grant:grant.extend({minutes:z.literal(true)}),connection:feishuJoin})
const cmd=z.discriminatedUnion('op',[
  z.strictObject({op:z.literal('invite'),grant:localGrant}),
  z.strictObject({op:z.literal('caption'),...event}),
  z.strictObject({op:z.literal('verify'),...event,text:event.text.max(1600).refine(x=>!/\r|\n/.test(x)),
    index:z.number().int().min(0).max(roomLimits.events-1),confirmed:z.literal(true),process:z.boolean()}),
  z.strictObject({op:z.literal('remind'),...id,note:z.uuid(),owner:z.string().trim().min(1).max(20)
    .regex(/^[\p{L}\p{N} ._·-]+$/u).refine(t=>!sensitive(t))}),
  z.strictObject({op:z.literal('end'),...id,deliveryId:z.uuid().toLowerCase().optional()}),
  z.strictObject({op:z.enum(['revoke','issue','disconnect']),...id})
])
const push=z.strictObject({...event,ticket:z.uuid()})
const owner=(s:Context)=>JSON.stringify([s.tenant,s.actor,s.rev,s.device])
const nextTicket=(r:Room,now:number)=>{
  const value=randomUUID()
  r.permit={value,expires:Math.min(Date.parse(r.view.expires),now+120_000)}
  return value
}

// The token only narrows existing access. It does not replace the session,
// bypass role checks, or allow the sender to read other workplace details.
export async function registerMeetings(app:FastifyInstance,pool:Pool,auth:(req:FastifyRequest)=>Promise<Context>,
  paired:(req:FastifyRequest)=>boolean=()=>false,feishuFactory?:FeishuFactory,wake?:GuestWake,driver?:MacAudioDriver){
  const feishu=feishuMeetings(feishuFactory)
  const rooms=new Map<string,Room>(),busy=new Set<string>()
  const closing=new Set<string>(),revoking=new Set<string>()
  const release=(key:string,r:Room)=>{
    rooms.delete(key)
    guestsChanged(r.sharing,undefined,wake)
    void feishu.stop(r.view.id)
    revoking.delete(r.view.id)
    closing.delete(r.view.id)
    void stopMedia(r.view.id).catch(()=>{})
  }
  const sweep=()=>{
    const now=Date.now()
    for(const [key,r] of rooms)if(!busy.has(key)){
      if(Date.parse(r.view.expires)<=now)release(key,r)
      else{
        if(r.permit&&r.permit.expires<=now)delete r.permit
        if(r.sharing)expireInvitations(r.sharing,now,wake)
      }
    }
  }
  const timer=setInterval(()=>{sweep();expireConfirmations(Date.now())},60_000)
  timer.unref()
  app.addHook('onClose',async()=>{clearInterval(timer);rooms.clear();await feishu.close()})
  async function identity(req:FastifyRequest){
    const s=await auth(req)
    if(req.headers['x-session-revision']!==String(s.rev))fail(409,'身份已变化，请刷新后重新邀请。')
    return s
  }
  type Heard=HeardSpeech|{op:'feishu';id:string;row:FeishuLine}
  function listening(s:Context,id:string){
    sweep()
    const r=rooms.get(owner(s))
    if(!r||r.view.id!==id)fail(404)
    if(revoking.has(id)||closing.has(id))fail(409,'本场正在停止接收。')
    if(r.view.state!=='listening'||Date.parse(r.view.expires)<=Date.now())fail(409,'本场会议已结束。')
    return r.view
  }
  const stopMedia=registerMedia(app,identity,listening,apply,paired,driver)
  app.get('/v1/meetings/progress',async(req,reply)=>{
    reply.header('cache-control','private, no-store')
    const s=await identity(req)
    if(Object.keys(req.query as object).length)fail(422,'只能读取本岗位的会后进度。')
    return meetingProgress(pool,s)
  })
  app.post('/v1/meetings/followup',{bodyLimit:140_000},async req=>confirmFollowup(await identity(req),req.body))
  const noteClosed=registerBriefs(app,pool,identity,paired)
  async function apply(s:Context,command:RoomCommand|Heard,ticket?:string):Promise<RoomResponse>{
    sweep()
    let leaving:ReturnType<typeof feishu.stop>
    const key=owner(s)
    const room=rooms.get(key)
    const checkAudio=()=>{
      if(command.op!=='heard')return
      if(command.signal.aborted)fail(409,'本段未保留。')
      listening(s,command.id)
    }
    checkAudio()
    if(command.op==='revoke'&&room?.view.id===command.id&&command.rev<=room.view.rev){
      if(room.view.state==='revoked')return {room:room.view}
      // Deny further audio and captions immediately, even while a prior
      // database transaction holds the meeting. Never wait on ASR to revoke.
      revoking.add(command.id)
      leaving=feishu.stop(command.id)
      void stopMedia(command.id).catch(()=>{})
      const limit=Date.now()+2500
      while(busy.has(key)&&Date.now()<limit)await wait(15)
    }else if(command.op!=='invite'&&revoking.has(command.id))fail(409,'本场正在撤销授权。')
    if(busy.has(key))fail(409,'正在处理另一段字幕，请再试。')
    busy.add(key)
    try{
      const original=rooms.get(key)
      if(command.op==='end'&&original?.view.id===command.id){
        // The closing client already holds the exact revision. Retry the
        // acknowledgement by id without retaining any closed transcript.
        if(command.deliveryId&&original.view.state==='ended'&&original.deliveryId===command.deliveryId&&
          original.view.rev===command.rev+1)return {room:original.view}
        if(stopMedia.processing(command.id))fail(409,'本场还有未完成的声音，请在采集页面停止并等到最后一句转写完成。')
        closing.add(command.id)
      }
      let renewed:string|undefined
      let transcript:TranscriptLine[]|undefined
      const current=await scoped(pool,s,'live-'+s.actor,async c=>{
        const now=Date.now()
        if(command.op==='invite'){
          if(original?.view.state==='listening')fail(409,'请先结束当前会议。')
          if(!original&&rooms.size>=200)fail(429,'临时会议较多，请稍后再试。')
          const room=await openRoom(c,command.grant,now)
          if(command.grant.share){
            if(!s.device)fail(403,'只有团队岗位可邀请其他岗位的管家。')
            room.sharing={host:s,lines:[],sent:[]}
            room.view.share=true
          }
          return room
        }
        if(!original||original.view.id!==command.id||Date.parse(original.view.expires)<=now)fail(404)
        if(command.op==='revoke'&&original.view.state==='revoked')return original
        if(original.view.state!=='listening'&&!(command.op==='revoke'&&original.view.state==='ended'))fail(409,'本场会议已结束。')
        if(ticket&&(!original.permit||original.permit.value!==ticket||original.permit.expires<=now))
          fail(403,'一次性字幕许可已使用或失效，请重新配对。')
        if(command.op==='caption'&&duplicate(original,command.eventId,command.text)){
          if(ticket)fail(409,'字幕已收到，请勿重复推送。')
          return original
        }
        if(command.op==='verify'&&duplicate(original,command.eventId,['verify',command.index,command.text,command.process]))return original
        if(command.op!=='heard'&&command.op!=='feishu'&&command.rev!==original.view.rev&&
          !(command.op==='revoke'&&command.rev<original.view.rev))fail(409,'会议已更新，请先刷新进度。')
        const room=structuredClone(original)
        if(command.op==='feishu'){
          if(!recordFeishu(room,command.row))return original
          await inspectSpeech(c,s,room,room.feishuRows!.get(command.row.key)!.index,now)
        }else if(command.op==='heard'){
          if(!recordSpeech(room,command.eventId,command.line))return original
          await inspectSpeech(c,s,room,room.transcript!.length-1,now)
          checkAudio()
        }else if(command.op==='remind'){
          await remindSpeech(c,s,room,command.note,command.owner,now)
        }else if(command.op==='verify'){
          await verifySpeech(c,s,room,command,now)
          if(room.sharing&&command.process)appendPassages(room.sharing,command.text)
        }else if(command.op==='caption'){
          await ingest(c,s,room,command.eventId,command.text,now)
          if(room.sharing)appendPassages(room.sharing,command.text)
          if(ticket)renewed=nextTicket(room,now)
        }else if(command.op==='issue')renewed=nextTicket(room,now)
        else if(command.op==='disconnect')delete room.permit
        else{
          if(command.op==='end'&&command.deliveryId)room.deliveryId=command.deliveryId
          else if(command.op==='end'&&room.view.minutes)transcript=room.transcript
          else delete room.deliveryId
          await closeRoom(c,room,now,command.op==='revoke')
        }
        // Revocation can begin while this batch is blocked on a job row.
        // Discard both the database changes and the cloned transcript.
        if(command.op!=='revoke'&&revoking.has(room.view.id))fail(409,'本场正在撤销授权，未提交此段。')
        if(Date.parse(room.view.expires)<=Date.now())fail(409,'会议授权已到期，未提交此段。')
        room.view.rev++
        return room
      })
      // Device termination can dispose a room while an action is returning
      // from its transaction. A stale copy must never recreate that room.
      if(rooms.get(key)!==original)fail(409,'本次会议已失效。')
      // A cancel may land during COMMIT. Preserve committed reminder IDs
      // for the waiting revoke operation, even if its audio response is lost.
      if(command.op==='heard'&&original&&JSON.stringify(original.jobs)!==JSON.stringify(current.jobs))
        rooms.set(key,current)
      checkAudio()
      rooms.set(key,current)
      if(command.op==='end'||command.op==='revoke'){
        guestsChanged(original?.sharing,undefined,wake)
        leaving??=feishu.stop(current.view.id)
        noteClosed(s,current.view,current.view.minutes?original?.transcript:undefined)
        if(leaving&&!await Promise.race([leaving,wait(1500,false,{ref:false})]))current.view.checkFeishuRoster=true
      }
      if(command.op==='end'||command.op==='revoke')await stopMedia(current.view.id).catch(()=>{})
      return {room:feishu.present(current.view),ticket:renewed,transcript}
    }finally{
      busy.delete(key)
      if(command.op==='end'&&room?.view.id===command.id)closing.delete(command.id)
      if(command.op==='revoke'&&room?.view.id===command.id)revoking.delete(command.id)
    }
  }
  // The local pairing cookie is intentionally scoped to /v1/chat. Credentials
  // travel only to this route, never through a chat prompt or a saved invitation.
  const path='/v1/chat/meeting-feishu'
  const allowed=(s:Context,req:FastifyRequest)=>!s.device&&!process.env.NEXUS_PUBLIC_ORIGIN&&paired(req)
  app.get(path,async req=>{
    const available=allowed(await identity(req),req)
    return {available,configured:available&&!!feishuApp()}
  })
  app.post(path,{bodyLimit:10000},async req=>{
    const s=await identity(req)
    if(!allowed(s,req))fail(403,'请在已配对的本机工作区接入飞书。')
    const parsed=feishuInvite.safeParse(req.body)
    if(!parsed.success||req.url!==path)fail(422,'请核对飞书应用、九位会议号及本场授权。')
    const lease=feishu.reserve(parsed.data.connection)
    try{
      const {room}=await apply(s,{op:'invite',grant:parsed.data.grant})
      if(!room)fail(409)
      const id=room.id
      lease.start(room,{
        check:async()=>{
          listening(s,id)
          await scoped(pool,s,'live-'+s.actor,async()=>{})
        },
        append:async row=>{
          for(let attempt=0;busy.has(owner(s))&&attempt<100;attempt++)await wait(20)
          listening(s,id)
          await apply(s,{op:'feishu',id,row})
        }
      })
      return {room:feishu.present(room)}
    }catch(e){lease.release();throw e}
  })
  app.get('/v1/meetings',async(req,reply)=>{
    reply.header('cache-control','private, no-store')
    const s=await identity(req)
    sweep()
    const room=rooms.get(owner(s))?.view
    return room?{room:feishu.present(room),serverTime:Date.now()}:{}
  })
  app.get('/v1/meetings/transcript/:id',async req=>{
    const s=await identity(req)
    const {id}=z.strictObject({id:z.uuid()}).parse(req.params)
    const {from}=z.strictObject({from:z.coerce.number().int().min(0).max(roomLimits.events).default(0)}).parse(req.query)
    const view=listening(s,id)
    if(!hasTranscript(view))fail(403,'本场未开启转写记录。')
    return {rev:view.rev,from,lines:rooms.get(owner(s))!.transcript!.slice(from)}
  })
  app.post('/v1/meetings',{bodyLimit:32_000},async req=>{
    const parsed=cmd.safeParse(req.body)
    if(!parsed.success)fail(422,'请检查会议授权、资料标记和字幕长度。不接收凭证或密钥。')
    return apply(await identity(req),parsed.data)
  })
  app.post('/v1/meetings/captions',{bodyLimit:32_000},async req=>{
    const parsed=push.safeParse(req.body)
    if(!parsed.success)fail(422,'请核对一次性字幕许可、事件编号和正文。')
    const {ticket,...rest}=parsed.data
    const result=await apply(await identity(req),{op:'caption',...rest},ticket)
    return {accepted:true,rev:result.room!.rev,ticket:result.ticket}
  })
  function expire(s:Context){
    const device=s.device
    if(!device)return
    const key=owner(s),r=rooms.get(key)
    if(r)release(key,r)
    // The host may need to remove a pending or a joined recipient. Do not
    // widen a previous offer to a new device, or send why a device left.
    const hosts=new Set<string>()
    for(const {sharing} of rooms.values()){
      if(!sharing?.host.device||sharing.host.tenant!==s.tenant)continue
      if(sharing.sent.some(g=>g.state==='joined'?g.acceptedBy===device:
        g.state==='offered'&&g.devices.length===1&&g.devices[0]===device))hosts.add(sharing.host.device)
    }
    if(hosts.size)wake?.(s.tenant,hosts)
  }
  return {...registerGuests(app,pool,identity,rooms,busy,sweep,wake),expire}
}
