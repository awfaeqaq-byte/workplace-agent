import {LogLevel,CoreRoom,RoomEvent,setLogLevel,Track,type RemoteParticipant,type RemoteTrackPublication} from 'livekit-client/core'
import {workspaceFetch} from './workspace-intent.ts'

export type LocalRole='agent'|'speaker'
export type OnVoice=(track:MediaStreamTrack,speaker:string)=>()=>void
export type VoicePresence={name:string;receiving:boolean}
type Ticket={identity:string;listener:string;token:string}
type Join={
  roomId:string;sessionRev:number;role:LocalRole;name:string;onTrack:OnVoice
  onActive:(assistant:string)=>void;onPeople:(people:VoicePresence[])=>void;onClosed:(reason:string)=>void
}

class MeetingError extends Error {}
setLogLevel(LogLevel.silent)

export function connectVoice(input:Join){
  const agent=input.role==='agent'
  const room=new CoreRoom()
  const lease=crypto.randomUUID()
  const tracks=new Map<string,{owner:string;stop:()=>void}>()
  let mic:MediaStream|undefined,ended=false,listener='',heartbeat=0
  const check=async(op:'join'|'heartbeat'|'leave')=>{
    const res=await workspaceFetch('/v1/local/meetings/livekit',{
      method:'POST',headers:{'content-type':'application/json','x-session-revision':String(input.sessionRev)},
      cache:'no-store',keepalive:op==='leave',signal:AbortSignal.timeout(op==='join'?12_000:4500),
      body:JSON.stringify({id:input.roomId,lease,op,...(op==='join'?{role:input.role,name:input.name,consent:true}:{})})
    })
    const data=await res.json()
    if(!res.ok)throw new MeetingError(data.message||'身份或会议状态已变化，请重新确认。')
    return data
  }
  function stopMic(){mic?.getTracks().forEach(track=>track.stop())}
  function close(reason=''){
    if(ended)return
    ended=true
    clearTimeout(heartbeat)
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
  const disconnected=()=>close('连接中断，已停止本机音频。请检查会议状态后重新入会。')
  function renew(){
    heartbeat=window.setTimeout(async()=>{
      if(ended)return
      try{await check('heartbeat');if(!ended)renew()}
      catch{disconnected()}
    },8000)
  }

  // These signed attributes cannot be changed by a participant. A second
  // speaker may not subscribe, even if they modify their browser client.
  function approved(person:RemoteParticipant){
    return agent&&!!listener&&person.identity.startsWith('speaker-')&&person.attributes['nexus.role']==='speaker'
      &&person.attributes['nexus.listener']===listener&&person.attributes['nexus.consent']==='meeting-audio-v1'
  }
  function roster(){
    if(ended||!agent)return
    const present=[...room.remoteParticipants.values()].filter(approved).map(p=>({
      name:p.name||'发言人',receiving:[...tracks.values()].some(t=>t.owner===p.identity)
    }))
    input.onPeople(present)
  }
  function release(sid:string){
    tracks.get(sid)?.stop()
    tracks.delete(sid)
    roster()
  }
  function subscribe(pub:RemoteTrackPublication,p:RemoteParticipant){
    if(!ended&&approved(p)&&pub.source===Track.Source.Microphone&&pub.kind===Track.Kind.Audio)pub.setSubscribed(true)
  }
  function receive(pub:RemoteTrackPublication,p:RemoteParticipant){
    const raw=pub.track?.mediaStreamTrack,sid=pub.trackSid
    if(ended||tracks.has(sid)||pub.isMuted||!raw||raw.readyState!=='live')return
    if(!approved(p)||pub.source!==Track.Source.Microphone||raw.kind!=='audio'){pub.setSubscribed(false);return}
    // Chromium can deliver silent Web Audio samples for a remote RTP track
    // without a media sink. Keep this decoder muted to prevent room feedback.
    const sink=document.createElement('audio')
    sink.muted=true
    sink.srcObject=new MediaStream([raw])
    const onEnd=()=>release(sid)
    raw.addEventListener('ended',onEnd,{once:true})
    let cleanup:(()=>void)|undefined
    const entry={owner:p.identity,stop:()=>{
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
    const grant:Ticket=await check('join')
    if(ended){void check('leave').catch(()=>{});return}
    listener=grant.listener
    renew()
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
    if(agent){
      for(const person of room.remoteParticipants.values())for(const pub of person.audioTrackPublications.values())subscribe(pub,person)
      input.onActive(input.name)
      roster()
      return
    }
    const host=room.remoteParticipants.get(listener)
    if(!host||host.attributes['nexus.role']!=='agent')throw new MeetingError('管家尚未就绪，请在管家入会后再开麦。')
    room.localParticipant.setTrackSubscriptionPermissions(false,[{participantIdentity:listener,allowAll:true}])
    mic=await navigator.mediaDevices.getUserMedia({video:false,audio:{echoCancellation:true,noiseSuppression:true}})
    if(ended){stopMic();return}
    const raw=mic.getAudioTracks()[0]
    if(!raw)throw new MeetingError('未找到可用的麦克风。')
    raw.addEventListener('ended',()=>close('麦克风已断开。'),{once:true})
    await room.localParticipant.publishTrack(raw,{source:Track.Source.Microphone})
    if(ended){stopMic();return}
    input.onActive(host.name||'管家')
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
