import {randomUUID} from 'node:crypto'
import type {FastifyInstance,FastifyRequest} from 'fastify'
import type {Pool} from 'pg'
import {z} from 'zod'
import {fail,scoped,type Context} from '../store.ts'
import {sensitive} from '../chat/content.ts'
import {roomLimits,type RoomCommand,type RoomResponse} from '../../shared/meeting-room.ts'
import {openRoom,closeRoom,duplicate,ingest,type Room} from './room.ts'
import {appendPassages,expireInvitations,registerGuests} from './guests.ts'

const id={id:z.uuid(),rev:z.number().int().positive()}
const event={...id,eventId:z.uuid(),text:z.string().trim().min(1).max(roomLimits.batch).refine(t=>!sensitive(t))}
const link=z.strictObject({...id,alias:z.string().trim().min(2).max(32).regex(/^[\p{L}\p{N} -]+$/u)
  .refine(t=>!sensitive(t)),recheck:z.boolean()})
const cmd=z.discriminatedUnion('op',[
  z.strictObject({op:z.literal('invite'),grant:z.strictObject({consent:z.literal(true),auto:z.boolean(),link:link.optional(),share:z.literal(true).optional()})}),
  z.strictObject({op:z.literal('caption'),...event}),
  z.strictObject({op:z.enum(['end','revoke','issue','disconnect']),...id})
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
export async function registerMeetings(app:FastifyInstance,pool:Pool,auth:(req:FastifyRequest)=>Promise<Context>){
  const rooms=new Map<string,Room>(),busy=new Set<string>()
  const sweep=()=>{
    const now=Date.now()
    for(const [key,r] of rooms)if(!busy.has(key)){
      if(Date.parse(r.view.expires)<=now)rooms.delete(key)
      else{
        if(r.permit&&r.permit.expires<=now)delete r.permit
        if(r.sharing)expireInvitations(r.sharing,now)
      }
    }
  }
  const timer=setInterval(sweep,60_000)
  timer.unref()
  app.addHook('onClose',async()=>{clearInterval(timer);rooms.clear()})
  async function identity(req:FastifyRequest){
    const s=await auth(req)
    if(req.headers['x-session-revision']!==String(s.rev))fail(409,'身份已变化，请刷新后重新邀请。')
    return s
  }
  async function apply(s:Context,command:RoomCommand,ticket?:string):Promise<RoomResponse>{
    sweep()
    const key=owner(s)
    if(busy.has(key))fail(409,'正在处理另一段字幕，请再试。')
    busy.add(key)
    try{
      const original=rooms.get(key)
      let renewed:string|undefined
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
        if(original.view.state!=='listening'&&!(command.op==='revoke'&&original.view.state==='ended'))fail(409,'本场会议已结束。')
        if(ticket&&(!original.permit||original.permit.value!==ticket||original.permit.expires<=now))
          fail(403,'一次性字幕许可已使用或失效，请重新配对。')
        if(command.op==='caption'&&duplicate(original,command.eventId,command.text)){
          if(ticket)fail(409,'字幕已收到，请勿重复推送。')
          return original
        }
        if(command.rev!==original.view.rev)fail(409,'会议已更新，请先刷新进度。')
        const room=structuredClone(original)
        if(command.op==='caption'){
          await ingest(c,s,room,command.eventId,command.text,now)
          if(room.sharing)appendPassages(room.sharing,command.text)
          if(ticket)renewed=nextTicket(room,now)
        }else if(command.op==='issue')renewed=nextTicket(room,now)
        else if(command.op==='disconnect')delete room.permit
        else await closeRoom(c,room,now,command.op==='revoke')
        if(Date.parse(room.view.expires)<=Date.now())fail(409,'会议授权已到期，未提交此段。')
        room.view.rev++
        return room
      })
      rooms.set(key,current)
      return {room:current.view,ticket:renewed}
    }finally{busy.delete(key)}
  }
  app.get('/v1/meetings',async req=>{
    const s=await identity(req)
    sweep()
    const room=rooms.get(owner(s))?.view
    return room?{room}:{}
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
  return registerGuests(app,pool,identity,rooms,busy,sweep)
}
