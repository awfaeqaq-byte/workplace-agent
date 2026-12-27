import type {LarkChannel,MeetingSession,MeetingTranscriptEvent} from '@larksuite/channel'
import {z} from 'zod'
import type {FeishuJoin,FeishuState} from '../../shared/feishu-meeting.ts'
import type {TranscriptLine} from '../../shared/meeting-minutes.ts'
import {roomLimits,type RoomView} from '../../shared/meeting-room.ts'
import {sensitive} from '../chat/content.ts'
import {fail} from '../store.ts'

const app=z.strictObject({
  appId:z.string().regex(/^cli_[a-zA-Z0-9_-]{5,80}$/),
  appSecret:z.string().min(8).max(256).regex(/^\S+$/)
})
const base={meetingNo:z.string().regex(/^\d{9}$/),app:app.optional()}
export const feishuJoin=z.discriminatedUnion('mode',[
  z.strictObject({...base,mode:z.literal('bot'),password:z.string().min(1).max(128).regex(/^\S+$/).optional()}),
  z.strictObject({...base,mode:z.literal('follow'),userAccessToken:z.string().min(10).max(4096).regex(/^\S+$/)})
])
export function feishuApp(){
  return app.safeParse({appId:process.env.NEXUS_FEISHU_APP_ID,appSecret:process.env.NEXUS_FEISHU_APP_SECRET}).data
}

type Channel=Pick<LarkChannel,'connect'|'disconnect'|'joinMeeting'|'followMyMeeting'|'on'>
export type FeishuFactory=(config:NonNullable<FeishuJoin['app']>)=>Promise<Channel>
export const openChannel:FeishuFactory=async config=>{
  const {LarkChannel}=await import('@larksuite/channel')
  const {DefaultCache}=await import('@larksuiteoapi/node-sdk')
  // SDK errors may contain signed console links, token-bearing headers and raw events.
  const quiet=()=>{}
  return new LarkChannel({...config,cache:new DefaultCache(),logger:{trace:quiet,debug:quiet,info:quiet,warn:quiet,error:quiet},
    httpTimeoutMs:8000,handshakeTimeoutMs:6000,connectTimeoutMs:12000,
    meeting:{maxConcurrentSessions:1,livenessProbeIntervalMs:60000}})
}

export type FeishuLine={key:string;end?:number;line:TranscriptLine}
type Hooks={check:()=>Promise<void>;append:(row:FeishuLine)=>Promise<void>}
type Connection={status:FeishuState;stop:()=>Promise<void>}
function explain(error:unknown){
  const code=(error as {code?:string})?.code
  if(code==='permission_denied')return '飞书未授权。请核对应用权限、发布范围及主持人的智能体入会设置。'
  if(code==='meeting_not_found')return '未找到进行中的指定会议。请核对会议号，跟随模式还需本人在会中。'
  if(code==='not_connected')return '飞书长连接未建立。请检查网络及应用的长连接订阅设置。'
  return '飞书连接失败。请核对应用凭据、会议状态和权限，结束本场后重试。'
}

// Display names are only labels. Keep open IDs in this connection, never in the transcript.
function participantLabels(){
  const names=new Map<string,string>(),used=new Set<string>()
  return (actor:MeetingTranscriptEvent['actor'])=>{
    if(!actor?.id||actor.id.length>256)return '未知发言人'
    const known=names.get(actor.id)
    if(known)return known
    if(names.size>=roomLimits.events)return '未知发言人'
    const raw=actor.name?.trim()??''
    const name=raw.length<=64&&!sensitive(raw)?raw.replace(/[^\p{L}\p{N} ._·-]/gu,'').slice(0,20).trim():''
    const base=name||'发言人'
    let label=base
    for(let i=2;used.has(label);i++)label=base+' '+i
    names.set(actor.id,label);used.add(label)
    return label
  }
}

export function feishuMeetings(factory:FeishuFactory=openChannel){
  const sessions=new Map<string,Connection>()
  const retiring=new Set<Promise<void>>()
  // A second WebSocket for the same app can steal events from the first.
  const reserved=new Set<string>()
  function reserve(join:FeishuJoin){
    const config=join.app??feishuApp()??fail(422,'请先填写飞书应用凭据。')
    const key=config.appId
    if(reserved.has(key))fail(409,'此飞书应用正在接入另一场会议，请先结束该场。')
    reserved.add(key)
    const release=()=>reserved.delete(key)
    function start(view:RoomView,hooks:Hooks){
      const status:FeishuState={mode:join.mode,state:'connecting',skipped:0}
      const label=participantLabels()
      let channel:Channel|undefined,session:MeetingSession|undefined
      let closing:Promise<void>|undefined,checking=false
      const checkRoster=()=>{
        status.checkRoster=true
        status.detail='未能确认管家是否离会，请在飞书检查参会名单。'
      }
      const stop=(error?:string)=>{
        if(closing)return closing
        clearInterval(heartbeat);clearTimeout(expiry);clearTimeout(deadline)
        status.state=error?'failed':'ended'
        status.detail=error
        closing=Promise.resolve().then(async()=>{
          await opening.catch(()=>{})
          try{await session?.leave()}catch{checkRoster()}
          try{await channel?.disconnect()}catch{/* No SDK error goes to logs. */}
          release()
          // Retain only the status for the minutes screen, not the SDK or its credentials.
          if(sessions.get(view.id)?.status===status)sessions.set(view.id,{status,stop:async()=>{}})
        })
        return closing
      }
      const heartbeat=setInterval(async()=>{
        if(checking||closing)return
        checking=true
        try{await hooks.check()}catch{void stop('本场授权已失效，已停止接收。')}
        finally{checking=false}
      },10000).unref()
      const expiry=setTimeout(()=>void stop(),Math.max(0,Date.parse(view.expires)-Date.now())).unref()
      const deadline=setTimeout(()=>void stop('飞书连接超时，请检查网络和飞书参会名单后重试。'),30000).unref()
      sessions.set(view.id,{status,stop})
      async function receive(event:MeetingTranscriptEvent){
        if(closing||event.meetingId!==session?.meetingId||event.selfEcho)return
        const text=event.text.replace(/\s+/g,' ').trim()
        if(!text)return
        if(text.length>1560||sensitive(text)||event.sentenceId&&event.sentenceId.length>256||
          event.actor.id.length>256){status.skipped++;return}
        const now=Date.now(),started=Date.parse(view.started)
        const at=event.startMs&&event.startMs>=started&&event.startMs<=now?event.startMs:now
        const line:TranscriptLine={source:'feishu',speaker:label(event.actor),text,at:Math.max(0,at-started)}
        const key=event.sentenceId?'sentence:'+event.sentenceId:
          event.startMs!==undefined?JSON.stringify([event.actor.id,event.startMs]):crypto.randomUUID()
        try{await hooks.append({key,line,end:event.endMs})}
        catch{void stop('本场授权或转写记录不可用，已停止接收。请核对已收到的内容。')}
      }
      const opening=(async()=>{
        channel=await factory(config)
        if(closing)return
        channel.on('error',()=>{if(!closing)status.detail='飞书连接异常，请核对后续字幕是否完整。'})
        if(join.mode==='bot')await channel.connect()
        if(closing)return
        await hooks.check()
        if(closing)return
        if(join.mode==='bot'){
          try{session=await channel.joinMeeting(join.meetingNo,{password:join.password})}
          catch(e){
            if(!['meeting_not_found','permission_denied','rate_limited'].includes((e as {code?:string})?.code??''))status.checkRoster=true
            throw e
          }
        }else session=await channel.followMyMeeting({meetingNo:join.meetingNo,userAccessToken:join.userAccessToken!})
        session.on('error',()=>{
          if(closing&&join.mode==='bot')checkRoster()
          else status.detail='飞书事件接收异常，请核对权限和字幕完整性。'
        })
        if(closing)return
        if(session.meetingNo!==join.meetingNo){void stop('飞书返回的会议与授权不一致，已停止接收。');return}
        clearTimeout(deadline)
        session.on('transcript',receive)
        session.on('end',e=>{void stop(e.reason==='error'?'飞书连接中断，请核对已收到的内容。':undefined)})
        status.state=join.mode==='bot'?'joined':'following'
      })()
      void opening.catch(error=>{void stop(explain(error))})
    }
    return {start,release}
  }
  function present(view:RoomView){
    const status=sessions.get(view.id)?.status
    return status?{...view,feishu:{...status}}:view
  }
  function stop(id:string){
    const current=sessions.get(id)
    if(!current)return
    sessions.delete(id)
    const pending=current.stop()
    retiring.add(pending)
    void pending.finally(()=>retiring.delete(pending))
    return pending.then(()=>!current.status.checkRoster)
  }
  return {reserve,present,stop,close:async()=>{
    for(const id of sessions.keys())stop(id)
    await Promise.all(retiring)
  }}
}
