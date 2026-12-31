import {editorMemory,workspaceFetch,workspaceOwner} from './workspace-intent.ts'
import {containsPrivateGoal} from './workbench-intent.ts'
import {useMeetingActivity,useMeetingControl} from './meeting-leave.tsx'
import {Confirm} from './ui.tsx'
import {useCallback,useEffect,useLayoutEffect,useRef,useState} from 'react'
import {FeishuForm,FeishuProgress} from './FeishuMeeting.tsx'
import type {FeishuJoin} from '../shared/feishu-meeting.ts'
import {ArrowUpRight,Check,ChevronDown,FileText,Radio,ShieldCheck,ExternalLink} from 'lucide-react'
import type {LiveState,LiveJob} from '../shared/live.ts'
import {dayAt,roomLimits,wall,type RoomCommand,type RoomNote,type RoomResponse,type RoomView} from '../shared/meeting-room.ts'
import {formatTranscript,meetingLink,type MeetingIntent,type MinuteRecord,type TranscriptLine} from '../shared/meeting-minutes.ts'
import {acquireCapture} from './meeting-audio.ts'
import {macDesktop,MeetingCapture,MeetingMethods,MeetingPreparation,TranscriptFeed,type CaptureControl} from './MeetingCapture.tsx'
import type {MeetingMethod} from '../shared/meeting-links.ts'
import {MeetingGuests,useMeetingGuests} from './MeetingGuests.tsx'
import {ownLocalJob} from '../shared/meeting-guests.ts'
import {NexusSelect,NexusOption} from './NexusSelect.tsx'


type Props={sessionRev:number;name:string;review:(note:RoomNote)=>void;focusSource:()=>void;importing:boolean;onDraft:(goal:string,notes:string,reviewAt?:string)=>void
  entry?:MeetingIntent;onMinutes:(record:MinuteRecord)=>void;stopDictation?:()=>void;inline?:{onUpdate:()=>void}}
type CaptionDraft={roomId:string;text:string;eventId:string}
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
async function meetingState(rev:number,cmd?:RoomCommand):Promise<RoomResponse>{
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
function Event({note,review,disabled}:{note:RoomNote;review:Props['review'];disabled:boolean}){
  const {owner,subject,quote,due,jobId,state}=note
  return <article className="mr-note" data-state={state}>
    <div className="meet-line">
      <strong>{owner||'未标注发言人'}{subject?' · '+subject:''}</strong><b>{labels[state]}</b>
    </div>
    {quote&&<p>“{quote}”</p>}
    <small>{note.detail}</small>
    {due&&<div>核查时间　{wall(due)}（北京时间）</div>}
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
  const [otherOpen,setOtherOpen]=useState(false)
  const [advanced,setAdvanced]=useState(false)
  const [preferred,method]=useState<MeetingMethod>(()=>{
    if(entry?.platform==='腾讯会议')return macDesktop?'mac':'tab'
    if(entry?.url||entry?.preferred==='mac'&&!macDesktop)return 'tab'
    return entry?.preferred??'tab'
  })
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
  const autoStart=useRef(false)
  const [finishing,setFinishing]=useState(false)
  useMeetingControl(capture)
  const ending=useRef(false)
  const changeFeishu=useCallback((value?:FeishuJoin)=>{configure(value)},[])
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
  const textMode=active?!!room.feishu||!room.minutes||onlyText:feishu||!minutes||onlyText
  useEffect(()=>{
    if(active&&autoStart.current){
      autoStart.current=false
      capture.current?.start()
    }
  },[active,room?.id])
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
  function selectText(automatic=false){
    if(busy)return
    chooseFeishu(false);configure(undefined)
    showText(true);setOpen(true)
    if(automatic)setMessage('已切换字幕模式')
    if(active){sourceView.save(owner,{id:room.id,mode:'caption'});orient.current=true}
    else showPreparation()
  }
  function selectSound(mode:MeetingMethod){
    if(busy)return
    chooseFeishu(false);configure(undefined)
    method(mode);showText(false);setOpen(true)
    setOtherOpen(false);setMessage('')
    if(!active){setMinutes(true);showPreparation()}
    else{sourceView.save(owner,{id:room.id,mode});orient.current=onlyText}
  }
  const text=active&&draft?.roomId===room.id?draft.text:''
  const forReview=room?.notes.filter(n=>!n.jobId&&n.quote).length??0
  const selected=jobs.find(j=>j.id===choice)
  const ready=!busy&&(!feishu||!!connection&&minutes)&&(!choice||!!selected&&alias.trim().length>=2)
  async function refresh(cmd?:RoomCommand,join?:FeishuJoin){
    if(sending.current)return
    if(cmd&&'id' in cmd&&cmd.id!==latest.current?.id)return
    const current=++seq.current
    if(cmd){sending.current=true;setBusy(true);setError('')}
    try{
      const state=join&&cmd?.op==='invite'?
        await request<RoomResponse>(sessionRev,'chat/meeting-feishu',{grant:cmd.grant,connection:join}):
        await meetingState(sessionRev,cmd)
      if(current!==seq.current)return
      const before=latest.current
      const changed=before?.id!==state.room?.id||before?.state!==state.room?.state
      latest.current=state.room
      setRoom(state.room)
      if(cmd||before&&before.created!==state.room?.created)inline?.onUpdate()
      if(cmd?.op==='end'&&state.room?.id===cmd.id&&state.transcript?.length){
        onMinutes({id:cmd.id,day:dayAt(state.room.started),raw:formatTranscript(state.transcript),
          audio:state.transcript.some(l=>l.source!=='caption'),autoCount:state.room.created})
      }
      if(before?.state==='listening'&&changed)setUrl('')
      if(inline&&cmd?.op==='end')setOpen(false)
      if(state.room?.state==='listening'&&changed){
        configure(undefined);chooseFeishu(false)
        setOpen(true)
        if(cmd?.op==='invite'){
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
        setClosing(false);setAuto(false);setChoice('');setRead(false);setAlias('');setShare(false)
        const previous=!before&&!cmd&&state.room?.state==='listening'?captions.read(owner):undefined
        const restored=previous&&previous.roomId===state.room?.id?previous:undefined
        if(!restored)captions.save(owner,undefined)
        setDraft(restored);setDiscard(undefined);setTicket('');setMessage(restored?'已恢复本场未发送的字幕。核对后可送入本场。':'');setAll(false);setError('')
        announce(!cmd&&before?state.room?.state==='listening'?'已切换到另一场会议。上场未发送的字幕和许可已清空，请核对本场设置。':
          '上一场会议已停止接收。已清空未发送的字幕和本场许可。':'')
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
  async function invite(){
    if(!ready)return
    const link=selected?{id:selected.id,rev:selected.rev,alias:alias.trim(),recheck:read}:undefined
    autoStart.current=!feishu&&!textMode
    const ok=await refresh({op:'invite',grant:{consent:true,auto,link,minutes:minutes?true:undefined,share:share&&guests.view?.enabled?true:undefined}},feishu?connection:undefined)
    if(!ok)autoStart.current=false
  }
  const send=(op:'issue'|'disconnect')=>room&&void refresh({op,id:room.id,rev:room.rev})
  async function finish(revoke=false,confirmed?:string){
    if(!room||busy||sending.current||ending.current)return
    if(!revoke&&text.trim()&&draft&&confirmed!==draft.eventId){setDiscard(draft.eventId);return}
    ending.current=true;setFinishing(true);setError('')
    const lock=new AbortController()
    try{
      if(revoke){
        capture.current?.cancel()
        await refresh({op:'revoke',id:room.id,rev:room.rev})
        return
      }
      else if(capture.current&&!await capture.current.finish())return
      if(room.minutes&&navigator.locks)await acquireCapture(room.id,lock.signal)
      const next=await request<RoomResponse>(sessionRev,'meetings')
      if(!next.room||next.room.id!==room.id||next.room.state!==room.state){
        await refresh();setError('本场状态已变化，请核对最新进度。');return
      }
      await refresh({op:'end',id:room.id,rev:next.room.rev,deliveryId:room.minutes?crypto.randomUUID():undefined})
    }catch(e){setError(e instanceof Error&&e.message.includes('另一标签页')?'另一标签页正在采集本场声音。请在原标签页结束，以免漏掉最后一句。':'未能确认会议状态，采集已停止。请检查本机服务并刷新。')}
    finally{lock.abort();ending.current=false;setFinishing(false)}
  }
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
    {active&&<div className="mr-heading">
      <span className="mr-radio"><Radio size={21}/></span>
      <div>
        <h2>本场管家 · {name}</h2>
        <small>{room.feishu?'飞书实时字幕':open?textMode?'本页只接收字幕。':'接入声音或追加字幕，结束时整理决议、待办和分歧。':'已收到 '+room.batches+' 段，建立 '+room.created+' 项核查提醒。'}</small>
      </div>
      <div className="actions-row">
        {room.minutes&&onlyText&&<button className="btn" disabled={busy} onClick={()=>selectSound(preferred)}>接入声音</button>}
        {room.minutes&&<button className="btn primary" disabled={busy} onClick={()=>void finish()}>{finishing?'正在收尾…':'结束并生成纪要'}</button>}
        <button className="text-button mr-revoke" disabled={busy} onClick={()=>setClosing(true)}>撤销会议授权</button>
        {!room.minutes&&<button className={open?'btn':'btn primary'} aria-expanded={open} onClick={()=>{if(feishu)changeFeishu();setOpen(!open)}}>
          {open?'收起':'查看进展'} <ChevronDown size={15}/>
        </button>}
      </div>
    </div>}
    {!active&&<div className="mr-options">
      <div className="meet-line"><h2><Radio size={18}/>{feishu?'飞书会议':textMode?'只用字幕':preferred==='tab'?'共享会议声音':preferred==='room'?'独立入会':preferred==='mac'?'Mac 应用':preferred==='mic'?'现场听会':'转写录音'}</h2><span className="mc-badge">推荐</span></div>
      <p>{feishu?'接收飞书会议字幕，自动生成纪要。':textMode?'粘贴会议字幕，无需开启麦克风。':preferred==='tab'?'听取会议网页的声音，结束后自动生成纪要。':preferred==='room'?'让管家加入会议，听取参会者发言。':preferred==='mac'?'听取 Mac 会议应用的声音。':preferred==='mic'?'听取现场发言，自动生成纪要。':'导入一份录音，自动整理文字。'}</p>
      <div ref={preparation} className="mr-preparation">
        {feishu?<FeishuForm sessionRev={sessionRev} url={url} disabled={busy} change={changeFeishu}/>:textMode?null:<MeetingPreparation sessionRev={sessionRev} method={preferred} captions={selectText}/>}
      </div>
    </div>}
    {closing&&<div className="meet-warning" role="group" aria-label="撤销确认">
      {active&&<strong>确认后才停止本场听会和字幕接收，并丢弃本场暂存。{stopDictation?'浏览器听写需另行关闭。':''}</strong>}
      <p>尝试暂停本场自动建立的提醒。手工更改及之前关联的职责保持原状。</p>
      <div className="actions-row">
        <button className="btn" onClick={()=>setClosing(false)}>返回本场</button>
        <button className="btn" disabled={busy} onClick={()=>void finish(true)}>确认撤销并暂停提醒</button>
      </div>
    </div>}
    {changeNotice&&<p role="status" className="meet-warning">{changeNotice}</p>}
    {room?.checkFeishuRoster&&<p role="alert" className="meet-warning">本机已停止接收，尚未确认管家离会。请在飞书检查参会名单，必要时请主持人移出管家。</p>}
    {stopDictation&&<div className="meet-line meet-warning">
      <span role="status">下方浏览器听写正单独使用麦克风，可能联网。</span>
      <button className="btn" onClick={stopDictation}>关闭浏览器听写</button>
    </div>}
    {!active&&!textMode&&(feishu||preferred==='tab'||preferred==='mac')&&<div className="mc-link">
      <label>会议链接（可选）
        <input type="url" aria-label="会议链接" placeholder="粘贴会议链接" value={url} autoComplete="off" maxLength={2048} onChange={e=>setUrl(e.target.value)}/>
      </label>
      {direct&&<a href={direct.url} className="btn" target="_blank" referrerPolicy="no-referrer" rel="noopener noreferrer">打开{direct.platform}<ExternalLink size={14}/></a>}
      {url&&!direct&&<small>未识别这个会议链接，也可以直接在会议应用或网页入会。</small>}
    </div>}
    {!active&&<div className="mr-grid mr-setup">
      <details className="mr-options" open={otherOpen} onToggle={e=>setOtherOpen(e.currentTarget.open)}>
        <summary>其他参会方式 <ChevronDown size={15}/></summary>
        <MeetingMethods disabled={busy} exclude="tab" value={feishu?'feishu':textMode?'caption':preferred}
          feishu={()=>{chooseFeishu(true);showText(false);setMinutes(true);setOpen(true);setOtherOpen(false);showPreparation()}}
          captions={()=>{setOtherOpen(false);selectText()}} pick={selectSound}/>
      </details>
      <details className="mr-options" open={advanced} onToggle={e=>setAdvanced(e.currentTarget.open)}>
        <summary>高级设置 <ChevronDown size={15}/></summary>
        <button className="text-button" disabled={importing} onClick={focusSource}><FileText size={15}/>直接核对原文</button>
        {room&&<div className="meet-insight">
          {room.state==='ended'?room.minutes&&!room.batches?'上一场会议已结束。':'上一场会议已结束，已建立的职责继续运行。':'上一场会议授权已撤回。'}
          {room.state==='ended'&&room.created>0&&<button className="text-button" onClick={()=>setClosing(true)}>暂停本场自动提醒</button>}
        </div>}
        {!!room?.notes.length&&room.notes.map(n=><Event key={n.id} note={n} review={review} disabled={importing}/>)}
        <div className="mr-grid">
          <div className="mr-options">
            <div className="meet-line"><strong>本场权限 · {name}</strong><small>最长 {roomLimits.hours} 小时</small></div>
            <label className="mr-check"><input type="checkbox" disabled={feishu} checked={minutes} onChange={e=>setMinutes(e.target.checked)}/>
              <span>结束时生成纪要<small>只存在本机，你确认后才分享</small></span></label>
            <label className="mr-check"><input type="checkbox" checked={auto} onChange={e=>setAuto(e.target.checked)}/>
              <span>为明确承诺建提醒<small>带责任人和时间，最多 {roomLimits.jobs} 项</small></span></label>
            {guests.view?.enabled&&<label className="mr-check"><input type="checkbox" checked={share} onChange={e=>setShare(e.target.checked)}/>
              <span>邀请其他岗位查看选中的原话<small>核对选段后，对方同意才可见</small></span></label>}
          </div>
          {(!!jobs.length||!!choice)&&<div className="mr-options mr-source">
            <label>关联已有职责（可选）
              <NexusSelect value={choice} onChange={e=>{setChoice(e.target.value);setAlias('');setRead(false)}}>
                <NexusOption value="">不关联已有职责</NexusOption>
                {jobs.map(j=><NexusOption key={j.id} value={j.id}>{j.goal.slice(0,65)}</NexusOption>)}
              </NexusSelect>
            </label>
            {selected?<><label>会议中的资料名
              <input value={alias} type="text" maxLength={32} onChange={e=>{setAlias(e.target.value);setRead(false)}} placeholder="填写原话里会出现的完整名称"/>
            </label>
            <label className="mr-check"><input type="checkbox" checked={read} onChange={e=>setRead(e.target.checked)}/>
              <span>明确说资料已更新时，复查一次</span></label></>:<small>让管家知道这场会跟你的哪项工作有关</small>}
          </div>}
        </div>
      </details>
    </div>}
    {message&&!active&&<small role="status">{message}</small>}
    {!active&&<div className="mr-consent">
      <div className="meet-line"><small>本场权限：{minutes?'生成纪要':'仅处理字幕'}{auto?' · 建提醒':''} · 不外发</small>
        <button className="text-button" onClick={()=>setAdvanced(true)}>修改</button></div>
      <button className="btn primary" disabled={!ready} onClick={()=>void invite()}><ShieldCheck size={16}/>开始记录</button>
      <small>点开始即表示同意本场转写由管家临时处理</small>
    </div>}
    {active&&open&&<>
      {room.feishu&&<FeishuProgress connection={room.feishu} received={room.batches>0}/>}
      <div className="mr-progress">
        <span>已收 {room.batches} 段 · {room.characters.toLocaleString()} 字</span>
        <span>{room.auto?'已建 '+room.created+' 项提醒':'仅建议'}</span>
        <span>可转入核对 {forReview} 条</span>
        <span>北京时间 {wall(room.expires)} 到期</span>
      </div>
      {room.share&&<small>结束或撤销本场会立即停止其他岗位对选段的后续读取，不影响对方已独立确认的跟进。</small>}
      {room.minutes&&<>
        {!textMode&&<div className="mr-sound" ref={soundControls} tabIndex={-1} aria-label="本场收音设置" role="group">
          <MeetingCapture key={room.id} ref={capture} room={room} sessionRev={sessionRev} name={name} preferred={preferred}
            busy={busy} finish={()=>void finish()} refresh={()=>void refresh()} captions={selectText} select={selectSound}/>
        </div>}
        <TranscriptFeed key={'lines-'+room.id} room={room} sessionRev={sessionRev} busy={busy}
          verify={async cmd=>!!await refresh(cmd)}/>
      </>}
      <div className="mr-grid">
        <div className="mr-options">
          <label>追加字幕
            <textarea ref={captionInput} aria-label="追加字幕" autoComplete="off" rows={5} maxLength={roomLimits.batch} value={text} disabled={busy}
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
            <p>限当前登录会话通过同源接口推送字幕。每次许可只能使用一次，2 分钟后失效。未连接第三方会议服务。</p>
            <button className="text-button" disabled={busy} onClick={()=>send('issue')}>生成一次性字幕许可</button>
            <button className="text-button" disabled={busy} onClick={()=>send('disconnect')}>断开字幕流</button>
            {ticket&&<><small>仅交给本机可信接入程序，调用约定见 docs/meeting-room.md。</small>
              <textarea readOnly aria-label="本机字幕接入参数" rows={4} value={JSON.stringify({id:room.id,rev:room.rev,sessionRev,ticket})}/></>}
          </details>}
          {!!forReview&&!room.minutes&&<small className="mr-before-close">结束后清除未转入核对区的原话。需跟进时，请先选择「放到下方逐条核对」。</small>}
          <div className="actions-row">
            <button className="btn" disabled={busy} onClick={()=>void finish()}>结束接收，保留提醒</button>
          </div>
        </div>
        <div className="mr-notes">
          <div className="meet-line"><strong>会议中发现的事项</strong>
            <button className="text-button" disabled={busy} onClick={()=>void refresh()}>刷新进度</button></div>
          {!room.notes.length&&<small>原话里的明确核查、改期、取消与冲突会依次出现在这里。不会将会议发言视为完成凭证。</small>}
          {room.notes.slice(0,all?undefined:4).map(n=><Event key={n.id} note={n} review={review} disabled={busy||importing}/>)}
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
