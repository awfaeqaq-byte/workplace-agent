import {editorMemory,workspaceFetch,workspaceOwner} from './workspace-intent.ts'
import {containsPrivateGoal} from './workbench-intent.ts'
import {useMeetingActivity,useMeetingControl} from './meeting-leave.tsx'
import {Confirm} from './ui.tsx'
import {useCallback,useEffect,useEffectEvent,useLayoutEffect,useRef,useState} from 'react'
import {FeishuForm,FeishuProgress} from './FeishuMeeting.tsx'
import type {FeishuJoin} from '../shared/feishu-meeting.ts'
import {ArrowUpRight,Check,ChevronDown,FileText,Radio,ShieldCheck,ExternalLink} from 'lucide-react'
import type {LiveState,LiveJob} from '../shared/live.ts'
import {dayAt,hasTranscript,roomLimits,wall,type RoomCommand,type RoomInvite,type RoomNote,type RoomResponse,type RoomView} from '../shared/meeting-room.ts'
import {formatTranscript,meetingLink,type MeetingIntent,type MinuteRecord,type TranscriptLine} from '../shared/meeting-minutes.ts'
import {acquireCapture} from './meeting-audio.ts'
import {macDesktop,MeetingCapture,MeetingMethods,MeetingPreparation,TranscriptFeed,type CaptureControl} from './MeetingCapture.tsx'
import type {MeetingMethod} from '../shared/meeting-links.ts'
import {meetingSource} from './meeting-intent.ts'
import {MeetingGuests,useMeetingGuests} from './MeetingGuests.tsx'
import {ownLocalJob} from '../shared/meeting-guests.ts'

type Props={sessionRev:number;name:string;review:(note:RoomNote)=>void;focusSource:()=>void;importing:boolean;onDraft:(goal:string,notes:string,reviewAt?:string)=>void
  entry?:MeetingIntent;onMinutes:(record:MinuteRecord)=>void;stopDictation?:()=>void;inline?:{onUpdate:()=>void}}
type CaptionDraft={roomId:string;text:string;eventId:string}
type RoomStatus=RoomResponse&{serverTime?:number}
const warningMs=5*60_000
const closingMs=60_000
const captions=editorMemory<CaptionDraft>()
// A display preference only. Never remember a microphone or screen grant,
// a selected device or an invitation link when leaving this page.
const sourceView=editorMemory<{id:string;mode:MeetingMethod|'caption'}>()
// A scratch caption is scoped to this authenticated tab and room. Do not
// carry invitations, tickets, file references or access codes across pages.
function canRemember(text:string){
  return !containsPrivateGoal(text)&&!/(?:\w+:\/\/|www\.|口令|密码|令牌|密钥|验证码|入会码|\b(?:ticket|lease|bearer|secret|token|api[_ -]?key|password|passcode)\b)/i.test(text.normalize('NFKC'))
}
const labels:Record<RoomNote['state'],string>={
  uncertain:'需要确认',created:'已安排',suggested:'可跟进',conflict:'安排冲突',changed:'已改期',paused:'已暂停',
  linked:'已关联',recheck:'已安排复查',blocked:'暂不执行'
}
class RequestRefused extends Error{}
async function request<T>(rev:number,path:string,body?:object):Promise<T>{
  const r=await workspaceFetch('/v1/'+path,{method:body?'POST':'GET',cache:'no-store',
    headers:{'x-session-revision':String(rev),...(body?{'content-type':'application/json'}:{})},
    body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(12_000)})
  const data=await r.json()
  if(!r.ok)throw new RequestRefused(data.message||'身份或会议状态已改变，请刷新。')
  return data
}
async function meetingState(rev:number,cmd?:RoomCommand):Promise<RoomStatus>{
  if(cmd?.op!=='end'||!cmd.deliveryId)return request(rev,'meetings',cmd)
  // Read the final snapshot before closing. The server only retains a random
  // receipt id after closing. An identical retry can thus never reinstate audio.
  const snapshot=await request<{rev:number;lines:TranscriptLine[]}>(rev,'meetings/transcript/'+cmd.id)
  const end={...cmd,rev:snapshot.rev}
  for(let attempt=0;;attempt++){
    try{
      const state=await request<RoomResponse>(rev,'meetings',end)
      if(state.room?.id!==end.id||state.room.state!=='ended'||state.room.rev!==snapshot.rev+1)
        throw new RequestRefused('本场状态已改变，无法确认最后一段原话。')
      return {...state,transcript:snapshot.lines}
    }catch(e){
      if(e instanceof RequestRefused)throw e
      if(attempt>=2)throw Error('未能确认收尾。请检查本机连接和本场进度，采集已停止。')
      await new Promise(resolve=>setTimeout(resolve,300*(attempt+1)))
    }
  }
}
function Event({note,review,disabled,remind}:{note:RoomNote;review:Props['review'];disabled:boolean;remind?:(owner:string)=>void}){
  const {owner,subject,quote,due,jobId,state}=note
  const [speaker,setSpeaker]=useState(owner)
  return <article className="mr-note" data-state={state}>
    <div className="meet-line">
      <strong>{owner||'未标注发言人'}{subject?' · '+subject:''}</strong><b>{labels[state]}</b>
    </div>
    {quote&&<p>“{quote}”</p>}
    <small>{note.detail}</small>
    {due&&<div>核查时间　{wall(due)}（北京时间）</div>}
    {remind&&state==='suggested'&&note.speechIndex!==undefined&&due&&<div className="meet-line">
      <label>发言人<input maxLength={20} value={speaker} placeholder="核实姓名" disabled={disabled}
        onChange={e=>setSpeaker(e.target.value)}/></label>
      <button className="btn primary" disabled={disabled||!speaker.trim()} onClick={()=>remind(speaker.trim())}>核对并提醒我</button>
    </div>}
    {jobId&&<a className="text-button" href={'#/live?job='+jobId}>核对职责进度 <ArrowUpRight size={14}/></a>}
    {!jobId&&quote&&<button className="text-button" disabled={disabled} onClick={()=>review(note)}>放到下方逐条核对</button>}
  </article>
}

export function MeetingRoom({name,sessionRev,review,onDraft,focusSource,importing,entry,onMinutes,stopDictation,inline}:Props){
  const owner=workspaceOwner()
  const [room,setRoom]=useState<RoomView>()
  const guests=useMeetingGuests(sessionRev,room)
  const [share,setShare]=useState(false)
  const [open,setOpen]=useState(entry?.mode==='listen')
  const [preferred,method]=useState(()=>meetingSource(entry,macDesktop))
  // A chat preference applies to this meeting only. Never persist it in sourceView.
  const [tencent,setTencent]=useState<'app'|'dual'|undefined>(
    entry?.platform==='腾讯会议'?entry.preferMic?'dual':'app':undefined)
  const [onlyText,showText]=useState(false)
  const [feishu,chooseFeishu]=useState(entry?.platform==='飞书')
  const [connection,configure]=useState<FeishuJoin>()
  const captionInput=useRef<HTMLTextAreaElement>(null)
  const soundControls=useRef<HTMLDivElement>(null)
  const preparation=useRef<HTMLDivElement>(null)
  const orient=useRef(false)
  const [url,setUrl]=useState(entry?.url??'')
  const direct=meetingLink(url.trim())
  const [minutes,setMinutes]=useState(true)
  const capture=useRef<CaptureControl>(null)
  const [finishing,setFinishing]=useState(false)
  useMeetingControl(capture)
  const ending=useRef(false)
  const [consent,setConsent]=useState(false)
  const changeFeishu=useCallback((value?:FeishuJoin)=>{configure(value);setConsent(false)},[])
  const [auto,setAuto]=useState(false)
  const [jobs,setJobs]=useState<LiveJob[]>([])
  const [choice,setChoice]=useState('')
  const [alias,setAlias]=useState('')
  const [read,setRead]=useState(false)
  const [sendingNow,setBusy]=useState(false)
  const busy=sendingNow||finishing
  const [draft,setDraft]=useState<CaptionDraft>()
  const [discard,setDiscard]=useState<string>()
  const [changeNotice,announce]=useState('')
  const [deadline,setDeadline]=useState<{id:string;at:number}>()
  const [warning,warnDeadline]=useState<string>()
  const [unsent,keepUnsent]=useState<string>()
  const invitedHere=useRef<string|undefined>(undefined)
  const checkTail=useRef<string|undefined>(undefined)
  const [ticket,setTicket]=useState('')
  const [message,setMessage]=useState('')
  const [error,setError]=useState('')
  useMeetingActivity(finishing?'closing':sendingNow?'sending':undefined,error)
  const [all,setAll]=useState(false)
  const [closing,setClosing]=useState(false)
  const latest=useRef<RoomView|undefined>(undefined)
  const sending=useRef(false)
  const seq=useRef(0)
  const active=room?.state==='listening'
  const textMode=active?!!room.feishu||!hasTranscript(room)||onlyText:feishu||onlyText
  useLayoutEffect(()=>{
    if(!orient.current||!active||busy)return
    orient.current=false
    const target=textMode?captionInput.current:soundControls.current
    target?.focus({preventScroll:true})
    target?.scrollIntoView({block:'nearest'})
  },[active,busy,textMode])
  function showPreparation(){
    if(matchMedia('(max-width:660px)').matches)
      requestAnimationFrame(()=>preparation.current?.scrollIntoView({block:'start'}))
  }
  function selectText(){
    if(busy)return
    setTencent(undefined)
    chooseFeishu(false);configure(undefined)
    showText(true);setConsent(false);setOpen(true)
    if(active){sourceView.save(owner,{id:room.id,mode:'caption'});orient.current=true}
    else showPreparation()
  }
  function selectSound(mode:MeetingMethod){
    if(busy)return
    if(mode!==preferred||feishu)setTencent(undefined)
    chooseFeishu(false);configure(undefined)
    method(mode);showText(false);setOpen(true);setConsent(false)
    if(!active)showPreparation()
    else{sourceView.save(owner,{id:room.id,mode});orient.current=onlyText}
  }
  const text=active&&draft?.roomId===room.id?draft.text:''
  const forReview=room?.notes.filter(n=>!n.jobId&&n.quote).length??0
  const selected=jobs.find(j=>j.id===choice)
  const ready=consent&&!busy&&(!feishu||!!connection)&&(!choice||!!selected&&alias.trim().length>=2)
  async function refresh(cmd?:RoomCommand,join?:FeishuJoin){
    if(sending.current)return
    if(cmd&&'id' in cmd&&cmd.id!==latest.current?.id)return
    const current=++seq.current
    if(cmd){sending.current=true;setBusy(true);setError('')}
    try{
      const state=join&&cmd?.op==='invite'?
        await request<RoomStatus>(sessionRev,'chat/meeting-feishu',{grant:cmd.grant,connection:join}):
        await meetingState(sessionRev,cmd)
      if(current!==seq.current)return
      const before=latest.current
      const changed=before?.id!==state.room?.id||before?.state!==state.room?.state
      if(changed&&before?.state==='listening')setTencent(undefined)
      latest.current=state.room
      setRoom(state.room)
      // Anchor the timer to server time even on a team device with a skewed clock.
      if(state.room?.state==='listening'&&state.serverTime!==undefined){
        const id=state.room.id,at=Date.now()+(Date.parse(state.room.expires)-state.serverTime)
        setDeadline(old=>old?.id===id&&Math.abs(old.at-at)<1000?old:{id,at})
      }
      if(cmd||before&&before.created!==state.room?.created)inline?.onUpdate()
      if(cmd?.op==='end'&&state.room?.id===cmd.id&&state.room.minutes&&state.transcript?.length){
        onMinutes({id:cmd.id,day:dayAt(state.room.started),raw:formatTranscript(state.transcript),
          audio:state.transcript.some(l=>l.source!=='caption'),autoCount:state.room.created})
      }
      if(before?.state==='listening'&&changed)setUrl('')
      if(inline&&cmd?.op==='end')setOpen(false)
      if(state.room?.state==='listening'&&changed){
        configure(undefined);chooseFeishu(false)
        setOpen(true)
        if(cmd?.op==='invite'){
          invitedHere.current=state.room.id
          sourceView.save(owner,{id:state.room.id,mode:textMode?'caption':preferred})
          orient.current=!state.room.feishu
        }else{
          const previous=!entry&&!before?sourceView.read(owner):undefined
          const mode=previous?.id===state.room.id?previous.mode:undefined
          showText(mode==='caption')
          if(mode&&mode!=='caption')method(mode)
        }
      }else if(changed&&before){
        sourceView.save(owner,undefined);orient.current=false
      }
      if(changed||state.room?.rev!==before?.rev)setTicket('')
      if(changed||cmd?.op==='invite'||cmd?.op==='end'||cmd?.op==='revoke'){
        if(state.room||before?.state!=='ended')keepUnsent(undefined)
        setClosing(false);setConsent(false);setAuto(false);setChoice('');setRead(false);setAlias('');setShare(false)
        const previous=!before&&!cmd&&state.room?.state==='listening'?captions.read(owner):undefined
        const restored=previous&&previous.roomId===state.room?.id?previous:undefined
        if(!restored)captions.save(owner,undefined)
        setDraft(restored);setDiscard(undefined);setTicket('');setMessage(restored?'已恢复本场未发送的字幕。核对后可送入本场。':'');setAll(false);setError('')
        if(!cmd&&before&&state.room?.state==='listening'){
          announce('已切换到另一场会议。上场未发送的字幕和许可已清空，请核对本场设置。')
        }else if(!cmd&&before?.state==='listening'){
          announce(state.room?.state!=='revoked'&&before.minutes&&before.batches?
            '上一场会议已停止接收。本页未收到纪要，请核对收尾的标签页。':
            '上一场会议已停止接收。已清空未发送的字幕和本场许可。')
        }else if(cmd||state.room)announce('')
      }else if(cmd?.op==='caption'&&cmd.id===state.room?.id&&state.room.state==='listening'){
        captions.save(owner,undefined)
        setDraft(undefined);announce('')
        setMessage('已处理这段字幕。只列出识别到的事项。')
      }else if(cmd?.op==='issue'&&cmd.id===state.room?.id&&state.ticket){
        setTicket(state.ticket)
      }
      return true
    }catch(e){
      if(current===seq.current)setError(e instanceof Error?e.message:'暂时无法读取会议状态。')
    }finally{if(cmd){sending.current=false;if(current===seq.current)setBusy(false)}}
  }
  useEffect(()=>{
    void refresh()
    return ()=>{seq.current++}
  },[])
  useEffect(()=>{
    if((!open&&!active)||busy)return
    const poll=()=>{if(active||!document.hidden)void refresh()}
    const timer=setInterval(poll,3500)
    document.addEventListener('visibilitychange',poll)
    return ()=>{clearInterval(timer);document.removeEventListener('visibilitychange',poll)}
  },[active,open,busy,room?.id,room?.rev])
  useEffect(()=>{
    if(!ticket)return
    const timer=setTimeout(()=>setTicket(''),120000)
    return ()=>clearTimeout(timer)
  },[ticket])
  useEffect(()=>{
    if(!open||active)return
    let valid=true
    request<LiveState>(sessionRev,'live').then(data=>{
      if(valid)setJobs(data.jobs.filter(ownLocalJob))
    }).catch(()=>{if(valid)setJobs([])})
    return ()=>{valid=false}
  },[open,active,sessionRev])
  function invite(){
    if(!ready)return
    const link=selected?{id:selected.id,rev:selected.rev,alias:alias.trim(),recheck:read}:undefined
    const grant:RoomInvite={consent:true,auto,link,share:share&&guests.view?.enabled?true:undefined}
    if(feishu||minutes)grant.minutes=true
    else if(!onlyText)grant.transcript=true
    void refresh({op:'invite',grant},feishu?connection:undefined)
  }
  const send=(op:'issue'|'disconnect')=>room&&void refresh({op,id:room.id,rev:room.rev})
  async function finish(revoke=false,confirmed?:string,timed=false){
    if(!room||busy||sending.current||ending.current)return
    if(!timed&&!revoke&&text.trim()&&draft&&confirmed!==draft.eventId){setDiscard(draft.eventId);return}
    ending.current=true;setFinishing(true);setError('')
    const lock=new AbortController()
    try{
      if(revoke){
        capture.current?.cancel()
        await refresh({op:'revoke',id:room.id,rev:room.rev})
        return
      }
      if(capture.current&&!await capture.current.finish()){
        if(timed)checkTail.current=room.id
        return
      }
      if(hasTranscript(room)&&navigator.locks)await acquireCapture(room.id,lock.signal)
      const next=await request<RoomResponse>(sessionRev,'meetings')
      if(!next.room||next.room.id!==room.id||next.room.state!==room.state){
        await refresh();setError('本场状态已变化，请核对最新进度。');return
      }
      const ended=await refresh({op:'end',id:room.id,rev:next.room.rev,deliveryId:room.minutes?crypto.randomUUID():undefined})
      if(ended&&timed){
        if(text.trim())keepUnsent(text)
        const tail=checkTail.current===room.id?'收尾时仍有转写未确认，请核对最后一段。':''
        announce('授权即将到期，已自动结束听会。'+(next.room.batches?'请在本页核对纪要。':'本场没有收到发言。')+tail)
      }
    }catch(e){setError(e instanceof Error&&e.message.includes('另一标签页')?'另一标签页正在采集本场声音。请在原标签页结束，以免漏掉最后一句。':'未能确认会议状态，采集已停止。请检查本机服务并刷新。')}
    finally{lock.abort();ending.current=false;setFinishing(false)}
  }
  const closeOnDeadline=useEffectEvent((id:string,remaining:number)=>{
    if(workspaceOwner()!==owner||!active||latest.current?.id!==id||latest.current.state!=='listening'||room.id!==id)return
    if(remaining<=0){
      capture.current?.cancel()
      if(!busy)void refresh()
      return
    }
    // Give the inviting tab first chance. Another tab can take over if it
    // has gone away, subject to the capture lock and exact snapshot revision.
    if(!room.minutes||busy||closing||remaining>(invitedHere.current===id?closingMs:40_000))return
    void finish(false,undefined,true)
  })
  useEffect(()=>{
    if(!active||!deadline||deadline.id!==room?.id)return
    let timer:number
    const tick=()=>{
      clearTimeout(timer)
      const left=deadline.at-Date.now()
      warnDeadline(left<=warningMs?deadline.id:undefined)
      if(left<=closingMs)closeOnDeadline(deadline.id,left)
      if(left>0)timer=window.setTimeout(tick,left>warningMs?left-warningMs:
        left>closingMs?left-closingMs:Math.min(5_000,left))
    }
    tick()
    document.addEventListener('visibilitychange',tick)
    window.addEventListener('online',tick)
    return ()=>{
      clearTimeout(timer)
      document.removeEventListener('visibilitychange',tick)
      window.removeEventListener('online',tick)
    }
  },[active,deadline,room?.id])
  function append(){
    if(!active||busy||!text.trim()||draft?.roomId!==room.id||latest.current?.state!=='listening')return
    void refresh({op:'caption',id:draft.roomId,rev:room.rev,eventId:draft.eventId,text})
  }
  function writeCaption(roomId:string,value:string){
    const change={roomId,eventId:crypto.randomUUID(),text:value}
    setDraft(change);setMessage('')
    captions.save(owner,value.trim()&&canRemember(value)?change:undefined)
  }
  return <><section className="panel mr" aria-label="进行中的会议">
    <div className="mr-heading">
      <span className="mr-radio"><Radio size={21}/></span>
      <div>
        <h2>{active?'本场管家 · '+name:'邀请管家参加会议'}</h2>
        <small>{active&&room.feishu?'飞书实时转写 · 不采集本机声音':!active&&feishu?'用飞书应用接收本场字幕，无需麦克风。':active?open?textMode?'本页只接收定稿字幕，未接入本场声音。':room.transcript?'仅实时转写，结束后清空暂存，不生成纪要。':'接入声音或追加定稿字幕，结束时整理决议、待办和分歧。':'已收到 '+room.batches+' 段，建立 '+room.created+' 项核查提醒。':
          '先选参会方式，再确认本场权限。邀请后需另行开启收音。'}</small>
      </div>
      <div className="actions-row">
        {!open&&<button className="btn" disabled={importing} onClick={focusSource}><FileText size={15}/>直接核对原文</button>}
        {active&&hasTranscript(room)&&!room.feishu&&onlyText&&<button className="btn" disabled={busy} onClick={()=>selectSound(preferred)}>接入声音</button>}
        {active&&hasTranscript(room)&&<button className="btn primary" disabled={busy} onClick={()=>void finish()}>{finishing?'正在收尾…':room.minutes?'结束并生成纪要':'结束并清空转写'}</button>}
        {active&&<button className="text-button mr-revoke" disabled={busy} onClick={()=>setClosing(true)}>撤销会议授权</button>}
        {(!active||!hasTranscript(room))&&<button className={open?'btn':'btn primary'} aria-expanded={open} onClick={()=>{if(feishu)changeFeishu();setOpen(!open)}}>
          {open?'收起':active?'查看进展':'设置邀请'} <ChevronDown size={15}/>
        </button>}
      </div>
    </div>
    {closing&&<div className="meet-warning" role="group" aria-label="撤销确认">
      {active&&<strong>确认后才停止本场听会和字幕接收，并丢弃本场暂存。{stopDictation?'浏览器听写需另行关闭。':''}</strong>}
      <p>尝试暂停本场建立的提醒。手工更改及之前关联的职责保持原状。</p>
      <div className="actions-row">
        <button className="btn" onClick={()=>setClosing(false)}>返回本场</button>
        <button className="btn" disabled={busy} onClick={()=>void finish(true)}>确认撤销并暂停提醒</button>
      </div>
    </div>}
    {changeNotice&&<p role="status" className="meet-warning">{changeNotice}</p>}
    {active&&warning===room.id&&<p role="alert" className="meet-warning">
      本场授权将于北京时间 {wall(room.expires)} 到期。{!room.minutes?'到期后清空本场暂存，请先核对需要保留的内容。':
        closing?'撤销确认期间暂停自动收尾。需要纪要请先返回本场。':'到期前 1 分钟自动收尾，请保持本页打开。'}
    </p>}
    {unsent&&(!room||room.state==='ended')&&<details><summary>有一段未发送的字幕，未计入纪要。请在离开或新开会议前复制。</summary>
      <textarea aria-label="未发送的字幕" readOnly value={unsent}/>
      <button type="button" className="text-button" onClick={()=>keepUnsent(undefined)}>清除这段草稿</button>
    </details>}
    {room?.checkFeishuRoster&&<p role="alert" className="meet-warning">本机已停止接收，尚未确认管家离会。请在飞书检查参会名单，必要时请主持人移出管家。</p>}
    {stopDictation&&<div className="meet-line meet-warning">
      <span role="status">下方浏览器听写正单独使用麦克风，可能联网。</span>
      <button className="btn" onClick={stopDictation}>关闭浏览器听写</button>
    </div>}
    {!active&&(!inline||open)&&<MeetingMethods disabled={busy} value={open?feishu?'feishu':textMode?'caption':preferred:undefined}
      feishu={()=>{setTencent(undefined);chooseFeishu(true);showText(false);setOpen(true);setConsent(false);showPreparation()}}
      captions={selectText} pick={selectSound}/>}
    {open&&!active&&<div ref={preparation} className="mr-preparation">
      {feishu?<FeishuForm sessionRev={sessionRev} url={url} disabled={busy} change={changeFeishu}/>:
        textMode?<div className="meet-line"><small>逐段输入定稿字幕，无需语音组件或麦克风。</small>
        <button className="text-button" onClick={focusSource} disabled={importing}>直接核对原文</button>
      </div>:<MeetingPreparation sessionRev={sessionRev} method={preferred} captions={selectText} tencent={tencent}/>}
    </div>}
    {open&&!textMode&&(preferred==='tab'||preferred==='mac'&&(!active||url)||active&&preferred==='room')&&<div className="mc-link">
      <label>线上会议链接（可选）
        <input type="url" aria-label="会议链接" placeholder="粘贴腾讯会议、飞书、Meet、Teams、Zoom 等入会链接" value={url} autoComplete="off" maxLength={2048} onChange={e=>{
          setUrl(e.target.value)
          if(meetingLink(e.target.value.trim())?.platform!=='腾讯会议')setTencent(undefined)
        }}/>
      </label>
      {direct&&<a href={direct.url} className="btn" target="_blank" referrerPolicy="no-referrer" rel="noopener noreferrer">打开{direct.platform}<ExternalLink size={14}/></a>}
      {url&&!direct?<small>未识别受支持的 HTTPS 会议链接。也可以直接在会议应用或网页入会。</small>:
        <small>{preferred==='mac'?'已在客户端入会可留空。链接只用于打开邀请，不会自动入会。':'在新标签页自行入会，再选「共享会议声音」。'}链接不会写入聊天或纪要。</small>}
    </div>}
    {open&&!active&&<>
      {room&&<div className="meet-insight">
        {room.state==='ended'?room.transcript?'已结束听会并清空临时转写，未生成纪要。':room.minutes&&!room.batches?'已结束字幕接收。本场未收到有效发言，未生成纪要。':'已结束字幕接收，已建立的职责继续运行。':'会议授权已撤回。请核对是否有被手工修改、需要单独处理的职责。'}
        {room.state==='ended'&&room.created>0&&<button className="text-button" onClick={()=>setClosing(true)}>暂停本场提醒</button>}
      </div>}
      {!!room?.notes.length&&room.notes.map(n=><Event key={n.id} note={n} review={review} disabled={importing}/>)}
      <div className="mr-grid mr-setup" onChange={()=>setConsent(false)}>
        <div className="mr-options">
          <div className="meet-line"><strong>本场权限 · {name}</strong>
            <small>最多 {roomLimits.hours} 小时 · 暂存最近 {roomLimits.items} 条候选</small></div>
          <label className="mr-check"><input type="checkbox" disabled={feishu} checked={feishu||minutes} onChange={e=>setMinutes(e.target.checked)}/>
            <span>结束时生成本机纪要
              <small>{feishu||minutes?'文字暂存于内存，结束交给本页，撤销清空暂存。':onlyText?'仅处理送入的定稿字幕，结束清空暂存。':'仍可实时收音和转写，结束清空暂存。'}已转出的原话单独保留。</small>
            </span></label>
          <label className="mr-check"><input type="checkbox" checked={auto} onChange={e=>setAuto(e.target.checked)}/>
            <span>允许为明确承诺自动建立本机核查提醒
              <small>默认列出待办，核对后可单独设提醒。勾选后，定稿字幕和具名独立音轨可自动设提醒，本场最多 {roomLimits.jobs} 项。</small>
              <small>腾讯会议、麦克风、网页和飞书转写仍需核对发言人。提醒仅本人可见。</small>
            </span></label>
          {guests.view?.enabled&&<label className="mr-check"><input type="checkbox" checked={share} onChange={e=>setShare(e.target.checked)}/>
            <span>允许本场按选段邀请其他岗位管家
              <small>仅在内存保留最近 24 句可选原话。选定岗位、核对原话并确认后才能发出邀请，对方同意后才能阅读。</small>
            </span></label>}
        </div>
        {(!!jobs.length||!!choice)&&<div className="mr-options mr-source">
          <label>关联本机职责（可选）
            <select value={choice} onChange={e=>{setChoice(e.target.value);setAlias('');setRead(false)}}>
              <option value="">不关联已有职责</option>
              {jobs.map(j=><option key={j.id} value={j.id}>{j.goal.slice(0,65)}</option>)}
            </select>
          </label>
          {selected?<><label>会议中的资料名
            <input value={alias} type="text" maxLength={32} onChange={e=>{setAlias(e.target.value);setRead(false)}} placeholder="填写原话里会出现的完整名称"/>
          </label>
          <label className="mr-check"><input type="checkbox" checked={read} onChange={e=>setRead(e.target.checked)}/>
            <span>明确说资料已更新时，允许本场自动复查一次</span></label></>:<small>仅限已启用的离线职责，不发邮件、不提交、不改写源文件。</small>}
        </div>}
      </div>
      <div className="meet-line mr-consent">
        <label className="mr-check"><input type="checkbox" checked={consent} onChange={e=>setConsent(e.target.checked)}/>
          我已获准将本场{feishu?'飞书转写和发言人信息':textMode?'定稿字幕':'转写和定稿字幕'}交给当前岗位管家临时处理</label>
        <button className="btn primary" disabled={!ready} onClick={invite}><ShieldCheck size={16}/>{feishu?connection?.mode==='follow'?'开始跟随':'加入飞书会议':'邀请入会'}</button>
      </div>
    </>}
    {active&&open&&<>
      {room.feishu&&<FeishuProgress connection={room.feishu} received={room.batches>0}/>}
      <div className="mr-progress">
        <span>已收 {room.batches} 段 · {room.characters.toLocaleString()} 字</span>
        <span>{room.auto||room.created>0?'已建 '+room.created+' 项提醒':'仅建议'}</span>
        <span>可转入核对 {forReview} 条</span>
        <span>北京时间 {wall(room.expires)} 到期</span>
      </div>
      {room.share&&<small>结束或撤销本场会立即停止其他岗位对选段的后续读取，不影响对方已独立确认的跟进。</small>}
      {hasTranscript(room)&&<>
        {!textMode&&<div className="mr-sound" ref={soundControls} tabIndex={-1} aria-label="本场收音设置" role="group">
          <MeetingCapture key={room.id} ref={capture} room={room} sessionRev={sessionRev} name={name} preferred={preferred} tencent={tencent}
            busy={busy} finish={()=>void finish()} refresh={()=>void refresh()} captions={selectText} select={selectSound}/>
        </div>}
        <TranscriptFeed key={'lines-'+room.id} room={room} sessionRev={sessionRev} busy={busy}
          verify={async cmd=>!!await refresh(cmd)}/>
      </>}
      <div className="mr-grid">
        <div className="mr-options">
          <label>追加定稿字幕
            <textarea ref={captionInput} aria-label="追加定稿字幕" autoComplete="off" rows={5} maxLength={roomLimits.batch} value={text} disabled={busy}
              placeholder="按「发言人：原话」分行，日期和时间按北京时间识别。"
              onChange={e=>writeCaption(room.id,e.target.value)}/>
          </label>
          <div className="meet-line">
            <small>{text.length.toLocaleString()} / {roomLimits.batch.toLocaleString()} 字，本场上限 50 万字。</small>
            <button className="btn primary" disabled={busy||!text.trim()} onClick={append}>送入本场</button>
          </div>
          {!!message&&<small role="status"><Check size={13}/> {message}</small>}
          {!!text.trim()&&!message&&<small>{canRemember(text)?'尚未发送。同一标签页返回本场时，可恢复最近 15 分钟编辑的字幕。':'包含链接或访问资料，离开本页后不会保留此段。'}</small>}
          {room.link&&<p>已关联「{room.link.alias}」 · {room.checked?'复查已使用':room.link.recheck?'可自动复查一次':'仅关联'}</p>}
          {!room.feishu&&<details>
            <summary>接入本机字幕流</summary>
            <p>限当前登录会话通过同源接口推送定稿字幕。每次许可只能使用一次，2 分钟后失效。未连接第三方会议服务。</p>
            <button className="text-button" disabled={busy} onClick={()=>send('issue')}>生成一次性字幕许可</button>
            <button className="text-button" disabled={busy} onClick={()=>send('disconnect')}>断开字幕流</button>
            {ticket&&<><small>仅交给本机可信接入程序，调用约定见 docs/meeting-room.md。</small>
              <textarea readOnly aria-label="本机字幕接入参数" rows={4} value={JSON.stringify({id:room.id,rev:room.rev,sessionRev,ticket})}/></>}
          </details>}
          {!!forReview&&!room.minutes&&<small className="mr-before-close">结束后清除未转入核对区的原话。需跟进时，请先选择「放到下方逐条核对」。</small>}
          <div className="actions-row">
            <button className="btn" disabled={busy} onClick={()=>void finish()}>{room.transcript?'结束接收并清空转写':'结束接收，保留提醒'}</button>
          </div>
        </div>
        <div className="mr-notes">
          <div className="meet-line"><strong>会议中发现的事项</strong>
            <button className="text-button" disabled={busy} onClick={()=>void refresh()}>刷新进度</button></div>
          {!room.notes.length&&<small>原话里的明确核查、改期、取消与冲突会依次出现在这里。不会将会议发言视为完成凭证。</small>}
          {room.notes.slice(0,all?undefined:4).map(n=><Event key={n.id} note={n} review={review} disabled={busy||importing}
            remind={speaker=>void refresh({op:'remind',id:room.id,rev:room.rev,note:n.id,owner:speaker})}/>)}
          {room.notes.length>4&&<button className="text-button" onClick={()=>setAll(!all)}>{all?'收起早前记录':'查看更早记录'}</button>}
        </div>
      </div>
    </>}
    {error&&<p role="alert" className="meet-warning">{error}</p>}
    {discard&&active&&draft?.eventId===discard&&<Confirm title="还有字幕未送入本场" copy="返回后可先送入这段字幕，再结束会议。直接结束会舍弃这段文字。"
      close={()=>setDiscard(undefined)} ok="舍弃这段并结束" onConfirm={()=>{setDiscard(undefined);void finish(false,discard)}}/>}
  </section>
    <MeetingGuests key={room?.id+'-'+room?.state} state={guests} sessionRev={sessionRev} onDraft={onDraft}/>
  </>
}
