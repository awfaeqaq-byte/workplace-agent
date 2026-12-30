import type {FastifyInstance,FastifyRequest} from 'fastify'
import {z} from 'zod'
import {fail,type Context} from '../store.ts'
import {sensitive} from '../chat/content.ts'
import type {TranscriptLine} from '../../shared/meeting-minutes.ts'
import {hasTranscript,type RoomView} from '../../shared/meeting-room.ts'
import {speechStatus,transcribeSpeech,closeSpeech} from './speech.ts'
import {registerLiveKit} from './livekit.ts'
import {registerMacAudio,type MacAudioDriver} from './mac-audio.ts'

const data=z.strictObject({
  id:z.uuid(),eventId:z.uuid(),consent:z.literal(true),
  source:z.enum(['room','tab','mic','file']),
  at:z.number().int().min(0).max(4*3600_000),
  speaker:z.string().trim().min(1).max(20).regex(/^[\p{L}\p{N} ._·-]+$/u).refine(t=>!sensitive(t)).optional(),
  pcm:z.string().min(10668).max(1066668).regex(/^[a-zA-Z0-9+/]+={0,2}$/),
}).refine(d=>!d.speaker||d.source==='room')
type RoomSession={s:Context;view:RoomView}
export type HeardSpeech={op:'heard';id:string;eventId:string;line:TranscriptLine;signal:AbortSignal}
type Append=(s:Context,command:HeardSpeech)=>Promise<{room?:RoomView}>

export function registerMedia(app:FastifyInstance,identity:(req:FastifyRequest)=>Promise<Context>,
  listening:(s:Context,id:string)=>RoomView,append:Append,paired:(req:FastifyRequest)=>boolean,driver?:MacAudioDriver){
  const transcribe=driver?.transcribe??transcribeSpeech
  const status=driver?.status??speechStatus
  const pending=new Map<string,Set<AbortController>>()
  const local=async(req:FastifyRequest)=>{
    const s=await identity(req)
    if(s.device||process.env.NEXUS_PUBLIC_ORIGIN)fail(403,'会议音频仅限本机工作区，不会经公网转发。')
    return s
  }
  const current=async(req:FastifyRequest,id:string):Promise<RoomSession>=>{
    const s=await local(req)
    const view=listening(s,id)
    if(!hasTranscript(view))fail(409,'请先允许本场在内存中临时转写。')
    return {s,view}
  }
  const stopLiveKit=registerLiveKit(app,async (req,id)=>(await current(req,id)).view)
  async function localMac(req:FastifyRequest,id:string){
    if(!paired(req))fail(403,'请通过本机 Codex 启动器打开会议管家后再试。')
    return current(req,id)
  }
  // The shared decoder can finish another track before a previous write has
  // committed. Only serialize the writes in this room, never capture or revoke.
  const writes=new Map<string,Promise<unknown>>()
  async function commit<T>(id:string,write:()=>Promise<T>){
    const prior=writes.get(id)??Promise.resolve()
    const next=prior.then(write,write)
    writes.set(id,next)
    try{return await next}
    finally{if(writes.get(id)===next)writes.delete(id)}
  }
  const stopMac=registerMacAudio(app,async(req,id)=>(await localMac(req,id)).view,async(req,id,eventId,line,signal)=>{
    if(line.source!=='mac'||!line.text.trim()||line.text.length>1600||sensitive(line.text))fail(422,'请手动核对该段。')
    await commit(id,async()=>{
      const {s}=await localMac(req,id)
      await append(s,{op:'heard',id,eventId,line,signal})
    })
  },driver)
  app.get('/v1/meetings/speech',async req=>{
    const s=await identity(req)
    if(s.device||process.env.NEXUS_PUBLIC_ORIGIN)return {ready:false,model:'',detail:'仅限本机工作区。'}
    return status()
  })
  app.post('/v1/meetings/speech',{bodyLimit:1_070_000},async (req,reply)=>{
    const parsed=data.safeParse(req.body)
    if(!parsed.success)fail(422,'请确认音频授权和格式。仅接收 0.25 至 25 秒的单声道 PCM。')
    const {id,eventId,source,speaker,at,pcm}=parsed.data
    const {s}=await current(req,id)
    const bytes=Buffer.from(pcm,'base64')
    if(bytes.length%2||bytes.length<8000||bytes.length>800000||bytes.toString('base64')!==pcm)fail(422,'音频帧长度或编码不正确。')
    const group=pending.get(id)??new Set<AbortController>()
    if(group.size>=3)fail(429,'正在转写上一段，请稍后再试。')
    const op=new AbortController()
    pending.set(id,group)
    group.add(op)
    const abort=()=>{if(!reply.raw.writableFinished)op.abort()}
    reply.raw.once('close',abort)
    try{
      const text=(await transcribe(bytes,op.signal).catch(()=>{
        if(op.signal.aborted)fail(409,'已停止听会。')
        fail(424,'本机语音识别暂时无法处理这段声音，请检查组件或改用定稿字幕。')
      })).trim().replace(/[\r\n]+/g,' ')
      if(op.signal.aborted)fail(409,'本段未保留。')
      return await commit(id,async()=>{
        const fresh=await current(req,id)
        if(fresh.s.tenant!==s.tenant||fresh.s.actor!==s.actor||fresh.s.rev!==s.rev||op.signal.aborted)fail(409,'会议身份已改变，请重新核实。')
        if(!text)return {silence:true}
        if(text.length>1600||sensitive(text))fail(422,'转写中含受限内容或片段过长，已丢弃。')
        const line:TranscriptLine={source,at,text,...speaker?{speaker}:{}}
        const state=await append(s,{op:'heard',id,eventId,line,signal:op.signal})
        return {accepted:true,rev:state.room!.rev,line}
      })
    }finally{
      bytes.fill(0)
      reply.raw.off('close',abort)
      group.delete(op)
      if(!group.size)pending.delete(id)
    }
  })
  app.addHook('preClose',async()=>{
    for(const requests of pending.values())for(const task of requests)task.abort()
    await closeSpeech()
  })
  const stop=async(id:string)=>{
    for(const task of pending.get(id)??[])task.abort()
    await Promise.all([stopLiveKit(id),stopMac(id)])
  }
  return Object.assign(stop,{processing:(id:string)=>pending.has(id)||stopMac.active(id)})
}
