import {LogLevel,CoreRoom,RoomEvent,setLogLevel,Track,type RemoteParticipant,type RemoteTrackPublication} from 'livekit-client/core'
import {workspaceFetch} from './workspace-intent.ts'

export type LocalRole='agent'|'speaker'
export type OnVoice=(track:MediaStreamTrack,speaker:string)=>()=>void
export type VoicePresence={name:string;receiving:boolean}
export type VoiceStatus={state:'idle'|'starting'|'unavailable'}|
  {state:'ready';name:string;generation:string;full:boolean}
type Ticket={identity:string;listener:string;token:string;generation:string}
type Join={
  roomId:string;sessionRev:number;role:LocalRole;name:string;generation?:string;onTrack:OnVoice
  onActive:(assistant:string,generation:string)=>void;onPeople:(people:VoicePresence[])=>void
  onReception:(receiving:boolean)=>void;onClosed:(reason:string)=>void
}

class MeetingError extends Error {}
setLogLevel(LogLevel.silent)

async function requestVoice<T>(id:string,rev:number,op:string,fields:object,signal?:AbortSignal):Promise<T>{
  const timeout=AbortSignal.timeout(op==='join'?12_000:4500)
  const res=await workspaceFetch('/v1/local/meetings/livekit',{
    method:'POST',headers:{'content-type':'application/json','x-session-revision':String(rev)},
    cache:'no-store',keepalive:op==='leave',signal:signal?AbortSignal.any([signal,timeout]):timeout,
    body:JSON.stringify({id,op,...fields})
  })
  const data=await res.json()
  if(!res.ok)throw new MeetingError(data.message||'身份或会议状态已变化，请重新确认。')
  return data
}

export function voiceStatus(id:string,rev:number,signal:AbortSignal){
  return requestVoice<VoiceStatus>(id,rev,'status',{},signal)
}

export function connectVoice(input:Join){
  const agent=input.role==='agent'
  // The SDK otherwise disconnects during beforeunload, even when the user
  // cancels the browser prompt. Our own pagehide handler below releases both
  // the transport and the microphone on an actual departure.
  const room=new CoreRoom({disconnectOnPageLeave:false})
  const lease=crypto.randomUUID()
  const tracks=new Map<string,{owner:string;live:()=>boolean;stop:()=>void}>()
  let mic:MediaStream|undefined,ended=false,listener='',heartbeat=0,watch=0,deadline=0
  let admitted=false,sequence=0,lastReport='',published=false,awaiting=0
  const check=(op:'heartbeat'|'leave'|'connected')=>requestVoice<{receiving:boolean}>(input.roomId,input.sessionRev,op,{lease})
  function stopMic(){mic?.getTracks().forEach(track=>track.stop())}
  function close(reason=''){
    if(ended)return
    ended=true
    clearTimeout(heartbeat)
    clearInterval(watch)
    clearTimeout(deadline)
    window.removeEventListener('pagehide',leave)
    window.removeEventListener('nexus-session-stale',disconnected)
    stopMic()
    for(const entry of tracks.values())entry.stop()
    tracks.clear()
    room.removeAllListeners()
    void room.disconnect().catch(()=>{})
    void check('leave').catch(()=>{})
    input.onClosed(reason)
  }
  const leave=()=>close()
  const disconnected=()=>close(agent?'连接中断，已停听。请核对当前会议后重新邀请。':'与管家的连接中断，麦克风已关闭。请重新确认后开麦。')
  function renew(){
    heartbeat=window.setTimeout(async()=>{
      if(ended)return
      try{
        const {receiving}=await check('heartbeat')
        if(ended)return
        if(published){
          input.onReception(receiving)
          if(receiving)awaiting=0
          else if(!awaiting)awaiting=Date.now()
          else if(Date.now()-awaiting>=10_000){
            close('管家未能接入你的音轨，麦克风已关闭。请联系听会页核对后再开麦。')
            return
          }
        }
        renew()
      }
      catch{disconnected()}
    },agent?8000:awaiting?500:1800)
  }

  // These signed attributes cannot be changed by a participant. A second
  // speaker may not subscribe, even if they modify their browser client.
  function approved(person:RemoteParticipant){
    return agent&&!!listener&&person.identity.startsWith('speaker-')&&person.attributes['nexus.role']==='speaker'
      &&person.attributes['nexus.listener']===listener&&person.attributes['nexus.consent']==='meeting-audio-v1'
  }
  function roster(){
    if(ended||!agent||!admitted)return
    const speakers=[...new Set([...tracks.values()].filter(t=>t.live()).map(t=>t.owner))].sort()
    const present=[...room.remoteParticipants.values()].filter(approved).map(p=>({
      name:p.name||'发言人',receiving:speakers.includes(p.identity)
    }))
    input.onPeople(present)
    const report=speakers.join(',')
    if(report===lastReport)return
    lastReport=report
    // An acknowledgement means the decoder and capture tap are both
    // attached. Publication alone does not show whether anyone is listening.
    void requestVoice(input.roomId,input.sessionRev,'receiving',{lease,seq:++sequence,speakers}).catch(disconnected)
  }
  function release(sid:string){
    tracks.get(sid)?.stop()
    tracks.delete(sid)
    roster()
  }
  function subscribe(pub:RemoteTrackPublication,p:RemoteParticipant){
    if(!ended&&admitted&&approved(p)&&pub.source===Track.Source.Microphone&&pub.kind===Track.Kind.Audio)pub.setSubscribed(true)
  }
  function receive(pub:RemoteTrackPublication,p:RemoteParticipant){
    const raw=pub.track?.mediaStreamTrack,sid=pub.trackSid
    if(ended||!admitted||tracks.has(sid)||pub.isMuted||!raw||raw.readyState!=='live')return
    if(!approved(p)||pub.source!==Track.Source.Microphone||raw.kind!=='audio'){pub.setSubscribed(false);return}
    // Chromium can deliver silent Web Audio samples for a remote RTP track
    // without a media sink. Keep this decoder muted to prevent room feedback.
    const sink=document.createElement('audio')
    sink.muted=true
    sink.srcObject=new MediaStream([raw])
    const onEnd=()=>release(sid)
    raw.addEventListener('ended',onEnd,{once:true})
    let cleanup:(()=>void)|undefined
    // A remote WebRTC track can be muted until the first non-silent packet.
    // The acknowledgement is for attachment, not speech activity. An explicit
    // publication mute is handled by RoomEvent.TrackMuted below.
    const entry={owner:p.identity,live:()=>!!cleanup&&!pub.isMuted&&raw.readyState==='live',stop:()=>{
      raw.removeEventListener('ended',onEnd)
      sink.pause()
      sink.srcObject=null
      try{cleanup?.()}catch{/* Continue releasing other speakers. */}
    }}
    tracks.set(sid,entry)
    void sink.play().then(()=>{
      if(ended||tracks.get(sid)!==entry)return
      cleanup=input.onTrack(raw,p.name||'发言人')
      roster()
    }).catch(()=>{
      if(!ended&&tracks.get(sid)===entry)close('浏览器无法解码本机音轨，请检查音频权限后重新入会。')
    })
  }
  async function join(){
    const grant=await requestVoice<Ticket>(input.roomId,input.sessionRev,'join',{
      lease,role:input.role,name:input.name,consent:true,generation:input.generation
    })
    if(ended){void check('leave').catch(()=>{});return}
    listener=grant.listener
    room.on(RoomEvent.Disconnected,disconnected)
      .on(RoomEvent.Reconnecting,disconnected)
      .on(RoomEvent.SignalReconnecting,disconnected)
      .on(RoomEvent.ParticipantConnected,roster)
      .on(RoomEvent.ParticipantDisconnected,p=>{
        if(!agent&&p.identity===listener){close('管家已离会，麦克风已关闭。');return}
        for(const [sid,entry] of tracks)if(entry.owner===p.identity)release(sid)
        roster()
      })
      .on(RoomEvent.TrackPublished,subscribe)
      .on(RoomEvent.TrackSubscribed,(_track,pub,p)=>receive(pub,p))
      .on(RoomEvent.TrackUnsubscribed,(_track,pub)=>release(pub.trackSid))
      .on(RoomEvent.TrackUnpublished,pub=>release(pub.trackSid))
      .on(RoomEvent.TrackMuted,pub=>release(pub.trackSid))
      .on(RoomEvent.TrackUnmuted,(pub,p)=>{
        const person=room.remoteParticipants.get(p.identity)
        const remote=person?.trackPublications.get(pub.trackSid)
        if(remote&&person)receive(remote,person)
      })
      .on(RoomEvent.TrackSubscriptionFailed,()=>close('订阅未成功，已停听。请重新确认本次授权。'))
    await room.connect('ws://127.0.0.1:17880',grant.token,{
      autoSubscribe:false,rtcConfig:{iceServers:[]},maxRetries:0,websocketTimeout:5000,peerConnectionTimeout:8000
    })
    if(ended){await room.disconnect();return}
    if(room.localParticipant.identity!==grant.identity)throw new MeetingError('参会身份已变化。')
    await check('connected')
    if(ended)return
    admitted=true
    renew()
    if(agent){
      for(const person of room.remoteParticipants.values())for(const pub of person.audioTrackPublications.values())subscribe(pub,person)
      input.onActive(input.name,grant.generation)
      roster()
      return
    }
    const host=room.remoteParticipants.get(listener)
    if(!host||host.attributes['nexus.role']!=='agent'||grant.generation!==input.generation)
      throw new MeetingError('管家尚未就绪或已换场，请核对后再开麦。')
    room.localParticipant.setTrackSubscriptionPermissions(false,[{participantIdentity:listener,allowAll:true}])
    deadline=window.setTimeout(()=>close('等待开麦超时，已取消本次连接。请关闭浏览器中尚未处理的授权提示，重新开麦。'),30_000)
    mic=await navigator.mediaDevices.getUserMedia({video:false,audio:{echoCancellation:true,noiseSuppression:true}})
    if(ended){stopMic();return}
    const raw=mic.getAudioTracks()[0]
    if(!raw||raw.readyState!=='live')throw new MeetingError('未找到可用的麦克风。')
    const lost=()=>close('麦克风已断开或静音。请检查设备后重新开麦。')
    raw.addEventListener('ended',lost,{once:true})
    raw.addEventListener('mute',lost,{once:true})
    // MediaStreamTrack.stop() can change readyState without an ended event.
    watch=window.setInterval(()=>{if(raw.readyState!=='live'||!raw.enabled||raw.muted)lost()},500)
    input.onActive(host.name||'管家',grant.generation)
    // Permission may have taken seconds. Reconfirm both identities before
    // publishing, never forward the late result of a cancelled permission.
    await check('connected')
    if(ended){stopMic();return}
    await room.localParticipant.publishTrack(raw,{source:Track.Source.Microphone})
    if(ended){stopMic();return}
    clearTimeout(deadline)
    published=true
    awaiting=Date.now()
  }
  window.addEventListener('pagehide',leave)
  window.addEventListener('nexus-session-stale',disconnected)
  void join().catch(err=>{
    if(err instanceof MeetingError)close(err.message)
    else if(err instanceof DOMException&&['NotAllowedError','NotReadableError','NotFoundError'].includes(err.name))close('无法使用麦克风，请检查浏览器和系统的麦克风权限。')
    else disconnected()
  })
  return leave
}
