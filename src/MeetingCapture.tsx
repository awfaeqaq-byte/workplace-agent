import {lazy,Suspense,useCallback,useEffect,useImperativeHandle,useRef,useState,type Ref} from 'react'
import {AppWindow,AudioLines,AudioWaveform,Captions,Check,FileAudio,Mic,MonitorSpeaker,Square,UsersRound} from 'lucide-react'
import {offsetLabel,formatTranscript,localMinutes,minuteCategories,type AudioSource,type TranscriptLine} from '../shared/meeting-minutes.ts'
import {dayAt,type RoomCommand,type RoomView} from '../shared/meeting-room.ts'
import {Overlay} from './ui.tsx'
import {acquireCapture,audioContext,audioTap,captureInputs,meetingRequest,pcmBase64,readRecording,type CaptureInput,type RecordingProgress,type Tap} from './meeting-audio.ts'
import {workspaceOwner} from './workspace-intent.ts'
import {useMeetingActivity} from './meeting-leave.tsx'
import type {MeetingMethod} from '../shared/meeting-links.ts'

const LiveKitMeeting=lazy(()=>import('./LiveKitMeeting.tsx'))
const MacMeetingAudio=lazy(()=>import('./MacMeetingAudio.tsx'))
export const macDesktop=/Mac/.test(navigator.platform)&&navigator.maxTouchPoints<2&&window.isSecureContext&&['127.0.0.1','localhost'].includes(location.hostname)
type SpeechStatus={ready:boolean;detail:string;model:string}
const sources=[
  {id:'room',title:'独立入会',label:'本机 LiveKit',icon:UsersRound},
  {id:'tab',title:'共享会议声音',label:'浏览器标签页',icon:MonitorSpeaker},
  {id:'mac',title:'Mac 应用',label:'腾讯会议等',icon:AppWindow},
  {id:'mic',title:'现场听会',label:'麦克风',icon:Mic},
  {id:'file',title:'转写录音',label:'音频文件',icon:FileAudio},
] as const
type Methods={value?:MeetingMethod|'caption'|'feishu';pick:(id:MeetingMethod)=>void;disabled:boolean;captions:()=>void;feishu?:()=>void}
export function MeetingMethods({value,pick,disabled,captions,feishu}:Methods){
  return <div className="mc-methods" role="group" aria-label="选择听会方式">
    {feishu&&<button disabled={disabled} type="button" aria-pressed={value==='feishu'} onClick={feishu}>
      <Captions size={18}/><span>飞书会议<small>机器人或本人跟随</small></span>{value==='feishu'&&<Check size={15}/>}</button>}
    {sources.filter(s=>s.id!=='mac'||macDesktop).map(({id,title,label,icon:Icon})=><button key={id} disabled={disabled} type="button"
      aria-pressed={id===value} onClick={()=>pick(id)}>
      <Icon size={18}/><span>{title}<small>{label}</small></span>{id===value&&<Check size={15}/>}</button>)}
    <button disabled={disabled} type="button" aria-pressed={value==='caption'} onClick={captions}>
      <Captions size={18}/><span>只用字幕<small>无需收音</small></span>{value==='caption'&&<Check size={15}/>}</button>
  </div>
}
// This GET checks local components only. It never opens a room, loads the
// model, lists apps, asks for a device, or authorizes a later capture.
function useSpeechCheck(sessionRev:number,method:MeetingMethod){
  const [status,setStatus]=useState<SpeechStatus>()
  const [attempt,retry]=useState(0)
  useEffect(()=>{
    const controller=new AbortController()
    const {signal}=controller
    meetingRequest<SpeechStatus>(sessionRev,'meetings/speech',undefined,signal)
      .then(data=>{if(!signal.aborted)setStatus(data)})
      .catch(()=>{if(!signal.aborted)setStatus({ready:false,model:'',detail:'暂时无法读取本机语音组件。'})})
    return ()=>controller.abort()
  },[sessionRev,attempt])
  const issue=method==='tab'&&!navigator.mediaDevices?.getDisplayMedia?'当前浏览器不支持共享会议声音。请改用桌面版 Chrome。':
    method==='mic'&&!navigator.mediaDevices?.getUserMedia?'当前浏览器无法开启麦克风。请在本机工作台重新打开。':''
  return {status:issue&&status?.ready?{...status,ready:false,detail:issue}:status,check:()=>{setStatus(undefined);retry(n=>n+1)}}
}
function MissingSpeech({status,check,captions}:{status:SpeechStatus;check:()=>void;captions:()=>void}){
  const [detail,command]=status.detail.split('。请在项目目录运行 ')
  return <div className="mc-missing">
    <div role="status"><strong>{detail.replace(/。$/,'')}</strong>
      {command&&<small>在项目目录运行 <code>{command}</code></small>}</div>
    <div className="actions-row">
      <button type="button" className="text-button" onClick={check}>重新检查语音组件</button>
      <button type="button" className="btn" onClick={captions}>改用字幕</button>
    </div>
  </div>
}
const prepare={
  room:'仅进入本机会议室。参会者自愿开麦后，管家才能听见。',
  tab:'共享会议标签页的音频可听到远端。自己的麦克风需另开。',
  mic:'只听现场麦克风。要听远端发言，请选「共享会议声音」'+(macDesktop?'或「Mac 应用」。':'。'),
  mac:'先在腾讯会议等客户端入会。选中应用后，勾选「同时收录我的麦克风」即可听到双方发言。',
  file:'授权后选择本机录音，文件在浏览器内解码。不会使用麦克风或进入外部会议。'
}
export function MeetingPreparation({sessionRev,method,captions,tencent}:{
  sessionRev:number;method:MeetingMethod;captions:()=>void;tencent?:'app'|'dual'
}){
  const {status,check}=useSpeechCheck(sessionRev,method)
  const detail=tencent&&method==='mac'?
    '请在腾讯会议客户端入会。'+(tencent==='dual'?'将预选腾讯会议和麦克风两路声音。':'将优先选择腾讯会议。')+'确认收音后才开始转写。':
    tencent==='dual'&&method==='tab'?'将预选会议标签页声音和麦克风。请在共享时勾选标签页音频。':prepare[method]
  return <div className="mc-prepare">
    <div className="meet-line">
      <small>{detail}</small>
      {(!status||status.ready)&&<span role="status" className="mc-badge">{status?'本机识别可用 · 未收音':'检查本机语音组件…'}</span>}
    </div>
    {status&&!status.ready&&<MissingSpeech status={status} check={check} captions={captions}/>}
  </div>
}
const help={
  room:'让管家以独立身份进入本机会议室。参会者自愿开麦后，管家按人转写，不发言、不发消息。',
  tab:'选择会议标签页并勾选「共享标签页音频」。默认只听网页播放的声音，通常不含你的发言。不读取画面，不推断说话人。',
  mic:prepare.mic,
  file:'选择 WAV、MP3 或 M4A 录音。浏览器在本机解码，最长 60 分钟、最大 100 MB。请每场只导入一份完整录音。',
}
const startLabel={room:'打开本机会议室',tab:'选择会议标签页',mic:'开启麦克风',file:'选择本机录音'}
export type CaptureControl={finish:()=>Promise<boolean>;cancel:()=>void}
export type PrepareMic=(onLost:(reason:string)=>void,onCount:(n:number)=>void)=>CaptureControl&{start:()=>Promise<void>}
type Props={
  ref:Ref<CaptureControl>;room:RoomView;sessionRev:number;name:string;preferred:MeetingMethod;tencent?:'app'|'dual'
  refresh:()=>void;busy:boolean;finish:()=>void;captions:()=>void;select:(id:MeetingMethod)=>void
}
type Flow={
  ctx?:AudioContext;devices:AbortController;taps:Set<Tap>;abort:AbortController;owner:object
  stopMic?:()=>void
  micLost?:(reason:string)=>void;micCount?:(n:number)=>void
  queue:Promise<void>;pending:number;count:number;stopping:boolean;failure:string;file?:ReturnType<typeof readRecording>
}
function newFlow():Flow{
  return {abort:new AbortController(),devices:new AbortController(),owner:workspaceOwner(),taps:new Set(),queue:Promise.resolve(),pending:0,count:0,failure:'',stopping:false}
}
const issue=(e:unknown)=>{
  if(e instanceof DOMException){
    if(e.name==='NotAllowedError'||e.name==='AbortError')return '未授权或已取消。没有启动采集。'
    if(e.name==='NotFoundError')return '未找到音频设备。可导入已有录音。'
    if(e.name==='NotReadableError')return '无法读取声音。请检查系统和浏览器的录音或共享权限。'
  }
  if(e instanceof TypeError)return '本机服务连接中断，已停止采集。请核对已有转写后再继续。'
  return e instanceof Error?e.message:'未能处理声音，请检查设备或改用定稿字幕。'
}
const sourceLabel={mic:'麦克风',tab:'会议标签页',file:'录音',room:'参会者',caption:'定稿字幕',mac:'会议应用',feishu:'飞书转写'}
type Channels={items:CaptureInput[];ctx:AudioContext}
const activityLabels={
  waiting:'等候声音',sound:'收到声音',quiet:'当前安静',longPause:'连续 1 分钟以上未收到明显声音',silent:'尚未收到声音',
  weak:'音量偏低',muted:'音轨暂不可用',missing:'未收到音频数据',
}
function InputMonitor({channels,level,micLevel}:{channels:Channels;level:number;micLevel:number}){
  const {items,ctx}=channels
  const [now,tick]=useState(()=>performance.now())
  const [failed,warn]=useState(false)
  useEffect(()=>{
    const refresh=()=>tick(performance.now())
    const timer=setInterval(refresh,500)
    ctx.addEventListener('statechange',refresh)
    for(const {track} of items){
      track.addEventListener('mute',refresh)
      track.addEventListener('unmute',refresh)
    }
    return ()=>{
      clearInterval(timer)
      ctx.removeEventListener('statechange',refresh)
      for(const {track} of items){
        track.removeEventListener('mute',refresh)
        track.removeEventListener('unmute',refresh)
      }
    }
  },[channels])
  if(ctx.state!=='running')return <div className="mc-check-sound" role="status">
    <strong>浏览器暂停了音频处理</strong>
    <small>{failed?'尚未恢复。请停止采集后重新选择音源。':'暂停期间的发言可能缺失。如无法恢复，请停止采集后重新选择音源。'}</small>
    <button type="button" className="text-button" onClick={()=>void ctx.resume().catch(()=>warn(true))}>恢复音频处理</button>
  </div>
  return <div className="mc-channels">{items.map(({source,track,signal})=>{
    const state=signal.state(now,!track.enabled||track.muted)
    const mic=source==='mic',extra=mic&&items.length>1
    const check=['silent','weak','muted','missing'].includes(state)
    const hint=state==='muted'?(mic?'请检查麦克风的静音键和系统输入。':'请检查会议网页的静音设置和共享状态。'):
      state==='missing'?'若现场有人说话，请停止采集，重新选择音源。':
      mic?'如正在发言，请靠近麦克风，检查系统输入设备和音量。':'如正在发言，请确认选中了播放声音的会议页，并共享了标签页音频。'
    return <div key={source} className={'mc-channel'+(check?' mc-check-sound':'')}>
      <small><b>{sourceLabel[source]}</b> · <span role="status">{activityLabels[state]}</span></small>
      <meter min={0} max={1} value={state==='muted'||state==='missing'?0:extra?micLevel:level}
        aria-label={items.length>1?sourceLabel[source]+'电平':'音频电平'}/>
      {(check||state==='longPause')&&<small>{hint}</small>}
      {extra&&<small>此麦克风不随会议网页静音。</small>}
    </div>
  })}</div>
}

type Verify=Extract<RoomCommand,{op:'verify'}>
type Edit={index:number;eventId:string;value:string;ready:number;process:boolean}
type FeedProps={room:RoomView;sessionRev:number;busy:boolean;verify:(cmd:Verify)=>Promise<boolean>}
export function TranscriptFeed({room,sessionRev,verify,busy}:FeedProps){
  const [lines,setLines]=useState<TranscriptLine[]>([])
  const [full,expand]=useState(false)
  const [failed,setFailed]=useState(false)
  const [retry,refresh]=useState(0)
  const [edit,modify]=useState<Edit>()
  const [hint,warn]=useState('')
  const edits=useRef(room.edits)
  useEffect(()=>{
    const reset=edits.current!==room.edits
    if(!reset&&room.batches<=lines.length){setFailed(false);return}
    const abort=new AbortController()
    meetingRequest<{from:number;lines:TranscriptLine[]}>(sessionRev,'meetings/transcript/'+room.id+'?from='+(reset?0:lines.length),undefined,abort.signal)
      .then(r=>{
        if(abort.signal.aborted)return
        edits.current=room.edits
        setLines(current=>reset?r.lines:current.length===r.from?[...current,...r.lines]:current)
        setFailed(false)
      }).catch(()=>{if(!abort.signal.aborted)setFailed(true)})
    return ()=>abort.abort()
  },[room.id,room.batches,room.edits,sessionRev,lines.length,retry])
  if(!lines.length&&!failed)return null
  const first=full?0:Math.max(lines.length-3,0)
  const original=edit&&lines[edit.index]
  const latest=edit&&edit.index===room.batches-1
  const process=!!(latest&&edit?.process)
  const verified=edit?.ready===room.rev
  const received=lines.slice(-8).filter(l=>l.source!=='caption')
  const cues=received.length?localMinutes(formatTranscript(received),dayAt(room.started)).items.filter(i=>i.kind!=='topic').slice(-3):[]
  async function send(){
    if(!edit||!verified||!edit.value.trim()||busy)return
    warn('')
    const ok=await verify({op:'verify',id:room.id,rev:room.rev,index:edit.index,text:edit.value.trim(),
      eventId:edit.eventId,confirmed:true,process})
    if(ok)modify(undefined)
    else warn('暂时未能核对。请检查发言内容、最新进度和授权后重试。')
  }
  return <div className="mc-feed">
    <div className="meet-line"><strong>转写记录 · {lines.length} 段</strong>
      {lines.length>3&&<button className="text-button" onClick={()=>expand(!full)}>{full?'只看最近三段':'查看全部转写'}</button>}
    </div>
    {failed&&<button className="text-button" onClick={()=>refresh(x=>x+1)}>未能获取最新转写，重新读取</button>}
    <div className="mc-lines" tabIndex={0} aria-label="本场转写">
      {lines.slice(first).map((l,i)=><div key={first+i}>
        <small>{offsetLabel(l.at)}　{l.reviewed?'已核对':l.speaker||sourceLabel[l.source]}{l.source!=='caption'&&' · 待核对'}</small>
        <p>{l.text}</p>
        {l.source!=='caption'&&<button className="text-button" disabled={busy} onClick={()=>{
          warn('');modify({index:first+i,eventId:crypto.randomUUID(),value:(l.speaker?l.speaker+'：':'')+l.text,ready:0,process:false})
        }}>校对这句</button>}
      </div>)}
    </div>
    {!!cues.length&&<div className="mc-cues">
      <small>最近发言中的线索 · 机器转写待核实</small>
      {cues.map((c,i)=><p key={i}><b>{c.kind==='decision'?'可能的决定':minuteCategories[c.kind]}</b>　{c.text}</p>)}
    </div>}
    {edit&&original&&<Overlay title="校对本句转写" sub={offsetLabel(original.at)+' · '+(original.speaker||sourceLabel[original.source])} close={()=>{if(!busy)modify(undefined)}}>
      <div className="meet-edit">
        <blockquote>{original.text}</blockquote>
        <label>发言人和原话<input type="text" maxLength={1600} value={edit.value} disabled={busy}
          placeholder="例如 许宁：我明天下午三点核对库存。" onChange={e=>modify({...edit,value:e.target.value,ready:0,eventId:crypto.randomUUID()})}/></label>
        {latest?<label className="meet-allow"><input type="checkbox" checked={process} disabled={busy} onChange={e=>modify({...edit,ready:0,process:e.target.checked,eventId:crypto.randomUUID()})}/>
          同时按本场权限处理这句。{room.auto?'明确承诺可能建立、调整或暂停本机核查提醒。':'仅提供跟进建议。'}{room.link?.recheck?'可触发已关联资料的复查。':''}{room.share?'可作为岗位邀请的备选原话。':''}</label>:
          <p className="meet-warning">补改只更新{room.minutes?'纪要':'本场转写'}并移除这句的候选，已设提醒保持不变。可在「会议中发现的事项」直接核对候选。</p>}
        <label className="meet-allow"><input type="checkbox" checked={verified} disabled={busy}
          onChange={e=>modify({...edit,ready:e.target.checked?room.rev:0})}/>我已核对发言人和原话，允许替换本场的这一句转写</label>
        {hint&&<p className="meet-warning" role="alert">{hint}</p>}
        <div className="actions-row end"><button className="btn" disabled={busy} onClick={()=>modify(undefined)}>取消</button>
          <button className="btn primary" disabled={busy||!verified||!edit.value.trim()} onClick={()=>void send()}>{process?'确认并按本场权限处理':room.minutes?'只更新纪要':'只更新本场转写'}</button></div>
      </div>
    </Overlay>}
  </div>
}

export function MeetingCapture({ref,room,sessionRev,name,preferred,tencent,refresh,busy,finish,captions,select}:Props){
  const [method,pick]=useState<MeetingMethod>(preferred==='mac'&&!macDesktop?'tab':preferred)
  const mac=useRef<CaptureControl>(null)
  const voice=useRef<{stop:(holdUntil?:AbortSignal)=>void}>(null)
  const [macActive,setMacActive]=useState(false)
  const {status,check}=useSpeechCheck(sessionRev,method)
  const [consent,confirm]=useState(false)
  const [withMic,includeMic]=useState(method==='tab'&&tencent==='dual')
  const [micLevel,meterMic]=useState(0)
  const [running,run]=useState<AudioSource>()
  const [starting,start]=useState(false)
  const [stopping,setStopping]=useState(false)
  const [progress,setProgress]=useState<RecordingProgress>()
  const [channels,showChannels]=useState<Channels>()
  const [error,setError]=useState('')
  const [notice,note]=useState('')
  const [queued,setQueued]=useState(0)
  const [tracks,setTracks]=useState(0)
  const [level,meter]=useState(0)
  const fileInput=useRef<HTMLInputElement>(null)
  const flow=useRef<Flow|undefined>(undefined)
  const refreshFn=useRef(refresh);refreshFn.current=refresh
  const live=(f:Flow)=>flow.current===f&&!f.abort.signal.aborted&&workspaceOwner()===f.owner
  const enabled=!!status?.ready&&!busy&&!running&&!starting&&!stopping
  useMeetingActivity(stopping?'finishing':macActive?'device':running==='file'||starting&&method==='file'?'file':starting&&method!=='room'?'requesting':running&&running!=='room'?'device':undefined,error)
  function reset(f:Flow,notify=true){
    if(flow.current!==f)return
    flow.current=undefined
    f.abort.abort()
    voice.current?.stop()
    f.devices.abort()
    for(const tap of f.taps)tap.cancel()
    f.taps.clear()
    void f.ctx?.close().catch(()=>{})
    if(notify){
      run(undefined);start(false);setStopping(false);setTracks(0);meter(0);confirm(false);setQueued(0)
      includeMic(false);meterMic(0);showChannels(undefined)
    }
  }
  function cancel(notify=true){
    const f=flow.current
    if(f)reset(f,notify)
  }
  async function drain(reason=''){
    const f=flow.current
    if(!f)return true
    if(f.stopping)return false
    if(f.file){setError('正在转写录音，请等待完成，或先取消剩余内容再结束会议。');return false}
    f.stopping=true
    setStopping(true)
    const flushed=[...f.taps].map(t=>t.finish())
    voice.current?.stop(f.abort.signal)
    f.devices.abort()
    await Promise.all(flushed)
    await f.queue
    if(!live(f))return false
    reset(f)
    refreshFn.current()
    if(f.failure){setError(f.failure);return false}
    if(!f.micLost)note(reason+(f.count?'已停止采集，本次转写 '+f.count+' 段。':'已停止。本次没有识别到清晰发言。'))
    return true
  }
  useImperativeHandle(ref,()=>({finish:()=>mac.current?.finish()??drain(),cancel:()=>{mac.current?.cancel();cancel()}}))
  useEffect(()=>{
    const halt=()=>cancel()
    const offline=()=>{if(flow.current){halt();setError('网络已断开，停止采集。请在恢复后核对最后一段。')}}
    window.addEventListener('pagehide',halt)
    window.addEventListener('offline',offline)
    window.addEventListener('nexus-session-stale',halt)
    return ()=>{
      cancel(false)
      window.removeEventListener('pagehide',halt)
      window.removeEventListener('offline',offline)
      window.removeEventListener('nexus-session-stale',halt)
    }
  },[sessionRev,room.id])
  function failFlow(f:Flow,message:string){
    f.failure=message
    reset(f)
    if(f.micLost)f.micLost(message)
    else setError(message)
  }
  function enqueue(f:Flow,pcm:Int16Array,at:number,source:AudioSource,speaker?:string){
    if(!live(f)){pcm.fill(0);return Promise.resolve()}
    if(f.pending>=8){
      pcm.fill(0)
      failFlow(f,'转写积压，已停止当前音源。请检查已收录片段，并补充未处理内容。')
      return Promise.resolve()
    }
    setQueued(++f.pending)
    const eventId=crypto.randomUUID()
    f.queue=f.queue.then(async()=>{
      if(!live(f)){pcm.fill(0);return}
      const payload={id:room.id,eventId,source,at,speaker,pcm:pcmBase64(pcm),consent:true}
      pcm.fill(0)
      for(let attempt=0;attempt<3;attempt++){
        try{
          const result=await meetingRequest<{accepted?:boolean}>(sessionRev,'meetings/speech',payload,f.abort.signal,32_000)
          if(live(f)&&result.accepted){f.count++;f.micCount?.(f.count);refreshFn.current()}
          return
        }catch(e){
          if(!live(f))return
          if(attempt<2&&e instanceof Error&&/正在处理另一段|正在转写上一段/.test(e.message)){
            await new Promise(r=>setTimeout(r,200*(attempt+1)));continue
          }
          failFlow(f,issue(e));refreshFn.current()
          return
        }
      }
    }).finally(()=>{if(live(f))setQueued(--f.pending)})
    return f.queue
  }
  const attach=useCallback((track:MediaStreamTrack,speaker?:string,input?:CaptureInput)=>{
    const f=flow.current
    if(!f?.ctx||!live(f)||f.stopping)return ()=>{}
    const startAt=Math.max(0,Date.now()-Date.parse(room.started))
    const source=input?.source??method
    if(source==='mac')return ()=>{}
    const label=source==='room'?speaker?.replace(/[^\p{L}\p{N} ._·-]/gu,'').trim().slice(0,20)||undefined:undefined
    const extra=method==='tab'&&input?.source==='mic'
    const display=extra?meterMic:meter
    const tap=audioTap(f.ctx,track,(pcm,ms)=>void enqueue(f,pcm,Math.min(startAt+ms,14400000),source,label),
      value=>{if(live(f)){input?.signal.observe(value);display(Math.min(1,value*14))}})
    f.taps.add(tap)
    setTracks(f.taps.size)
    if(extra)f.stopMic=()=>{
      if(!live(f)||f.stopping)return
      const flushed=tap.finish()
      input.stop()
      f.stopMic=undefined
      showChannels(c=>c&&{...c,items:c.items.filter(i=>i!==input)})
      includeMic(false);meterMic(0);note('麦克风已关闭。继续收录会议标签页声音。')
      // Keep this tap in the drain set until its tail has reached the queue.
      void flushed.then(()=>{if(live(f)){f.taps.delete(tap);setTracks(f.taps.size)}})
    }
    return ()=>{
      if(f.stopping)return
      if(live(f)){
        // A remote participant withdrew or disconnected. Do not upload the tail.
        tap.cancel();f.taps.delete(tap);setTracks(f.taps.size);meter(0)
      }
    }
  },[room.id,room.started,method,sessionRev])
  // The application owns the room lease. Prepare Web Audio on the click,
  // but request the device only after the native app confirms listening.
  const prepareMic:PrepareMic=(onLost,onCount)=>{
    if(flow.current)throw Error('已有音源正在采集，请先停止。')
    const f=newFlow()
    flow.current=f
    f.micLost=onLost;f.micCount=onCount
    setError('');note('')
    const context=audioContext().then(ctx=>{
      if(live(f)&&!f.stopping)f.ctx=ctx
      else void ctx.close().catch(()=>{})
    }).catch(e=>{f.failure=issue(e)})
    return {
      async start(){
        await context
        if(!live(f)||f.stopping)return
        if(!f.ctx)throw Error(f.failure||'音频处理器未就绪。')
        const inputs=await captureInputs('mic',false,f.devices.signal,()=>{
          if(live(f)&&!f.stopping)onLost('麦克风已断开。')
        })
        if(!live(f)||f.stopping){f.devices.abort();return}
        attach(inputs[0].track,undefined,inputs[0])
        showChannels({items:inputs,ctx:f.ctx})
      },
      finish:()=>live(f)?drain():Promise.resolve(!f.failure),
      cancel:()=>reset(f)
    }
  }
  async function begin(file?:File){
    if(method==='mac'||!consent||!enabled||flow.current||method==='file'&&!file)return
    setProgress(undefined);note('');setError('');start(true)
    const f=newFlow()
    flow.current=f
    try{
      if(method!=='room')await acquireCapture(room.id,f.abort.signal)
      if(!live(f))return
      if(method==='file'&&file){
        run(method);start(false)
        f.file=readRecording(file,new OfflineAudioContext(1,1,16000),f.abort.signal,(pcm,at)=>enqueue(f,pcm,at,'file'),setProgress)
        const sound=await f.file
        if(live(f)&&!f.stopping){
          reset(f);refreshFn.current()
          note(f.count?'录音已转写为 '+f.count+' 段。'+(room.minutes?'请结束本场并核对纪要。':'请在结束前核对，结束后清空转写。'):
            sound==='silent'?'录音解码后没有声音。请先检查原文件和录制时的音源，再选择有声音的录音。':
            sound==='weak'?'录音音量偏低，未能转写。请提高录音音量后再试，或补充定稿字幕。':
            '录音中有声音，但没有识别到清晰发言。可换用更清晰的普通话录音或补充定稿字幕。')
        }
        return
      }
      // Request capture during the initiating click's transient activation.
      // No other page may hold a capture lease, even while the chooser is up.
      const media=method==='tab'||method==='mic'?captureInputs(method,withMic,f.devices.signal,source=>{
        if(!live(f)||f.stopping)return
        if(f.taps.size)void drain(sourceLabel[source]+'已断开。如需继续，请重新选择音源并确认授权。')
        else{reset(f);setError(sourceLabel[source]+'已断开，未启动采集。请重新选择。')}
      }):Promise.resolve([])
      const context=audioContext().then(ctx=>{if(live(f)&&!f.stopping)f.ctx=ctx;else void ctx.close()})
      const [inputs]=await Promise.all([media,context])
      if(!live(f)||f.stopping||!f.ctx){f.devices.abort();return}
      for(const input of inputs)attach(input.track,undefined,input)
      if(inputs.length)showChannels({items:inputs,ctx:f.ctx})
      run(method);start(false)
    }catch(e){
      if(live(f)){reset(f);setError(issue(e))}
    }
  }
  const capturing=!!running||starting
  const headline=stopping?'收尾中':starting?method==='file'?'正在读取录音':'等待授权':
    running==='file'?progress?'录音转写 '+progress.percent+'%':'正在本机解码录音':
    running==='room'?tracks?'正在听会 · 参会者':'本机会议室':'已接入 · '+(withMic?'会议标签页和麦克风':sourceLabel[method])
  return <div className="mc-capture">
    <div className="meet-line">
      <h2><AudioLines size={18}/>让管家听会</h2>
      <span role="status" className={'mc-badge'+(status?.ready?' mc-ready':'')+(!capturing&&!macActive?' mc-idle':'')}>
        {!capturing&&!macActive&&'本页未接入声音 · '}{status?.ready?'本机中文识别可用':status?'语音未连接':'检查语音组件…'}</span>
    </div>
    {!capturing&&<MeetingMethods value={method} disabled={macActive||busy} captions={captions} pick={id=>{
      if(id!==method){select(id);pick(id);confirm(false);includeMic(false);setError('');note('')}
    }}/>}
    {status&&!status.ready&&!capturing&&!macActive?<MissingSpeech status={status} check={check} captions={captions}/>:<>
      {method==='mac'?<Suspense fallback={<small>正在载入应用听会…</small>}>
        <MacMeetingAudio ref={mac} roomId={room.id} sessionRev={sessionRev} refresh={refresh} onActive={setMacActive}
          preferTencent={!!tencent} preferMic={tencent==='dual'} prepareMic={prepareMic} disabled={busy||!status?.ready}>
          {channels&&!stopping&&<InputMonitor channels={channels} level={level} micLevel={micLevel}/>}
        </MacMeetingAudio>
      </Suspense>:!capturing&&<><p>{method==='tab'&&withMic?'共享会议标签页时请勾选「共享标签页音频」。确认后会同时收录麦克风。':help[method]}</p>
        {method==='tab'&&<label className="mr-check">
          <input type="checkbox" disabled={!enabled} checked={withMic} onChange={e=>{includeMic(e.target.checked);confirm(false)}}/>
          <span>同时收录我的麦克风（可选）
            <small>会议网页静音后，这里的麦克风仍会收音。两路分开转写，建议戴耳机，避免回声和重复记录。</small>
          </span>
        </label>}
        <div className="meet-line mc-cta">
          <label className="mr-check"><input type="checkbox" checked={consent} disabled={!enabled} onChange={e=>confirm(e.target.checked)}/>
            <span>已取得参会人同意，本次可以处理声音
              <small>仅本机转写，不保存录音。{!room.auto?'本场不自动创建提醒。':method==='room'?'具名音轨中明确的核查承诺可自动建立本机提醒。':'会中发现的事项可稍后核对。'}</small>
            </span>
          </label>
          <input ref={fileInput} hidden type="file" aria-label="选择会议录音" accept="audio/*,.wav,.mp3,.m4a,.aac,.webm,.ogg" onChange={e=>{
            const file=e.target.files?.[0];e.target.value=''
            if(file)void begin(file)
          }}/>
          <button className="btn primary" disabled={!consent||!enabled} onClick={()=>method==='file'?fileInput.current?.click():void begin()}>{startLabel[method]}</button>
        </div>
      </>}
      {capturing&&<div className="meet-line mc-running">
        <div className="mc-running-detail">
          <strong><AudioWaveform size={17}/> {headline}</strong>
          {running==='file'&&<div className="mc-file-progress">
            <progress aria-label="录音处理进度" max={100} value={progress?.percent}/>
            <small>{progress?offsetLabel(progress.seconds*1000)+' / '+offsetLabel(progress.duration*1000):'正在检查格式和时长，大文件可能需要稍等。'}</small>
          </div>}
          {channels&&!stopping&&<InputMonitor channels={channels} level={level} micLevel={micLevel}/>}
          {running==='room'&&tracks>0&&!stopping&&<meter min={0} max={1} value={level} aria-label="音频电平"/>}
          {running==='tab'&&withMic&&!stopping&&<button type="button" className="text-button" onClick={()=>flow.current?.stopMic?.()}>停止收录麦克风</button>}
          <small>{queued?queued+' 段等待识别 · ':''}保留本页打开，离开本页即停止。</small>
          {running==='tab'&&!stopping&&<small>退出外部会议后，请在这里停止采集。</small>}
        </div>
        <div className="actions-row">
          <button className="btn" disabled={stopping} onClick={()=>{
            if(method==='file'||starting){cancel();note('已取消。已完成的转写保留在本场。')}
            else void drain()
          }}><Square size={14}/>{method==='file'||starting?'取消采集':'停止采集'}</button>
          {running&&running!=='file'&&<button className="btn primary" disabled={busy||stopping} onClick={finish}>{room.minutes?'结束并整理纪要':'结束听会并清空转写'}</button>}
        </div>
        {running==='tab'&&!stopping&&<div className="mc-wrong-tab">
          <button type="button" className="text-button" onClick={()=>{
            cancel()
            note('已停止共享并丢弃未提交的声音。请核对已有转写。若误收了其他内容，请撤销本场授权后重新邀请。')
          }}>选错标签页，立即停止</button>
          <small>丢弃未提交的声音，已有转写需核对。</small>
        </div>}
      </div>}
      {running==='room'&&!stopping&&<Suspense fallback={<small>正在载入本机会议室…</small>}>
        <LiveKitMeeting ref={voice} roomId={room.id} sessionRev={sessionRev} name={name} onTrack={attach}/>
      </Suspense>}
    </>}
    {error&&<p role="alert" className="meet-warning">{error}</p>}
    {notice&&<small role="status">{notice}</small>}
  </div>
}
