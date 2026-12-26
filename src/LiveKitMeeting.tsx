import {useEffect,useImperativeHandle,useLayoutEffect,useRef,useState,type Ref} from 'react'
import {AudioLines,Check,Headphones,LoaderCircle,Mic,MicOff,RefreshCw,Square,SquareArrowOutUpRight} from 'lucide-react'
import {connectVoice,voiceStatus,type LocalRole,type OnVoice,type VoicePresence,type VoiceStatus} from './livekit-session.ts'
import {acquireCapture} from './meeting-audio.ts'
import {useMeetingActivity} from './meeting-leave.tsx'
import './livekit-meeting.css'

type Props={ref?:Ref<{stop:(holdUntil?:AbortSignal)=>void}>;roomId:string;sessionRev:number;name:string;onTrack:OnVoice}
type Status='joining'|'active'
type Lobby=VoiceStatus|{state:'checking'|'error'}
type Listener={name:string;generation:string}
const checking:Lobby={state:'checking'}

export default function LiveKitMeeting({ref,roomId,sessionRev,name,onTrack}:Props){
  const [state,setState]=useState<Partial<Record<LocalRole,Status>>>({})
  const [speaker,setSpeaker]=useState('')
  const [host,setHost]=useState<Listener>()
  const [consent,setConsent]=useState('')
  const [people,setPeople]=useState<VoicePresence[]>([])
  const [message,setMessage]=useState('')
  const [lobby,setLobby]=useState<Lobby>(checking)
  const [received,setReceived]=useState(false)
  const [retry,refresh]=useState(0)
  const active=useRef<Partial<Record<LocalRole,()=>void>>>({})
  const capture=useRef<AbortController|null>(null)
  const latest=useRef(onTrack)
  latest.current=onTrack
  const agent=state.agent,voice=state.speaker
  const receiving=voice==='active'||people.some(p=>p.receiving)
  useMeetingActivity(agent==='active'?receiving?'listening':'room':voice==='active'?'speaker':agent||voice?'requesting':undefined)
  const supported=['localhost','127.0.0.1'].includes(location.hostname)&&window.isSecureContext&&typeof RTCPeerConnection!=='undefined'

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
    setState({});setSpeaker('');setHost(undefined);setConsent('');setPeople([]);setMessage('')
    setLobby(checking);setReceived(false)
    return ()=>stop()
  },[roomId,sessionRev,name])

  // The lobby is passive. It never joins, renews a participant's lease,
  // prompts for microphone access or discloses the other speakers' names.
  useEffect(()=>{
    if(!supported||agent||voice)return
    const controller=new AbortController()
    let timer=0,pending=false
    async function update(){
      if(pending||controller.signal.aborted)return
      pending=true
      clearTimeout(timer)
      let status:Lobby
      try{status=await voiceStatus(roomId,sessionRev,controller.signal)}
      catch{status={state:'error'}}
      pending=false
      if(controller.signal.aborted||active.current.agent||active.current.speaker)return
      setLobby(status)
      const generation=status.state==='ready'&&!status.full?status.generation:''
      setConsent(previous=>previous===generation?previous:'')
      timer=window.setTimeout(update,document.hidden?5000:status.state==='starting'?800:2000)
    }
    void update()
    document.addEventListener('visibilitychange',update)
    return ()=>{controller.abort();clearTimeout(timer);document.removeEventListener('visibilitychange',update)}
  },[roomId,sessionRev,name,agent,voice,supported,retry])

  const remote=lobby.state==='ready'?lobby:undefined
  const listener=agent==='active'?host:remote
  const full=agent==='active'?people.length>=8:remote?.full
  const canSpeak=!!listener&&!full
  const confirmed=!!listener&&consent===listener.generation
  async function join(role:LocalRole){
    const slots=active.current
    if(slots[role])return
    if(role==='speaker'&&(!canSpeak||!confirmed||!speaker.trim()))return
    if(role==='agent'&&(slots.speaker||lobby.state!=='idle'))return
    setMessage('')
    setState(before=>({...before,[role]:'joining'}))
    setLobby(checking)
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
        refresh(n=>n+1)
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
    }else{
      setReceived(false)
      setHost(listener)
    }
    const assistant=name.includes('管家')?name:name+'管家'
    slots[role]=connectVoice({roomId,sessionRev,role,name:role==='agent'?assistant:speaker.trim(),
      generation:role==='speaker'?listener?.generation:undefined,
      onTrack:(track,who)=>latest.current(track,who),
      onPeople:items=>{if(active.current===slots)setPeople(items)},
      onReception:value=>{if(active.current===slots)setReceived(value)},
      onActive:(label,generation)=>{
        if(active.current!==slots)return
        setState(before=>({...before,[role]:'active'}))
        setHost({name:label,generation})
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
        if(!slots.agent)setHost(undefined)
        setConsent('');setReceived(false);setLobby(checking)
        setState(before=>({...before,[role]:undefined}))
        if(reason)setMessage(reason)
      }
    })
  }
  if(!supported)return <p className="meet-warning">请在运行 Nexus 的电脑上，用支持 WebRTC 的浏览器打开本机地址。</p>

  const listening=agent==='active'
  const count=people.filter(p=>p.receiving).length
  const joining=agent==='joining'||!voice&&!agent&&['checking','starting'].includes(lobby.state)
  let title='正在核对本场连接…',detail='麦克风保持关闭。'
  if(listening){
    title=host?.name+(count?' · 正在听会':' · 已入会')
    detail=count?'本页已接入 '+count+' 路音轨。请保留此页，在这里结束并生成纪要。':'正在等待发言人开麦。管家只听会，不发言。'
  }else if(agent)title='正在连接本机会议室…'
  else if(remote||voice){
    title=(remote?.name||host?.name||'管家')+' · 已在另一页入会'
    detail=remote?.full?'8 个发言席已满，请等待空位。':voice?'本页只发言，不接收其他人的音频。请在管家页结束会议。':
      '不用重复邀请。请在下方确认姓名和授权，再开麦。'
  }else if(lobby.state==='idle'){
    title='管家尚未入会'
    detail='请先邀请管家。麦克风会保持关闭，直到你同意开麦。'
  }else if(lobby.state==='starting')title='另一页正在连接管家…'
  else if(lobby.state==='unavailable'){
    title='本机会议室暂不可用'
    detail='其他会议正在使用本机音频服务。可稍后重试或改用其他听会方式。'
  }else if(lobby.state==='error'){
    title='暂时无法确认管家是否在场'
    detail='麦克风已关闭。请检查本机服务和会议授权。'
  }
  return <section className="lk-meeting" aria-label="本机语音会议">
    <header>
      <span className="lk-icon" data-ready={listening||!!remote||!!voice}>
        {joining?<LoaderCircle className="spin" size={20}/>:<Headphones size={20}/>}
      </span>
      <div role="status"><strong>{title}</strong><small>{detail}</small></div>
      {agent?<button type="button" className="btn lk-stop" onClick={()=>active.current.agent?.()}><Square size={13}/>{listening?'停听并离会':'取消入会'}</button>:
        !voice&&lobby.state==='idle'?<button type="button" className="btn primary" onClick={()=>void join('agent')}>请管家入会</button>:
        !voice&&(lobby.state==='error'||lobby.state==='unavailable')&&<button type="button" className="btn" onClick={()=>{setLobby(checking);refresh(n=>n+1)}}><RefreshCw size={14}/>重新检查</button>}
    </header>
    {listening&&!!people.length&&<ul className="lk-people" aria-label="发言人音轨" aria-live="polite">
      {people.map(p=><li key={p.name} data-live={p.receiving}>
        {p.receiving?<AudioLines size={15}/>:<MicOff size={14}/>}{p.name} · {p.receiving?'音轨已接入':'等待音轨'}
      </li>)}
    </ul>}
    {(voice||canSpeak)&&<div className="lk-self">
      {voice?<><div role="status">
          <strong><Mic size={16}/>{speaker.trim()} · {voice==='active'?'麦克风已开启':'正在请求开麦…'}</strong>
          <small>{voice==='joining'?'请在浏览器中确认麦克风权限。':received?<><Check size={14}/>管家已接入你的音轨</>:'等待管家确认接入，请稍后发言。'}</small>
        </div>
        <button type="button" className="btn lk-stop" onClick={()=>active.current.speaker?.()}><MicOff size={15}/>{voice==='active'?'关闭麦克风':'取消开麦'}</button></>:
      <><div className="lk-person">
        <input type="text" autoComplete="off" aria-label="我的参会姓名" placeholder="我的参会姓名" value={speaker} maxLength={20}
          onChange={e=>{setSpeaker(e.target.value);setConsent('')}}/>
        <label><input type="checkbox" checked={confirmed} onChange={e=>setConsent(e.target.checked&&listener?listener.generation:'')}/>我同意管家接收并转写我的发言</label>
      </div>
      <button type="button" className="btn" disabled={!confirmed||!speaker.trim()} onClick={()=>void join('speaker')}><Mic size={15}/>以本人身份开麦</button></>}
    </div>}
    {listening&&<footer>
      {full?<small>8 个发言席已满。有人离开后可以继续加入。</small>:<>
        <a href="/#/meeting-desk" target="_blank" rel="noopener noreferrer" className="text-button">在新页发言<SquareArrowOutUpRight size={14}/></a>
        <small>新页沿用当前工作区权限。选择「独立入会」并确认授权，同一支麦克风只开一次。</small>
      </>}
    </footer>}
    {message&&<p className="meet-warning" role="alert">{message}</p>}
  </section>
}
