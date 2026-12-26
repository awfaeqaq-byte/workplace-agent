import {fork} from 'node:child_process'
import {randomBytes,randomUUID} from 'node:crypto'
import {access,constants} from 'node:fs/promises'
import {isAbsolute} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import type {FastifyInstance,FastifyRequest} from 'fastify'
import {AccessToken,ParticipantInfo_State,RoomServiceClient,TrackSource} from 'livekit-server-sdk'
import {z} from 'zod'
import {localLiveKit} from '../../scripts/install-livekit.mjs'
import type {RoomView} from '../../shared/meeting-room.ts'
import {sensitive} from '../chat/content.ts'
import {fail} from '../store.ts'

const signalPort=17880,mediaPort=17881,leaseMs=24_000
const loopback='127.0.0.1'
const base={id:z.uuid(),lease:z.uuid()}
const join=z.strictObject({...base,op:z.literal('join'),consent:z.literal(true),role:z.enum(['agent','speaker']),
  generation:z.uuid().optional(),
  name:z.string().trim().min(1).max(36).regex(/^[\p{L}\p{N} _·.（）()-]+$/u).refine(s=>/[\p{L}\p{N}]/u.test(s)&&!sensitive(s))})
  .refine(d=>d.role==='speaker'?d.name.length<=20&&!/[（）()]/.test(d.name):!d.generation)
const command=z.union([join,
  z.strictObject({id:z.uuid(),op:z.literal('status')}),
  z.strictObject({...base,op:z.enum(['connected','heartbeat','leave'])}),
  z.strictObject({...base,op:z.literal('receiving'),seq:z.int().positive(),speakers:z.array(z.string().regex(/^speaker-[\da-f-]{36}$/)).max(8)})
])
type Member={identity:string;role:'agent'|'speaker';name:string;until:number;connected?:boolean}
type Current=(req:FastifyRequest,id:string)=>Promise<RoomView>

// The speaker can only publish microphone audio. The visible assistant has
// no publication, messaging, moderation or metadata-editing privileges.
export async function signLocalParticipant(keys:{apiKey:string;secret:string;room:string},member:Member,listener:string){
  const agent=member.role==='agent'
  const token=new AccessToken(keys.apiKey,keys.secret,{
    name:member.name,identity:member.identity,ttl:20,
    attributes:{'nexus.role':member.role,'nexus.listener':listener,'nexus.consent':'meeting-audio-v1'}
  })
  token.addGrant({roomJoin:true,room:keys.room,hidden:false,canSubscribe:agent,
    canPublish:!agent,...(agent?{}:{canPublishSources:[TrackSource.MICROPHONE]}),
    canPublishData:false,canUpdateOwnMetadata:false})
  return token.toJwt()
}

async function startLocalRoom(id:string,expires:number){
  const executable=process.env.NEXUS_LIVEKIT_BIN||localLiveKit
  if(!isAbsolute(executable))fail(422,'NEXUS_LIVEKIT_BIN 必须是本机程序的绝对路径。')
  try{await access(executable,constants.X_OK)}
  catch{fail(422,'请在项目目录运行 node scripts/install-livekit.mjs，完成后重新邀请。')}
  const apiKey=randomBytes(15).toString('hex'),secret=randomBytes(40).toString('hex')
  const room='meeting-'+randomUUID()
  // HTTP bind_addresses does not govern ICE. Disable the wildcard TCP
  // listener, constrain the UDP mux and use no public STUN/TURN server.
  const config={port:signalPort,bind_addresses:[loopback],keys:{[apiKey]:secret},
    rtc:{node_ip:loopback,enable_loopback_candidate:true,use_external_ip:false,ips:{includes:[loopback+'/32']},
      udp_port:mediaPort,tcp_port:0,stun_servers:[loopback+':'+mediaPort]}}
  const child=fork(new URL('../../scripts/livekit-guard.mjs',import.meta.url),[],{
    execArgv:[],windowsHide:true,stdio:['ignore','ignore','ignore','ipc'],
    env:process.platform==='win32'?{SystemRoot:process.env.SystemRoot}:{}
  })
  let started=false
  child.on('message',message=>{if(message==='ready')started=true})
  const exited=new Promise<void>(resolve=>{
    child.once('error',()=>resolve())
    child.once('close',()=>resolve())
  })
  const alive=()=>child.connected&&child.pid!==undefined&&child.exitCode===null&&child.signalCode===null
  const admin=new RoomServiceClient('http://'+loopback+':'+signalPort,apiKey,secret,{requestTimeout:1,failover:false})
  async function close(){
    // Losing the IPC channel, including on parent SIGKILL, terminates the SFU.
    if(child.connected)child.disconnect()
    await Promise.race([exited,wait(1600,undefined,{ref:false})])
  }
  try{
    // Wait for this child, never issue a token against an unrelated local server.
    child.send({executable,config:JSON.stringify(config)},error=>{if(error&&child.connected)child.disconnect()})
    const deadline=Date.now()+5000
    while(!started&&alive()&&Date.now()<deadline)await wait(40)
    if(!started||!alive())throw Error('not ready')
    await admin.createRoom({name:room,maxParticipants:9,emptyTimeout:60})
    return {id,room,apiKey,secret,expires,alive,close,admin,members:new Map<string,Member>(),
      generation:randomUUID(),receiving:new Set<string>(),seq:0}
  }catch{
    await close()
    fail(409,'本机会议服务启动失败，请检查 LiveKit 版本及端口 17880、17881 是否可用。')
  }
}

export function registerLiveKit(app:FastifyInstance,current:Current){
  type Session=Awaited<ReturnType<typeof startLocalRoom>>
  let active:Session|undefined
  // A single loopback SFU belongs to one meeting. Releasing the listener also
  // discards the signing keys, invalidating even unexpired or refreshed grants.
  let queue:Promise<void>=Promise.resolve()
  function exclusive<T>(action:()=>Promise<T>){
    const next=queue.then(action)
    queue=next.then(()=>{},()=>{})
    return next
  }
  async function close(){
    const session=active
    active=undefined
    await session?.close()
  }
  async function remove(session:Session,lease:string){
    const member=session.members.get(lease)
    if(!member)return
    session.members.delete(lease)
    if(member.role==='agent')return close()
    session.receiving.delete(member.identity)
    try{
      await session.admin.removeParticipant(session.room,member.identity,{revokeTokenTs:BigInt(Math.floor(Date.now()/1000)+1)})
    }catch(error){
      if((error as {code?:string}).code!=='not_found')await close()
    }
  }
  const listener=(s:Session)=>[...s.members.values()].find(m=>m.role==='agent')
  // A ticket does not prove that WebRTC connected. Verify the identity at
  // admission and reap a vanished tab even when its leave request was lost.
  async function present(session:Session){
    try{
      const people=await session.admin.listParticipants(session.room)
      return new Set(people.filter(p=>p.state!==ParticipantInfo_State.DISCONNECTED).map(p=>p.identity))
    }catch{
      await close()
      return new Set<string>()
    }
  }
  async function sweep(checkPeers=false){
    const session=active
    if(!session)return
    if(!session.alive()||session.expires<=Date.now())return close()
    for(const [lease,m] of session.members)if(active===session&&m.until<=Date.now())await remove(session,lease)
    if(!checkPeers||active!==session||!listener(session)?.connected)return
    const live=await present(session)
    for(const [lease,m] of session.members)if(active===session&&m.connected&&!live.has(m.identity))await remove(session,lease)
  }
  const timer=setInterval(()=>{if(active)void exclusive(()=>sweep(true))},2000)
  timer.unref()
  app.addHook('onClose',async()=>{clearInterval(timer);await exclusive(close)})
  app.post('/v1/local/meetings/livekit',{bodyLimit:2048},async(req,reply)=>{
    if(!/^(127\.0\.0\.1|localhost):\d+$/.test(req.headers.host??'')||!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.ip))
      fail(403,'本机会议仅限在此电脑打开。')
    const parsed=command.safeParse(req.body)
    if(!parsed.success)fail(422,'请核对参会姓名、角色和本场听会授权。')
    const data=parsed.data
    reply.header('cache-control','no-store, private')
    async function verify(){
      const view=await current(req,data.id)
      if(view.id!==data.id||view.state!=='listening'||!(Date.parse(view.expires)>Date.now()))fail(409,'本场听会授权已失效。')
      return view
    }
    const view=await verify()
    return exclusive(async()=>{
      await sweep()
      if(data.op==='status'){
        // Read-only: no token, lease, participant identities or speaker names.
        // The generation only binds a future opt-in to this particular host.
        await verify()
        if(!active)return {state:'idle'}
        if(active.id!==data.id)return {state:'unavailable'}
        const host=listener(active)
        if(!host?.connected)return {state:'starting'}
        return {state:'ready',name:host.name,generation:active.generation,full:active.members.size>=9}
      }
      if(data.op!=='join'){
        const session=active,member=session?.members.get(data.lease)
        if(!session||session.id!==data.id||!member){
          if(data.op==='leave')return {ok:true}
          fail(409,'连接已过期，请重新入会。')
        }
        if(data.op==='leave'){await remove(session,data.lease);return {ok:true}}
        if(data.op==='connected'){
          const live=await present(session)
          const host=listener(session)
          if(!host||!live.has(host.identity)||!live.has(member.identity)||member.role==='speaker'&&!host.connected){
            if(active===session)await remove(session,data.lease)
            fail(409,'管家或本页尚未接入，已停止连接。请重新入会。')
          }
          await verify()
          member.connected=true
        }
        if(!member.connected)fail(409,'本页尚未接入本机会议室。')
        if(data.op==='receiving'){
          if(member.role!=='agent')fail(403,'仅允许本场管家确认收音。')
          if(data.seq>session.seq){
            session.seq=data.seq
            session.receiving=new Set([...session.members.values()].filter(m=>m.role==='speaker'&&m.connected&&data.speakers.includes(m.identity)).map(m=>m.identity))
          }
          return {ok:true}
        }
        member.until=Date.now()+leaseMs
        return {ok:true,receiving:session.receiving.has(member.identity)}
      }
      if(active&&active.id!==data.id)fail(409,'已有其他本机会议正在使用音频服务。')
      if(active&&data.role==='agent')fail(409,'管家已在本场会议中。你可以使用自己的姓名开麦。')
      if(data.role==='speaker'&&(!active||!listener(active)?.connected||active.generation!==data.generation))
        fail(409,'管家尚未就绪或已重新入会，请核对后重新同意开麦。')
      const isNew=!active
      active??=await startLocalRoom(data.id,Date.parse(view.expires))
      const session=active
      try{
        // The meeting can be revoked or replaced while the SFU is starting.
        await verify()
        if(session.members.has(data.lease)||session.members.size>=9)fail(409,'本次连接重复或本场发言人已满。')
        const existing=[...session.members.values()]
        if(existing.some(m=>m.name.normalize('NFKC')===data.name.normalize('NFKC')))fail(409,'此姓名已在场，请使用不同的参会姓名。')
        const member:Member={identity:data.role+'-'+randomUUID(),role:data.role,name:data.name,until:Date.now()+leaseMs}
        const host=listener(session)?.identity??member.identity
        const token=await signLocalParticipant(session,member,host)
        session.members.set(data.lease,member)
        return {token,identity:member.identity,listener:host,generation:session.generation}
      }catch(error){
        if(isNew)await close()
        throw error
      }
    })
  })
  return (roomId:string)=>exclusive(async()=>{if(active?.id===roomId)await close()})
}
