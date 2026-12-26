import {useImperativeHandle,useLayoutEffect,useRef,useState,type Ref} from 'react'
import {Headphones,Mic,MicOff,Radio,Square} from 'lucide-react'
import {connectVoice,type LocalRole,type OnVoice,type VoicePresence} from './livekit-session.ts'
import {acquireCapture} from './meeting-audio.ts'
import './livekit-meeting.css'

type Props={ref?:Ref<{stop:(holdUntil?:AbortSignal)=>void}>;roomId:string;sessionRev:number;name:string;onTrack:OnVoice}
type Status='joining'|'active'

export default function LiveKitMeeting({ref,roomId,sessionRev,name,onTrack}:Props){
  const [state,setState]=useState<Partial<Record<LocalRole,Status>>>({})
  const [speaker,setSpeaker]=useState('')
  const [host,setHost]=useState('')
  const [consent,setConsent]=useState(false)
  const [people,setPeople]=useState<VoicePresence[]>([])
  const [message,setMessage]=useState('')
  const active=useRef<Partial<Record<LocalRole,()=>void>>>({})
  const capture=useRef<AbortController|null>(null)
  const latest=useRef(onTrack)
  latest.current=onTrack
  function stop(holdUntil?:AbortSignal){
    const old=active.current,lock=capture.current
    active.current={}
    capture.current=null
    // Disconnect immediately, but keep another tab from ending the meeting
    // until the parent's final queued speech request has settled.
    if(lock){
      if(holdUntil&&!holdUntil.aborted)holdUntil.addEventListener('abort',()=>lock.abort(),{once:true})
      else lock.abort()
    }
    try{old.speaker?.()}finally{old.agent?.()}
  }
  useImperativeHandle(ref,()=>({stop}),[])
  useLayoutEffect(()=>{
    setState({});setSpeaker('');setHost('');setConsent(false);setPeople([]);setMessage('')
    return ()=>stop()
  },[roomId,sessionRev,name])

  async function join(role:LocalRole){
    const slots=active.current
    if(slots[role]||role==='speaker'&&(!consent||!speaker.trim()))return
    setMessage('')
    setState(before=>({...before,[role]:'joining'}))
    if(role==='agent'){
      // A speaker may publish into another tab's room. Only the listening
      // agent competes with other recording sources for the room's lock.
      const lock=new AbortController()
      capture.current=lock
      const cancel=()=>{
        if(active.current!==slots||capture.current!==lock)return
        capture.current=null
        lock.abort()
        delete slots.agent
        setState(before=>({...before,agent:undefined}))
      }
      slots.agent=cancel
      try{await acquireCapture(roomId,lock.signal)}
      catch(error){
        if(!lock.signal.aborted&&capture.current===lock){
          cancel()
          setMessage(error instanceof Error?error.message:'暂时无法确认本场采集状态。')
        }
        return
      }
      if(lock.signal.aborted||capture.current!==lock||active.current!==slots)return
    }
    const assistant=name.includes('管家')?name:name+'管家'
    slots[role]=connectVoice({roomId,sessionRev,role,name:role==='agent'?assistant:speaker.trim(),
      onTrack:(track,who)=>latest.current(track,who),
      onPeople:items=>{if(active.current===slots)setPeople(items)},
      onActive:label=>{
        if(active.current!==slots)return
        setState(before=>({...before,[role]:'active'}))
        setHost(label)
      },
      onClosed:reason=>{
        if(active.current!==slots)return
        delete slots[role]
        if(role==='agent'){
          capture.current?.abort()
          capture.current=null
          slots.speaker?.()
          setPeople([])
        }
        if(role==='speaker')setConsent(false)
        setState(before=>({...before,[role]:undefined}))
        if(reason)setMessage(reason)
      }
    })
  }
  const agent=state.agent,voice=state.speaker
  const supported=['localhost','127.0.0.1'].includes(location.hostname)&&window.isSecureContext&&typeof RTCPeerConnection!=='undefined'
  if(!supported)return <p className="meet-warning">请在运行 Nexus 的电脑上，用支持 WebRTC 的浏览器打开本机地址。</p>
  return <section className="lk-meeting" aria-label="本机语音会议">
    <header><span className="lk-icon"><Headphones size={19}/></span>
      <div><strong>{agent==='active'?host+' · 正在听会':agent?'正在连接本机会议…':'本机语音会议'}</strong>
        <small>{agent==='active'?'只接收已同意的麦克风音轨，不播放声音。':voice==='active'?host+' 正在接收你的发言。':'管家单独入会。你的麦克风默认关闭。'}</small></div>
      {agent?<button type="button" className="btn lk-stop" onClick={()=>active.current.agent?.()}><Square size={13}/>{agent==='active'?'停听并离会':'取消入会'}</button>:
        !voice&&<button type="button" className="btn primary" onClick={()=>join('agent')}>请管家入会</button>}
    </header>
    {agent==='active'&&<div className="lk-people" role="status">
      <span><Radio size={15}/>{people.length?'本场发言人 '+people.length:'等待发言人同意开麦'}</span>
      {people.map(p=><span key={p.name} className="lk-badge" data-live={p.receiving}>{p.name} · {p.receiving?'音轨已接入':'等待音轨'}</span>)}
    </div>}
    <div className="lk-self">
      {voice?<><div><strong>{speaker.trim()} · {voice==='active'?'麦克风已开启':'正在连接麦克风…'}</strong>
        <small>关闭麦克风后会停止发布本人的音轨。</small></div>
        <button type="button" className="btn lk-stop" onClick={()=>active.current.speaker?.()}><MicOff size={15}/>{voice==='active'?'关闭麦克风':'取消开麦'}</button></>:
      <><div className="lk-person">
        <input type="text" autoComplete="off" aria-label="我的参会姓名" placeholder="我的参会姓名" value={speaker} maxLength={20}
          onChange={e=>{setSpeaker(e.target.value);setConsent(false)}}/>
        <label><input type="checkbox" checked={consent} onChange={e=>setConsent(e.target.checked)}/>我同意管家接收并转写我的发言</label>
      </div>
      <button type="button" className="btn" disabled={!consent||!speaker.trim()||agent==='joining'} onClick={()=>join('speaker')}><Mic size={15}/>以本人身份开麦</button></>}
    </div>
    <small>仅限这台电脑。同一工作区可另开会议标签页，由每位发言人自行确认姓名和授权。网页离开后自动断开。</small>
    {message&&<p className="meet-warning" role="alert">{message}</p>}
  </section>
}
