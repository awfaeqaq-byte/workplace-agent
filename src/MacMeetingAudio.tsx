import {useEffect,useImperativeHandle,useRef,useState,type ReactNode,type Ref} from 'react'
import {AppWindow, Check, MicOff, MonitorSpeaker, Pause, Play, RefreshCw, Square} from 'lucide-react'
import type {CaptureControl,PrepareMic} from './MeetingCapture.tsx'
import {acquireCapture} from './meeting-audio.ts'
import {workspaceFetch, workspaceOwner} from './workspace-intent.ts'
import './mac-meeting-audio.css'

type App = {name:string;pid:number;choice:string;instance:string;speakerHints?:boolean}
type Props = {
  ref:Ref<CaptureControl>;roomId:string;sessionRev:number;refresh:()=>void
  disabled?:boolean;onActive?:(active:boolean)=>void
  prepareMic?:PrepareMic;children?:ReactNode;preferTencent?:boolean;preferMic?:boolean
}
type Capture = {
  owner:object;abort:AbortController;lease:string;started:boolean;ready:boolean;count:number
  timer?:number;finishing?:Promise<boolean>;labeled?:number
  mic?:ReturnType<PrepareMic>;micTail?:Promise<boolean>;micCount:number
  resolveEnd?:(ok:boolean)=>void
}
const path='/v1/chat/meeting-mac-audio'
const labels=(n?:number)=>n===undefined?'':n?' · '+n+' 段已标注发言人':' · 暂未标注发言人'
const issue=(e:unknown)=>e instanceof Error&&e.name==='Error'?e.message:'本机连接已中断，应用听会已停止。请核对最后一段。'

export default function MacMeetingAudio({ref,roomId,sessionRev,refresh,disabled,onActive,prepareMic,children,preferTencent,preferMic}:Props){
  const [apps,setApps]=useState<App[]>([])
  const [chosen,choose]=useState('')
  const [permission,permit]=useState<{roomId:string;sessionRev:number;owner:object}>()
  const consent=permission?.roomId===roomId&&permission.sessionRev===sessionRev&&permission.owner===workspaceOwner()
  const allow=(yes:boolean)=>permit(yes?{roomId,sessionRev,owner:workspaceOwner()}:undefined)
  const [withMic,includeMic]=useState(false)
  const micSuggested=useRef(!!(preferTencent&&preferMic&&prepareMic))
  const [mic,setMic]=useState<'off'|'pending'|'live'|'stopping'>('off')
  const [micCount,setMicCount]=useState(0)
  const [appSound,setAppSound]=useState('')
  const [speakerStatus,setSpeakerStatus]=useState('')
  const [labeled,setLabeled]=useState<number>()
  const [notice,note]=useState('')
  const [error,warn]=useState('')
  const [phase,setPhase]=useState<'idle'|'listing'|'starting'|'live'|'finishing'|'paused'>('idle')
  const [count,seen]=useState(0)
  const app=apps.find(a=>a.choice===chosen)
  const speakerHints=app?.speakerHints===true
  const current=useRef<Capture|undefined>(undefined)
  const listing=useRef<AbortController|undefined>(undefined)
  const events=useRef({refresh,onActive})
  events.current={refresh,onActive}
  const paused=phase==='paused'
  const active=!paused&&phase!=='idle'&&phase!=='listing'
  const valid=(f:Capture)=>current.current===f&&!f.abort.signal.aborted&&workspaceOwner()===f.owner

  async function post(op:string,fields:object={},signal?:AbortSignal) {
    const response=await workspaceFetch(path,{
      method:'POST',cache:'no-store',keepalive:op==='cancel',
      headers:{'content-type':'application/json','x-session-revision':String(sessionRev)},
      body:JSON.stringify({op,id:roomId,...fields}),signal:signal??AbortSignal.timeout(op==='finish'?24000:9000)
    })
    if(!response.ok){
      const body=await response.json().catch(()=>({}))
      throw Error(body.message||'当前工作区未配对，或本次听会已失效。请在本机重新确认。')
    }
    return response
  }
  function clearSelection(){
    setApps([]);choose('');allow(false);includeMic(false)
  }
  function reset(f:Capture,message='',notify=true,resume?:{mic:boolean}){
    if(f!==current.current)return
    current.current=undefined
    clearInterval(f.timer)
    f.resolveEnd?.(false)
    f.mic?.cancel()
    f.abort.abort()
    events.current.onActive?.(false)
    if(notify){
      setPhase(resume?'paused':'idle');warn('');note(message)
      setSpeakerStatus('')
      if(resume)includeMic(resume.mic)
      else clearSelection()
      setMic('off')
      if(f.count||f.micCount)events.current.refresh()
    }
  }
  function cancel(notify=true,message='已停止。未提交的最后一段已丢弃。'){
    listing.current?.abort()
    const f=current.current
    if(!f){
      if(notify){clearSelection();setPhase('idle');note('')}
      return
    }
    if(valid(f)&&f.started)void post('cancel',{lease:f.lease}).catch(()=>{})
    reset(f,message,notify)
  }
  function micLost(f:Capture,reason:string){
    if(!valid(f)||!f.mic||f.finishing||f.micTail)return
    f.mic.cancel();f.mic=undefined
    setMic('off')
    warn('麦克风未在收音，当前只听应用。'+reason)
  }
  function startMic(f:Capture){
    if(!f.mic)return
    setMic('pending')
    void f.mic.start().then(()=>{
      if(valid(f)&&f.mic&&!f.micTail&&!f.finishing)setMic('live')
    }).catch(e=>micLost(f,e instanceof Error?e.message:'请检查麦克风权限。'))
  }
  function stopMic(f:Capture){
    if(f.micTail)return f.micTail
    if(!f.mic)return Promise.resolve(true)
    setMic('stopping')
    f.micTail=f.mic.finish().then(ok=>{
      if(valid(f)){
        f.mic=undefined
        setMic('off')
        if(!ok)warn('麦克风尾段未处理完成，请核对本场转写。')
      }
      return ok
    })
    return f.micTail
  }
  function finish(pause=false):Promise<boolean>{
    const f=current.current
    if(!f)return Promise.resolve(true)
    if(!f.ready){cancel();return Promise.resolve(true)}
    if(f.finishing)return f.finishing
    // Never restart a microphone that was turned off, lost, or awaiting permission.
    const resume=pause?{mic:mic==='live'&&!!f.mic&&!f.micTail}:undefined
    setPhase('finishing')
    f.finishing=(async()=>{
      try{
        // The native stream and finish response can arrive in either order.
        // Hold the lease until both sources have submitted their last words.
        const end=new Promise<boolean>(resolve=>{f.resolveEnd=resolve})
        const [result,appDone,micDone]=await Promise.all([
          post('finish',{lease:f.lease}).then(r=>r.json()),end,stopMic(f)
        ])
        if(!valid(f))return false
        if(!appDone||result.finished!==true||!micDone)throw Error('尾段没有完成转写，请先核对本场已有内容。')
        reset(f,'本次已收录 '+(f.count+f.micCount)+' 段'+(withMic||f.micCount?'（应用 '+f.count+' 段，麦克风 '+f.micCount+' 段）':'')+labels(f.labeled)+'，请核对转写。',true,resume)
        return true
      }catch(e){
        if(valid(f)){cancel(true,'');warn(issue(e))}
        return false
      }
    })()
    return f.finishing
  }
  useImperativeHandle(ref,()=>({finish:()=>finish(),cancel:()=>cancel()}))
  useEffect(()=>{
    const leave=()=>cancel()
    const offline=()=>cancel(true,'连接已断开，已停止应用听会。')
    const unload=(e:BeforeUnloadEvent)=>{if(current.current){e.preventDefault();e.returnValue=true}}
    window.addEventListener('pagehide',leave)
    window.addEventListener('nexus-session-stale',leave)
    window.addEventListener('offline',offline)
    window.addEventListener('beforeunload',unload)
    return ()=>{
      window.removeEventListener('pagehide',leave)
      window.removeEventListener('nexus-session-stale',leave)
      window.removeEventListener('offline',offline)
      window.removeEventListener('beforeunload',unload)
      cancel(false)
    }
  },[roomId,sessionRev])

  function selectApp(choice:App){
    choose(choice.choice)
    allow(false)
    includeMic(micSuggested.current&&choice.speakerHints===true)
  }
  async function availableApps(signal:AbortSignal):Promise<App[]>{
    const r=await post('list',{},AbortSignal.any([signal,AbortSignal.timeout(10000)]))
    return (await r.json()).apps
  }
  async function list(){
    if(disabled||current.current||phase==='listing')return
    listing.current?.abort()
    const controller=new AbortController()
    listing.current=controller
    warn('');note('');clearSelection();setPhase('listing')
    setSpeakerStatus('')
    try{
      const apps=await availableApps(controller.signal)
      if(controller.signal.aborted)return
      setApps(apps)
      // Only the signed Tencent target has this capability. A display name
      // cannot select another application, and a suggestion never starts it.
      const candidates=preferTencent?apps.filter(a=>a.speakerHints):[]
      if(candidates.length===1)selectApp(candidates[0])
      note(apps.length?'':'未找到受支持且已签名的会议应用。请先打开应用并入会。')
    }catch(e){if(!controller.signal.aborted)warn(issue(e))}
    finally{if(!controller.signal.aborted)setPhase('idle')}
  }

  async function begin(){
    if(disabled||!app||!consent||current.current)return
    micSuggested.current=false
    const prior=paused?{count,micCount,labeled}:{count:0,micCount:0,labeled:undefined}
    const f:Capture={owner:workspaceOwner(),abort:new AbortController(),lease:crypto.randomUUID(),started:false,ready:false,...prior}
    current.current=f
    setPhase('starting');note('');warn('');seen(f.count);setMicCount(f.micCount);setAppSound('');setLabeled(f.labeled);events.current.onActive?.(true)
    try{
      if(withMic&&prepareMic)f.mic=prepareMic(reason=>micLost(f,reason),n=>{
        if(valid(f)){f.micCount=prior.micCount+n;setMicCount(f.micCount)}
      })
      await acquireCapture(roomId,f.abort.signal)
      if(!valid(f))return
      let choice=app.choice
      if(paused){
        const fresh=await availableApps(f.abort.signal)
        if(!valid(f))return
        const same=fresh.find(a=>a.instance&&a.instance===app.instance&&a.pid===app.pid&&a.speakerHints===app.speakerHints)
        if(!same)throw Error('原会议应用已退出或重启。已保留转写，请重新选择应用。')
        choice=same.choice
      }
      f.started=true
      const response=await post('start',{lease:f.lease,choice,consent:true,
        ...speakerHints?{speakerHints:true}:{}},f.abort.signal)
      if(!valid(f))return
      if(!response.body)throw Error('本机未返回听会状态。')
      const reader=response.body.pipeThrough(new TextDecoderStream()).getReader()
      let text='',pinging=false,lastPulse=Date.now(),lastReply=0
      // Respond to the server's streamed heartbeat. Browser timers alone may
      // be heavily throttled when the participant switches to the meeting app.
      const renew=()=>{
        if(pinging||Date.now()-lastReply<3000)return
        if(!valid(f)){cancel();return}
        lastReply=Date.now()
        pinging=true
        void post('pulse',{lease:f.lease},AbortSignal.timeout(5000))
          .catch(e=>{if(valid(f)&&!f.finishing){cancel(true,'');warn(issue(e))}})
          .finally(()=>{pinging=false})
      }
      f.timer=window.setInterval(()=>{
        if(current.current===f&&Date.now()-lastPulse>12000)cancel(true,'本机连接超时，已停止应用听会。')
      },3000)
      while(valid(f)){
        const part=await reader.read()
        if(!valid(f))return
        if(part.done)throw Error('应用端连接中断，已停止采集。请核对最后一段。')
        text+=part.value
        if(text.length>16384)throw Error('应用端状态异常，已停止采集。')
        const lines=text.split('\n')
        text=lines.pop()??''
        for(const row of lines){
          if(!row)continue
          const event=JSON.parse(row)
          if(speakerHints&&(event.state==='heard'||event.state==='finished')){
            f.labeled=event.labeled===undefined?undefined:(prior.labeled??0)+event.labeled
            setLabeled(f.labeled)
          }
          if(event.state==='pulse'){
            lastPulse=Date.now();renew()
            if(f.ready&&event.detail)setAppSound(event.detail==='sound'?'收到声音':event.detail==='quiet'?'当前安静':'等待音频数据')
            continue
          }
          if(event.state==='finished'){
            clearInterval(f.timer)
            f.count=prior.count+event.count;seen(f.count);f.resolveEnd?.(true)
            if(!f.finishing)reset(f,'应用听会已结束，请核对转写。')
            return
          }
          if(event.state==='stopped'){reset(f,event.detail||'已停止采集。');return}
          if(event.state==='listening'&&!f.ready){f.ready=true;setPhase('live');startMic(f)}
          if(event.state==='speaker'&&speakerHints)setSpeakerStatus(event.detail)
          if(event.state==='heard'){f.count=prior.count+event.count;seen(f.count);events.current.refresh()}
        }
      }
    }catch(e){if(valid(f)){cancel(true,'');warn(issue(e))}}
  }

  return <section className="mac-meeting" aria-label="Mac 应用听会">
    <div className="mac-heading">
      <span><MonitorSpeaker size={18}/>Mac 应用听会</span>
      {!active&&<button type="button" className="text-button" disabled={disabled||phase==='listing'} onClick={()=>void list()}>
        <RefreshCw size={14}/>{phase==='listing'?'正在查找…':paused?'重新选择应用':apps.length?'刷新应用':'查看可用应用'}
      </button>}
    </div>
    {paused?<div className="mac-controls">
      <span role="status"><strong>已暂停收音 · {app?.name}{withMic?'和麦克风':''}</strong>
        <small>{consent?'继续时会核对原应用，请在 Mac 上确认。':'本次授权已失效，请重新选择应用。'}</small></span>
      <button type="button" className="btn primary" disabled={disabled||!consent} onClick={()=>void begin()}><Play size={14}/>继续收音</button>
    </div>:!active?<><p>{preferTencent?'先在腾讯会议入会，再核对下方应用与收音范围。':'先在腾讯会议、飞书或 Zoom 入会。'}{withMic?'将同时听应用声音和你的麦克风。':'默认只听所选应用播放的声音，包括提示音。要同时记录自己的发言，请在选中应用后勾选麦克风。'}</p>
      {apps.length>0&&<>
        <div className="mac-choices" role="group" aria-label="选择一个会议应用">
          {apps.map(a=><button key={a.choice} type="button" disabled={disabled} aria-pressed={chosen===a.choice}
            onClick={()=>{if(a.choice!==chosen)selectApp(a)}}>
            <AppWindow size={17}/><span>{a.name}<small>PID {a.pid}</small></span>{a.choice===chosen&&<Check size={16}/>}
          </button>)}
        </div>
        {app&&prepareMic&&<label className="mr-check mac-mic">
          <input type="checkbox" checked={withMic} disabled={disabled} onChange={e=>{micSuggested.current=false;includeMic(e.target.checked);allow(false)}}/>
          <span>同时收录我的麦克风（可选）
            <small>应用和麦克风分开转写，汇入本场记录。建议戴耳机，避免重复收音。</small>
            <small>在{app.name}里静音后，Nexus 仍能听到你。可在这里单独关闭麦克风。</small>
          </span>
        </label>}
        <label className="mr-check"><input type="checkbox" checked={consent} disabled={!app||disabled} onChange={e=>allow(e.target.checked)}/>
          <span>已获参会人许可，允许本次转写{app?'「'+app.name+'」':'所选应用'}{withMic?'和麦克风':''}的声音{speakerHints?'并读取发言昵称':''}。
            <small>{speakerHints?'本机自动按腾讯会议「正在讲话」标注发言人，读不到昵称时继续转写。':'本机离线处理，不推断发言人。'}请在 Mac 上再次确认。</small>
          </span>
        </label>
        <button className="btn primary" type="button" disabled={!consent||!app||disabled} onClick={()=>void begin()}>确认应用并开始</button>
      </>}
    </>:<div className="mac-controls">
      <span role="status"><strong>{phase==='starting'?'等待 Mac 确认':phase==='finishing'?'正在处理尾段':'正在听会'} · {app?.name}{phase==='live'&&appSound?' · '+appSound:''}</strong>
        <small>应用已转写 {count} 段{labels(labeled)}{withMic?' · 麦克风已转写 '+micCount+' 段':''}。请保持本页打开。</small>
        {speakerHints&&phase==='live'&&<small>{speakerStatus||'正在检查能否读取发言人…'}</small>}</span>
      <div className="actions-row">
        {phase==='live'&&<>
          <button type="button" className="btn" onClick={()=>void finish(true)}><Pause size={14}/>暂停收音</button>
          <button type="button" className="text-button" onClick={()=>void finish()}><Square size={14}/>停止并保留尾段</button>
        </>}
        <button type="button" className="text-button" onClick={()=>cancel()}>{phase==='starting'?'取消听会':'立即停止并丢弃尾段'}</button>
      </div>
    </div>}
    {active&&withMic&&phase==='live'&&<div className="mac-mic">
      <div className="meet-line">
        <strong role="status">{mic==='pending'?'等待浏览器授权麦克风':mic==='live'?'麦克风正在收音':mic==='stopping'?'正在处理麦克风尾段':'麦克风已关闭 · 只听应用'}</strong>
        {(mic==='live'||mic==='pending')&&<button type="button" className="text-button" onClick={()=>{if(current.current)void stopMic(current.current)}}>
          <MicOff size={14}/>停止收录麦克风</button>}
      </div>
      {mic==='live'&&<>{children}<small>会议客户端静音不会关闭这里的麦克风。</small></>}
    </div>}
    {notice&&<small role="status">{notice}</small>}
    {error&&<p role="alert" className="meet-warning">{error}</p>}
  </section>
}
