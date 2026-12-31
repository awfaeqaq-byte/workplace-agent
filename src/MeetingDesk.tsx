import {speechEngine,type Speech} from './speech-engine.ts'
import {useEffect,useLayoutEffect,useMemo,useRef,useState,type ReactNode} from 'react'
import {ArrowRight,Check,ChevronDown,ClipboardCheck,ClipboardList,Clock3,FileUp,LockKeyhole,Mic,Pause,Plus,Quote,RotateCcw,Square,UserRound} from 'lucide-react'
import {people,type Actor} from '../shared/flows.ts'
import type {LiveJob,LiveState} from '../shared/live.ts'
import {fragments,identify,localDate,matchMeetingDuties,meetingAnchor,meetingDraft,nextCheck,transcriptLimit,type MeetingItem,type MeetingQuote} from '../shared/meeting-desk.ts'
import {dayAt,type RoomNote} from '../shared/meeting-room.ts'
import {Confirm,Overlay} from './ui.tsx'
import {MeetingRoom} from './MeetingRoom.tsx'
import MeetingProgress from './MeetingProgress.tsx'
import {RecoveryNotice} from './RecoveryNotice.tsx'
import {meetingReview} from '../shared/meeting-progress.ts'
import {recoveryLabel} from '../shared/recovery-label.ts'
import {correspondents} from '../shared/handoff.ts'
import {parseSubtitles} from '../shared/meeting-subtitles.ts'
import MeetingSubtitlePreview,{previewData,type SubtitleDraft} from './MeetingSubtitlePreview.tsx'
import {preparePrivateDuty} from './meeting-followup.ts'
import {chatMeeting,meetingEntry} from './meeting-intent.ts'
import {useOpeningDraft} from './use-opening-draft.ts'
import {containsPrivateGoal} from './workbench-intent.ts'
import {MeetingLeave,useMeetingActivity,useMeetingExit,type MeetingLeaveRef} from './meeting-leave.tsx'
import {MeetingMinutes,MinutesArchive,useMinuteOptions} from './MeetingMinutes.tsx'
import {meetingClaim,meetingOutcome,type MinuteItem,type MinuteRecord} from '../shared/meeting-minutes.ts'
import {workspaceOwner,workspaceFetch} from './workspace-intent.ts'
import {NexusSelect,NexusOption} from './NexusSelect.tsx'

import './meeting-desk.css'
import './meeting-media.css'

type Inline={entry:NonNullable<ReturnType<typeof chatMeeting>>;refresh:number;onUpdate:()=>void;leaveRef?:MeetingLeaveRef}
type Props={actor:Actor;sessionRev:number;onDraft:(goal:string,notes:string,reviewAt?:string)=>void;inline?:Inline}
type Session={key:string;id:string;day:string;text:string;selected:string[];dismissed:string[];drafts:Record<string,MeetingItem>;unconfirmed:string[];fromRoom:boolean;audio:boolean
  manual:MeetingItem[];editor:object;autoCount:number}
// A fresh cookie/device can have the very same actor and revision. Key both the
// React subtree and its in-tab drafts by the shell's opaque authenticated owner.
type Receipt=MinuteRecord&{session?:Session}
type DeskMemory={id:string;value?:Session;receipts?:Receipt[];removed?:Set<string>}
const sessions=new WeakMap<object,DeskMemory>()
const receipt=(session:Session):Receipt=>({id:session.id,day:session.day,raw:session.text,autoCount:session.autoCount,audio:session.audio,session})
const empty=(key:string):Session=>({key,id:crypto.randomUUID(),day:localDate(),text:'',selected:[],dismissed:[],drafts:{},unconfirmed:[],fromRoom:false,audio:false,manual:[],editor:{},autoCount:0})
const token=(i:MeetingItem)=>JSON.stringify([i.kind,i.quotes])
const labels={commitment:'承诺',question:'待核问题',change:'变更待核实',cancelled:'已取消',revised:'已更正'}
const categories={all:'全部事项',clear:'明确承诺',confirm:'待澄清',closed:'已跟进或取消'} as const
type Category=keyof typeof categories
const uncertain=(item:MeetingItem)=>item.kind==='question'||item.kind==='change'
const ownerLabel=(item:MeetingItem)=>uncertain(item)||!item.owner?'责任人待确认':item.owner
const reviewStage=(job:LiveJob,checkedAt?:string)=>job.status==='failed'?'复查失败':
  job.status==='running'||job.status==='queued'?'正在复查':checkedAt?'已到点复查，待凭证':undefined
function reviewRow(item:MeetingItem,session:Session,match:ReturnType<typeof matchMeetingDuties<LiveJob>>[number]){
  const {running,revised,ambiguous}=match
  const old=session.drafts[meetingAnchor(item)],key=token(item)
  const same=old&&token(old)===key
  const hidden=session.dismissed.includes(key)
  // A paused duty still owns the original quote. A later, explicit
  // correction may be used only after the old version is stopped.
  const quotes=item.quotes.map(q=>(q.speaker||'未标注发言人')+'　'+q.text).join('\n')
  const paused=!running&&!ambiguous?match.related.find(j=>j.status==='paused'&&meetingClaim(j.notes,j.id)?.evidence===quotes):undefined
  const linked=running??paused
  const canPrepare=!hidden&&!linked&&!ambiguous&&item.kind!=='cancelled'
  const category:Category=revised||ambiguous?'confirm':linked||item.kind==='cancelled'?'closed':
    uncertain(item)||!item.owner||!item.due||item.condition?'confirm':'clear'
  return {key,item,...match,linked,old,same,hidden,canPrepare,category,selected:canPrepare&&session.selected.includes(key)}
}
function Evidence({item,locate}:{item:MeetingItem;locate?:(line:number)=>void}){
  return <div className="meet-proof">
    {item.quotes.map((q,i)=><blockquote key={i}>
      <div className="meet-line">
        <small>第 {q.line} 行 {q.time}　{q.speaker||'未标注发言人'}{i>0?' · 后续发言':''}</small>
        {locate&&<button className="text-button" aria-label={'定位第 '+q.line+' 行原文'} onClick={()=>locate(q.line)}>定位原文</button>}
      </div>
      <div>{q.text}</div>
    </blockquote>)}
  </div>
}
function Editor({item,meeting,close,proceed,sessionRev,inline,reviewHint}:{item:MeetingItem;meeting:Session;close:()=>void;sessionRev:number;inline?:boolean;reviewHint?:ReactNode
  proceed:(v:MeetingItem,draft:ReturnType<typeof meetingDraft>)=>void}){
  // A question or proposed change does not establish an owner or an agreed
  // deadline. Only transfer information the reviewer actually confirmed.
  const [draft,setDraft]=useState(()=>uncertain(item)?{...item,owner:'',due:''}:item)
  const [allowed,setAllowed]=useState(false)
  const [pending,wait]=useState(false)
  const [issue,warn]=useState('')
  const sending=useRef<AbortController|undefined>(undefined)
  const blocked=!!reviewHint
  // A refresh can reveal an existing duty or a loss of access while the
  // editor is open. Keep the wording, but drop both consent and late replies.
  useLayoutEffect(()=>{
    if(blocked){setAllowed(false);wait(false);warn('')}
    return ()=>{sending.current?.abort();sending.current=undefined}
  },[blocked])
  function update(change:Partial<MeetingItem>){setAllowed(false);warn('');setDraft({...draft,...change})}
  const validTime=!draft.due||(/^\d{4}-/.test(draft.due)&&Date.parse(draft.due)>Date.now())
  const check=meetingDraft(validTime?draft:{...draft,due:''},meeting.id,meeting.day)
  const valid=draft.owner.trim()&&draft.action.trim()&&validTime&&check.goal.length<=300&&check.notes.length<=30000&&(!item.condition||draft.condition.trim())
  async function submit(){
    if(blocked||!valid||!allowed||sending.current)return
    if(draft.due&&Date.parse(draft.due)<=Date.now()){setAllowed(false);return}
    const task=new AbortController()
    sending.current=task
    wait(true);warn('')
    const item={...draft,owner:draft.owner.trim(),action:draft.action.trim(),condition:draft.condition.trim()}
    try{
      const prepared=await preparePrivateDuty(sessionRev,meetingDraft(item,meeting.id,meeting.day),task.signal)
      if(!task.signal.aborted)proceed(item,prepared)
    }catch(e){
      if(!task.signal.aborted)warn(e instanceof TypeError||e instanceof DOMException?'暂时无法确认本岗跟进。原话仍在，请重试。':(e as Error).message)
    }finally{if(sending.current===task){sending.current=undefined;wait(false)}}
  }
  return <Overlay title="核对跟进内容" sub="仅交给当前身份的管家" close={close} wide>
    <fieldset className="meet-edit" disabled={pending}>
      <Evidence item={item}/>
      {uncertain(item)&&<p className="meet-warning">这是待核问题或变更提议。请填写负责核实的人和核实内容，不要把发言当成承诺。</p>}
      <label>跟进事项<textarea aria-label="跟进事项" rows={2} value={draft.action} onChange={e=>update({action:e.target.value})}/></label>
      <div className="meet-pair">
        <label>责任人<input type="text" value={draft.owner} maxLength={46} placeholder="请核实后填写" onChange={e=>update({owner:e.target.value})}/></label>
        <label>提醒核查时间（本机时间）<input type="datetime-local" value={draft.due} onChange={e=>update({due:e.target.value})}/></label>
      </div>
      {!validTime?<p role="alert" className="meet-warning">请选择未来的核查时间，或清空时间后只跟进事项。</p>:
        !draft.due&&<small>未设置具体时间，后续不会额外安排到点提醒。</small>}
      <label>前置条件和限制<input type="text" value={draft.condition} placeholder="无条件可留空" onChange={e=>update({condition:e.target.value})}/></label>
      {item.condition&&!draft.condition.trim()&&<small role="alert">原话包含前置条件，请补全后再继续。</small>}
      <div className="meet-insight"><strong>建议先做</strong>{nextCheck(draft)}</div>
      {check.goal.length>300&&<p role="alert" className="meet-warning">请简化事项或条件，超出职责长度 {check.goal.length-300} 字。</p>}
      {check.notes.length>30000&&<p role="alert" className="meet-warning">原文过长，请先缩短会议输入。</p>}
      {reviewHint}
      <label className="meet-allow"><input type="checkbox" checked={allowed} disabled={blocked} onChange={e=>setAllowed(e.target.checked)}/>
        我有权将本条原话、更正和核对建议用于本岗位的私人核查和凭证记录，不通知他人。</label>
      {issue&&<p className="meet-warning" role="alert">{issue}</p>}
      <div className="meet-line">
        <small>{inline?'核对后在这里确认跟进计划，草稿 30 分钟内有效。':'下一页请保留原话和固定间隔，在 30 分钟内点「开始调查」。'}登记凭证并办结后暂停复查。</small>
        <button className="btn primary" disabled={blocked||!allowed||!valid} onClick={()=>void submit()}>{pending?'正在核对…':inline?'预览跟进计划':'继续到职责草稿'}<ArrowRight size={15}/></button>
      </div>
    </fieldset>
  </Overlay>
}

export function MeetingDesk(props:Props){
  // An embedded editor has its own explicit request. Never consume a
  // one-shot handoff intended for the standalone desk in this conversation.
  return props.inline?<SessionDesk {...props} entry={props.inline.entry}/>:<StandaloneDesk {...props}/>
}
function StandaloneDesk(props:Props){
  const entry=useOpeningDraft(meetingEntry)
  return <SessionDesk {...props} entry={entry}/>
}
type WithEntry=Props&{entry?:ReturnType<typeof meetingEntry.take>}
function SessionDesk(props:WithEntry){
  const owner=workspaceOwner()
  let memory=sessions.get(owner)
  if(!memory){memory={id:crypto.randomUUID()};sessions.set(owner,memory)}
  return <MeetingLeave key={memory.id+'-'+props.actor+'-'+props.sessionRev} owner={owner} inline={!!props.inline} leaveRef={props.inline?.leaveRef}>
    <Desk owner={owner} memory={memory} {...props}/>
  </MeetingLeave>
}
function Desk({actor,sessionRev,onDraft,owner,memory,entry,inline}:WithEntry&{owner:object;memory:DeskMemory}){
  const key=actor+'-'+sessionRev
  const options=useMinuteOptions(sessionRev)
  const [roomVisible,showRoom]=useState(!inline||entry?.mode==='listen')
  const [sourceVisible,showSource]=useState(!!memory.value?.text.trim()||!!inline&&entry?.mode==='minutes'&&!entry.raw)
  // Start a fresh room with a blank transcript. Preserve the previous desk's
  // work as a separate receipt; never append new captions to another meeting.
  const prior=memory.value?.key===key?memory.value:undefined
  const separate=inline&&prior?.text.trim()&&(entry?.mode==='listen'||entry?.raw&&
    (entry.raw!==prior.text||prior.day!==localDate()))
  const [receipts,setReceipts]=useState<Receipt[]>(()=>{
    const older=prior?memory.receipts??[]:[]
    return separate&&prior?[receipt(prior),...older]:older
  })
  // Defer older summaries until requested. Folding them again must not
  // unmount a running summary or abort an archive save.
  const [showReceipts,expandReceipts]=useState<boolean|undefined>(inline?undefined:true)
  const [removed,setRemoved]=useState(()=>memory.removed??new Set<string>())
  const [evidence,chooseQuote]=useState<MeetingQuote[]>()
  const [session,setSession]=useState(()=>prior&&!separate?prior:empty(key))
  const privateText=useMemo(()=>containsPrivateGoal(session.text),[session.text])
  const [category,filter]=useState<Category>('all')
  const [person,choosePerson]=useState('')
  const [edit,setEdit]=useState<MeetingItem>()
  const [reset,setReset]=useState(false)
  const [minuteBusy,setMinuteBusy]=useState(false)
  const [voice,setVoice]=useState(false)
  const [active,setActive]=useState(false)
  const [partial,setPartial]=useState('')
  const [error,setError]=useState('')
  const [network,setNetwork]=useState('')
  const [jobs,setJobs]=useState<LiveJob[]>()
  const [pause,setPause]=useState<LiveJob>()
  const [showAll,setShowAll]=useState(false)
  const [importing,setImporting]=useState(false)
  const [subtitles,preview]=useState<SubtitleDraft>()
  const [progress,showProgress]=useState<string>()
  const canReview=correspondents.some(role=>role===actor)
  useMeetingActivity(active?'dictation':importing?'import':undefined,error)
  const leave=useMeetingExit(stop)
  const speech=useRef<Speech|undefined>(undefined)
  const picker=useRef<HTMLInputElement>(null)
  const transcript=useRef<HTMLTextAreaElement>(null)
  const work=useRef<HTMLDivElement>(null)
  const stored=useRef(session)
  const replacing=useRef(false)
  useEffect(()=>{
    const el=transcript.current
    if(!el)return
    function before(){
      replacing.current=!!el?.value.trim()&&el.selectionStart===0&&el.selectionEnd===el.value.length
    }
    el.addEventListener('beforeinput',before)
    return ()=>el.removeEventListener('beforeinput',before)
  },[])
  const revision=useRef(0)
  function save(change:Partial<Session>){
    if(workspaceOwner()!==owner)return
    const next={...stored.current,...change}
    if(change.text!==undefined&&next.text!==stored.current.text&&next.manual.length){
      const exact=new Set([...fragments(next.text)].map(q=>JSON.stringify([q.line,q.speaker,q.time,q.text])))
      next.manual=next.manual.filter(item=>item.quotes.every(q=>exact.has(JSON.stringify([q.line,q.speaker,q.time,q.text]))))
    }
    if(!next.text.trim()&&stored.current.text.trim())next.editor={}
    memory.value=stored.current=next
    setSession(next)
  }
  function remember(records:Receipt[]){
    if(workspaceOwner()!==owner)return
    memory.receipts=records
    setReceipts(records)
  }
  function toSession(record:Receipt):Session{
    return record.session??{...empty(key),id:record.id,day:record.day,text:record.raw,fromRoom:true,audio:record.audio,editor:record,autoCount:record.autoCount,
      unconfirmed:record.audio?record.raw.split('\n').map(s=>s.trim()):[]}
  }
  function activate(record:Receipt){
    if(workspaceOwner()!==owner||active||importing||minuteBusy||record.raw.length>transcriptLimit)return
    const current=stored.current
    const keep=receipts.filter(r=>r.id!==record.id&&r.id!==current.id)
    if(current.text.trim())keep.unshift(receipt(current))
    remember(keep);setJobs(undefined);save(toSession(record))
    setEdit(undefined);setError('');choosePerson('');filter('all');setShowAll(false);void load()
    requestAnimationFrame(()=>document.getElementById('summary-'+record.id)?.scrollIntoView({block:'start'}))
  }
  function startNew(keep:boolean){
    if(workspaceOwner()!==owner||importing||minuteBusy)return
    stop()
    const current=stored.current
    if(keep&&current.text.trim()){
      remember([receipt(current),...receipts.filter(r=>r.id!==current.id)])
      expandReceipts(!inline)
    }
    setJobs(undefined);save(empty(key));showSource(true);setReset(false)
    setError('');setShowAll(false);choosePerson('');filter('all');void load()
    requestAnimationFrame(()=>transcript.current?.focus())
  }
  function receive(record:MinuteRecord){
    if(workspaceOwner()!==owner||!record.raw.trim())return
    showSource(true)
    if(record.raw.length<=transcriptLimit&&!importing&&!active&&!stored.current.text.trim()&&!stored.current.fromRoom){
      setJobs(undefined);save(toSession(record))
      void load()
    }else{
      expandReceipts(true)
      // Closing the room can finish after the user switches or clears a
      // local draft. Only merge with the records still present at delivery.
      remember([record,...(memory.receipts??[]).filter(r=>r.id!==record.id)])
    }
    requestAnimationFrame(()=>document.getElementById('summary-'+record.id)?.scrollIntoView({block:'start'}))
  }
  function stop(){
    const current=speech.current
    speech.current=undefined
    try{current?.abort()}catch{/* The browser can already have stopped recognition. */}
    setActive(false);setPartial('')
  }
  function append(value:string){
    if(workspaceOwner()!==owner)return false
    const text=stored.current.text
    const joined=text+(text&&!text.endsWith('\n')?'\n':'')+value
    if(joined.length>transcriptLimit){
      setError('加入后将超过 30,000 字符，未追加这段内容。请先精简现有文字。')
      stop()
      return false
    }
    save({text:joined})
    return true
  }
  async function load(target?:LiveJob){
    if(workspaceOwner()!==owner)return
    const ticket=++revision.current
    setNetwork('')
    try{
      const res=await workspaceFetch('/v1/live',{
        method:target?'POST':'GET',cache:'no-store',signal:AbortSignal.timeout(15_000),
        headers:{'x-session-revision':String(sessionRev),...(target?{'content-type':'application/json'}:{})},
        body:target?JSON.stringify({op:'pause',id:target.id,rev:target.rev}):undefined,
      })
      if(!res.ok)throw Error()
      const result:LiveState=await res.json()
      if(revision.current!==ticket||workspaceOwner()!==owner)return
      const marker=stored.current.id+'/'
      setJobs(result.jobs.filter(j=>j.notes.includes('会议跟进 '+marker)||j.notes.includes('会议核查 '+marker)))
      if(target)inline?.onUpdate()
    }catch{
      if(revision.current===ticket&&workspaceOwner()===owner){
        setJobs(undefined)
        setNetwork(target?'职责状态可能已变，未确认是否暂停。请点「核对进度」后再操作。':'暂时无法核对已建立的职责，请检查本机服务并重试。')
      }
    }
  }
  useEffect(()=>{
    memory.value=stored.current
    memory.receipts=receipts
    void load()
    const hide=()=>{if(document.hidden)stop();else if(stored.current.text.trim())void load()}
    document.addEventListener('visibilitychange',hide)
    window.addEventListener('pagehide',stop)
    return ()=>{
      revision.current++
      document.removeEventListener('visibilitychange',hide)
      window.removeEventListener('pagehide',stop)
      stop()
    }
  },[])
  useEffect(()=>{
    if(inline?.refresh)void load()
  },[inline?.refresh])
  // Refresh the open desk around an appointment or retry. The progress
  // overlay polls its own minimal projection, so do not poll both at once.
  useEffect(()=>{
    if(!jobs?.length||pause||progress!==undefined||document.hidden)return
    let delay=Infinity
    for(const job of jobs){
      if(job.status==='running'||job.status==='queued')delay=Math.min(delay,3000)
      if(!job.nextAt||job.status==='paused'||job.status==='revoked')continue
      const retry=job.reviewRecovery&&job.reviewRecovery.state!=='recovered'
      if(retry||job.reviewAt&&job.reviewedAt!==job.reviewAt)
        delay=Math.min(delay,Math.max(3000,Date.parse(job.nextAt)-Date.now()+500),retry?30_000:Infinity)
    }
    if(!Number.isFinite(delay))return
    const timer=window.setTimeout(()=>{if(!document.hidden)void load()},Math.min(delay,2_000_000_000))
    return ()=>clearTimeout(timer)
  },[jobs,pause,progress])
  async function importText(file:File){
    if(importing||active||subtitles||workspaceOwner()!==owner)return
    setImporting(true);setError('')
    const {id,day,text:original}=stored.current
    try{
      // Container overhead (timecodes, cue IDs, styling) does not count
      // towards the 30,000-character editable transcript.
      if(file.size>512*1024){setError('原文件超过 512 KB，未导入。请先按时间段拆分文件。');return}
      const data=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer()).replace(/\r\n?/g,'\n')
      if(!data.trim()||data.includes('\0'))throw Error()
      if(workspaceOwner()!==owner||memory.value!==stored.current||!picker.current)return
      if(stored.current.id!==id||stored.current.text!==original||stored.current.day!==day){
        setError('会议原文或日期已改变，请重新选择文件。');return
      }
      const review=parseSubtitles(data,file.name.split('.').at(-1))
      if(review)preview({id,day,original,review})
      else append(data)
    }catch{setError('请导入 UTF-8 编码的非空文本或字幕。未写入原文。')}
    finally{setImporting(false)}
  }
  function appendSubtitles(){
    if(!subtitles||!picker.current||workspaceOwner()!==owner||memory.value!==stored.current)return
    const {id,day,original}=subtitles
    if(stored.current.id!==id||stored.current.text!==original||stored.current.day!==day){
      preview(undefined);setError('会议原文或日期已改变，请重新选择文件。');return
    }
    const {text,issue}=previewData(subtitles)
    if(issue||!text||!append(text))return
    preview(undefined)
    requestAnimationFrame(()=>locate(original.split('\n').length+(original&&!original.endsWith('\n')?1:0)))
  }
  function listen(){
    const Engine=speechEngine()
    if(!Engine||speech.current||workspaceOwner()!==owner)return
    setVoice(false);setError('')
    try{
      const recorder=new Engine()
      speech.current=recorder
      recorder.lang='zh-CN'
      recorder.continuous=true
      recorder.interimResults=true
      const committed=new Set<number>()
      recorder.onresult=e=>{
        if(speech.current!==recorder)return
        let partial=''
        for(let i=e.resultIndex;i<e.results.length;i++){
          const row=e.results[i],text=row[0].transcript.trim()
          if(!row.isFinal)partial+=text
          else if(text&&!committed.has(i)){
            committed.add(i)
            if(!append(text))return
          }
        }
        setPartial(partial)
      }
      recorder.onerror=()=>{
        if(speech.current!==recorder)return
        setError('听写已中断。请检查浏览器的麦克风权限和识别服务，或改用文字输入。')
        stop()
      }
      recorder.onend=()=>{if(speech.current===recorder){speech.current=undefined;setActive(false);setPartial('')}}
      recorder.start()
      setActive(true)
    }catch{stop();setError('无法启动麦克风听写，请使用会议文本或字幕。')}
  }
  const pasted=useMemo(()=>parseSubtitles(session.text),[session.text])
  const items=useMemo(()=>{
    const lines=session.text.split('\n')
    const unconfirmed=new Set(session.unconfirmed)
    return [...identify(session.text,session.day),...session.manual].map(item=>{
      // A transfer from the room carries its uncertainty with it, even if
      // the local transcript recogniser would classify it more confidently.
      if(item.kind!=='cancelled'&&item.quotes.some(q=>unconfirmed.has(lines[q.line-1]?.trim())))
        return {...item,kind:'question' as const,owner:'',due:''}
      return item
    })
  },[session.text,session.day,session.unconfirmed,session.manual])
  const duties=useMemo(()=>matchMeetingDuties(items,session.id,session.day,jobs??[],session.autoCount),[items,session.id,session.day,session.autoCount,jobs])
  const rows=items.map((item,i)=>reviewRow(item,session,duties[i]))
  const available=rows.filter(row=>showAll||!row.hidden)
  const peopleInMeeting=[...new Set(available.map(row=>ownerLabel(row.item)))]
  const byOwner=peopleInMeeting.length>1&&peopleInMeeting.includes(person)?person:''
  const candidates=available.filter(row=>!byOwner||ownerLabel(row.item)===byOwner)
  const visible=candidates.filter(row=>category==='all'||row.category===category)
  const selected=rows.filter(row=>row.selected)
  const otherSelected=selected.length-visible.filter(row=>row.selected).length
  const canOpen=!!jobs&&!!session.day&&!importing
  const reviewHint=!canOpen&&<div className={network?'meet-warning':'meet-insight'} role="status">
    {network||(!jobs?'正在核对已有职责…':!session.day?'请先填写会议日期。':'正在导入会议原文…')}
    {network&&<button className="text-button" onClick={()=>void load()}>重新核对职责</button>}
  </div>
  const staleEdit=edit&&jobs&&!rows.some(r=>r.canPrepare&&r.key===token(edit))
  // Forget selections and prior consent when the text, owner, or correction
  // behind a specific item changed. Unrelated appended lines stay selected.
  useEffect(()=>{
    const quotes=new Set(items.map(token))
    const prev=stored.current
    const selected=prev.selected.filter(q=>quotes.has(q))
    const dismissed=prev.dismissed.filter(q=>quotes.has(q))
    const drafts=Object.fromEntries(Object.entries(prev.drafts).filter(([,v])=>quotes.has(token(v))))
    const lines=new Set(prev.text.split('\n').map(line=>line.trim()))
    const unconfirmed=prev.unconfirmed.filter(line=>lines.has(line))
    if(selected.length!==prev.selected.length||dismissed.length!==prev.dismissed.length||unconfirmed.length!==prev.unconfirmed.length||Object.keys(drafts).length!==Object.keys(prev.drafts).length)
      save({selected,dismissed,drafts,unconfirmed})
  },[items])
  function prepare(row:ReturnType<typeof reviewRow>){
    if(!canOpen||!row.canPrepare||workspaceOwner()!==owner)return
    stop();setEdit(row.same?row.old:{...row.item,id:crypto.randomUUID()})
  }
  function focusSource(){
    if(!sourceVisible){
      showSource(true)
      requestAnimationFrame(()=>transcript.current?.focus())
      return
    }
    transcript.current?.focus({preventScroll:true})
    transcript.current?.closest('section')?.scrollIntoView({block:'start'})
  }
  function locate(line:number){
    const lines=stored.current.text.split('\n')
    if(!lines[line-1])return
    const index=lines.slice(0,line-1).reduce((offset,text)=>offset+text.length+1,0)
    focusSource()
    transcript.current?.setSelectionRange(index,index+lines[line-1].length)
  }
  function review(note:RoomNote){
    if(importing||workspaceOwner()!==owner)return
    const text=(note.owner?note.owner+'：':'')+note.quote
    const duplicate=stored.current.text.split('\n').some(line=>line.trim()===text.trim())
    if(duplicate||append(text)){
      const current=stored.current
      // Room captions use Beijing time, but manual drafts use browser-local
      // dates. A cross-date or cross-zone transfer must be checked afresh.
      if((note.state!=='suggested'||dayAt(note.at)!==current.day||new Date(note.at).getTimezoneOffset()!==-480)&&!current.unconfirmed.includes(text.trim()))
        save({unconfirmed:[...current.unconfirmed,text.trim()]})
      choosePerson('');filter('all');setError('');focusSource()
      const index=stored.current.text.indexOf(text)
      requestAnimationFrame(()=>transcript.current?.setSelectionRange(index,index+text.length))
    }else focusSource()
  }
  function proceed(item:MeetingItem,draft:ReturnType<typeof meetingDraft>){
    if(workspaceOwner()!==owner||!canOpen||!rows.some(r=>r.canPrepare&&r.key===token(item)))return
    leave(()=>{
      if(workspaceOwner()!==owner||stored.current.id!==session.id)return
      save({drafts:{...stored.current.drafts,[meetingAnchor(item)]:item},selected:stored.current.selected.filter(t=>t!==token(item))})
      if(inline)setEdit(undefined)
      onDraft(draft.goal,draft.notes,draft.reviewAt)
    })
  }
  function ongoing(point:MinuteItem){
    if(!point.fragmentIds?.length)return
    const match=rows.filter(r=>r.item.quotes.some(q=>q.id&&point.fragmentIds!.includes(q.id)))
    if(match.length!==1||match[0].revised)return
    const job=match[0].linked
    if(!job)return
    const outcome=meetingOutcome(job)
    const {checkedAt,recovery}=meetingReview(job)
    const status=recovery?recoveryLabel(recovery):reviewStage(job,checkedAt)
    const progress=outcome?.state==='closed'?'本人已确认办结':job.status==='paused'?'本岗已暂停核查':
      status??(outcome?.state==='tracking'?(job.reviewAt?(job.reviewAt===job.reviewedAt?'已到核查时间':'核查提醒')+'　'+
        new Date(job.reviewAt).toLocaleString('zh-CN',{hour12:false}):'本岗待核对凭证'):undefined)
    return {id:job.id,progress}
  }
  function followLine(point:MinuteItem){
    const [line]=point.refs
    if(!canOpen||workspaceOwner()!==owner)return locate(line)
    const quotes=[...fragments(session.text)].filter(q=>point.fragmentIds?.length
      ?!!q.id&&point.fragmentIds.includes(q.id):point.refs.includes(q.line))
    if(!quotes.length)return locate(line)
    const ids=new Set(quotes.map(q=>q.id))
    const candidates=rows.filter(r=>r.item.quotes.some(q=>q.id&&ids.has(q.id)))
    // Model references are line-level. A line may contain a commitment
    // and an unrelated risk. Never silently pass both to the duty editor.
    if(!point.fragmentIds?.length&&quotes.length>1&&
      (candidates.length!==1||!quotes.every(q=>candidates[0].item.quotes.some(v=>v.id===q.id)))){
      chooseQuote(quotes)
      return
    }
    if(candidates.length===1&&candidates[0].canPrepare)return prepare(candidates[0])
    if(candidates.length){
      setError('这条原文有多个事项、已进入跟进或已撤回。请在会后核对区检查原记录。')
      choosePerson('');filter('all');setShowAll(true)
      return locate(line)
    }
    // An open question may have no explicit action. Take only the user's
    // selected evidence. Never adopt a model-assigned owner or deadline.
    const item:MeetingItem={id:crypto.randomUUID(),kind:'question',action:quotes.length===1?quotes[0].text:point.text,owner:'',due:'',deadline:'',condition:'',quotes}
    const bound=matchMeetingDuties([...items,item],session.id,session.day,jobs??[],session.autoCount).at(-1)
    if(bound?.ambiguous||bound?.running){
      setError('可能已在跟进，请先核对已有职责。')
      return locate(line)
    }
    save({manual:[...session.manual,item]})
    stop();setEdit(item)
  }
  const opened=useRef(false)
  useEffect(()=>{
    if(opened.current||entry?.mode!=='minutes')return
    opened.current=true
    if(entry.raw){
      if(!inline||stored.current.text!==entry.raw)receive({id:crypto.randomUUID(),day:localDate(),raw:entry.raw,autoCount:0,audio:false})
    }
    else requestAnimationFrame(focusSource)
  },[entry])
  return <div className="meet-desk">
    <div className={inline?'hm-controls':'page-header'}>
      {!inline&&<div><div className="meet-line"><h1>会议跟进</h1><span className="tag">{people[actor][0]}</span></div><p>让管家听会，结束后自动生成纪要和待办。</p></div>}
      <div className="actions-row">
        {!roomVisible&&<button className="text-button" onClick={()=>showRoom(true)}>听会或转写录音</button>}
        {!sourceVisible&&<button className="text-button" onClick={focusSource}>{session.text?'编辑原文':'输入会议原文'}</button>}
        {inline&&!!receipts.length&&<button className="text-button" aria-expanded={!!showReceipts} onClick={()=>expandReceipts(!showReceipts)}>
          {showReceipts?'收起其他记录':'其他记录 · '+receipts.length}</button>}
        {canReview&&<button className="btn" onClick={()=>showProgress('')}><ClipboardCheck size={15}/>会后进度</button>}
        {options?.archive&&<MinutesArchive sessionRev={sessionRev} onDraft={(...args)=>leave(()=>onDraft(...args))} onRemoved={id=>{
          const deleted=new Set(memory.removed);deleted.add(id);memory.removed=deleted;setRemoved(deleted)
        }}/>}
        {(session.text||active)&&<button className="btn" onClick={()=>setReset(true)} disabled={importing||minuteBusy}><Plus size={15}/>新建会后记录</button>}
      </div>
    </div>
    {roomVisible&&<MeetingRoom name={people[actor][0]} sessionRev={sessionRev} onDraft={(...args)=>{if(workspaceOwner()===owner)leave(()=>onDraft(...args))}}
      review={review} focusSource={focusSource} importing={importing} entry={inline&&entry?.mode==='minutes'?{mode:'listen'}:entry}
      onMinutes={receive} stopDictation={active?stop:undefined} inline={inline}/>}
    {showReceipts!==undefined&&receipts.map(record=><MeetingMinutes key={record.id} hidden={!showReceipts} record={record} options={options} sessionRev={sessionRev}
      removed={removed} memory={record.session?.editor??record} expanded dismiss={()=>remember(receipts.filter(r=>r.id!==record.id))}
      activate={record.raw.length<=transcriptLimit&&!importing&&!active&&!minuteBusy?()=>activate(record):undefined}/>)}
    {!!session.text.trim()&&<MeetingMinutes key={session.id} record={{id:session.id,day:session.day,raw:session.text,audio:session.audio,autoCount:session.autoCount}}
      sessionRev={sessionRev} options={options} removed={removed} expanded={session.fromRoom} memory={session.editor} onBusy={setMinuteBusy}
      locate={locate} review={followLine} ongoing={ongoing} reviewHint={reviewHint}/>}
    {(sourceVisible||session.text.trim()||network)&&<div className="meet-grid">
      {sourceVisible&&<section className="panel meet-source">
        <div className="meet-line"><h2><Quote size={17}/>会议原文</h2>
          <input type="file" hidden ref={picker} aria-label="选择字幕或会议文本" accept=".srt,.vtt,.txt,.md" onChange={e=>{
            const file=e.target.files?.[0]
            e.target.value=''
            if(file)void importText(file)
          }}/>
          <button className="text-button" disabled={importing||active} onClick={()=>picker.current?.click()}><FileUp size={15}/>追加文本或字幕</button>
        </div>
        <label className="meet-line meet-date">会议日期<input type="date" value={session.day} disabled={active||importing} onChange={e=>save({day:e.target.value,drafts:{},selected:[]})}/></label>
        <textarea ref={transcript} className="meet-transcript" aria-label="会议原文" spellCheck={false} autoComplete="off"
          placeholder={'粘贴转写或按「姓名：原话」逐行输入。\n\n请保留承诺、截止时间和后续更正。'}
          value={session.text} disabled={importing}
          onChange={e=>{
            const replace=replacing.current
            replacing.current=false
            if(e.target.value.length>transcriptLimit)return setError('最多 30,000 字符，超长内容未写入。')
            const oldLines=replace?new Set(session.text.split('\n').map(line=>line.trim()).filter(Boolean)):undefined
            if(oldLines&&!e.target.value.split('\n').some(line=>oldLines.has(line.trim()))){
              setEdit(undefined);setError('');choosePerson('');filter('all')
              // Preserve the meeting id to reconcile rewritten commitments
              // with existing reminders. Reset the private draft.
              save({text:e.target.value,editor:{}})
            }else{setError('');save({text:e.target.value})}
          }}/>
        {partial&&<p className="meet-interim">听写中　{partial}</p>}
        {pasted&&(pasted.invalid.length?
          <p className="meet-warning" role="alert">粘贴的字幕在第 {pasted.invalid[0]} 行附近有异常，已停止提取事项。请检查时间轴、空行和发言标签，或改用「追加文本或字幕」核对文件。</p>:
          <small>识别到 {pasted.cues} 段字幕。多行原话的引用指向第一行。用「追加文本或字幕」可先核对重复与重叠发言。</small>)}
        {privateText&&<p className="meet-warning" role="status">原文可能包含会议链接或访问资料。请先核对并移除敏感内容，再联网整理、保存或导出。</p>}
        <div className="meet-line">
          {active?<button className="btn meet-stop" onClick={stop}><Square size={14}/>停止听写</button>:
            <button className="btn" onClick={()=>setVoice(true)} disabled={!speechEngine()||importing}><Mic size={15}/>浏览器听写（可能联网）</button>}
          {available.length>0&&<button className="text-button meet-jump" onClick={()=>work.current?.scrollIntoView({block:'start'})}>核对 {available.length} 条事项<ArrowRight size={14}/></button>}
          <small>{session.text.length.toLocaleString()} / 30,000</small>
        </div>
        {active&&<small role="status">正在使用麦克风。切到后台或离开此页会停止，只保留已确认的句子。</small>}
        {!speechEngine()&&<small>浏览器听写不可用。可用上方「现场听会」本机转写，或导入文字。</small>}
        {error&&<div role="alert" className="meet-warning">{error}</div>}
        <small>可导入 UTF-8 格式的 TXT、MD、SRT、VTT。相对日期按所选会议日期推算。</small>
        <p className="meet-privacy"><LockKeyhole size={16}/>原文仅存本标签页，刷新或更换身份会清空。浏览器听写可能联网，如需离线识别请使用上方听会入口。</p>
      </section>}
      {(session.text.trim()||network)&&<div className="meet-work" ref={work}>
        <div className="meet-line meet-work-heading">
          <h2><ClipboardList size={18}/>会后核对 {!!available.length&&<span className="meet-count">{available.length} 条</span>}</h2>
          <div className="actions-row">
            {peopleInMeeting.length>1&&<NexusSelect className="meet-person" aria-label="按责任人筛选" value={byOwner}
              onChange={e=>{choosePerson(e.target.value);filter('all')}}>
              <NexusOption value="">全部责任人</NexusOption>
              {peopleInMeeting.map(name=><NexusOption key={name} value={name}>{name}</NexusOption>)}
            </NexusSelect>}
            {session.dismissed.length>0&&<button className="text-button" onClick={()=>{setShowAll(!showAll);choosePerson('');filter('all')}}>{showAll?'隐藏已搁置':'显示已搁置'}</button>}
            {(network||rows.length>0)&&<button className="text-button" disabled={!jobs&&!network} onClick={()=>void load()}><RotateCcw size={14}/>核对进度</button>}
          </div>
        </div>
        {network&&<div role="alert" className="meet-warning">{network}</div>}
        {!network&&!jobs&&!!rows.length&&<small role="status">正在核对已有职责…</small>}
        {rows.some(row=>row.ambiguous)&&<div role="alert" className="meet-warning">
          部分原话与运行中的职责无法一一对应。请恢复原话，或到<a className="text-button" href="#/live">主动调查</a>核对原职责后再跟进。
        </div>}
        {candidates.length>0&&<div className="meet-filters" role="group" aria-label="筛选会议事项">
          {(Object.keys(categories) as Category[]).map(type=>{
            const n=type==='all'?candidates.length:candidates.filter(row=>row.category===type).length
            return n||category===type?<button key={type} aria-pressed={category===type} onClick={()=>filter(type)}>{categories[type]} <span>{n}</span></button>:null
          })}
        </div>}
        {selected.length>0&&<div className="meet-picks">
          <div><strong>已选 {selected.length} 条</strong>
            <small>{otherSelected?'含筛选外 '+otherSelected+' 条。':''}按原文顺序核对，每次只带入一条。</small></div>
          <div className="actions-row">
            <button className="text-button" onClick={()=>save({selected:[]})}>取消选择</button>
            <button className="btn primary" disabled={!canOpen} onClick={()=>prepare(selected[0])}>核对已选<ArrowRight size={15}/></button>
          </div>
        </div>}
        {!session.day&&<div role="alert" className="meet-warning">请填写会议日期，再核对相对时间。</div>}
        {!visible.length&&<div className="panel meet-zero">
          <ClipboardCheck size={28}/><h3>{!session.text?'输入原文，提取会后事项':candidates.length?'当前筛选下没有事项':'暂时没有待核事项'}</h3>
          <p>{!session.text?'谁答应做什么、何时交付，以及还需确认的问题，都会按原话列在这里。':
            candidates.length?'切回全部事项查看其他发言。':'请核实原文中的发言人、动作和时间。隐含承诺可能无法识别。'}</p>
          {candidates.length?<button className="text-button" onClick={()=>filter('all')}>查看全部事项</button>:
            <small>核对原话与期限 → 确认转为草稿 → 创建职责</small>}
        </div>}
        {visible.map(row=>{
          const {item,related,running,linked,same,hidden,revised,ambiguous,canPrepare}=row
          const outcome=linked&&meetingOutcome(linked)
          const review=running&&!revised&&outcome?.state!=='closed'?meetingReview(running):undefined
          return <article key={item.id} data-selected={row.selected} data-kind={row.category} className="panel meet-card">
            <div className="meet-line">
              <label className="meet-select">
                {canPrepare&&<input type="checkbox" aria-label={'选择核对 '+item.action} checked={row.selected}
                  onChange={e=>save({selected:e.target.checked?[...session.selected,row.key]:session.selected.filter(k=>k!==row.key)})}/>}
                <span className={'tag '+(item.kind==='cancelled'?'meet-cancel':'')}>{labels[item.kind]}</span>
              </label>
              <small>{ambiguous?'原职责待核对':running?revised?'原职责仍在运行':'已建立职责':related.length?'原职责已停止':hidden?'已搁置':item.kind==='cancelled'?'仅供查阅':same?'曾转为草稿，请核对是否已保存':'待人工核对'}</small>
            </div>
            <h3>{item.action}</h3>
            <div className="meet-meta">
              <span><UserRound size={15}/>{ownerLabel(item)}</span>
              <span><Clock3 size={15}/>{linked&&!uncertain(item)&&item.kind!=='cancelled'&&(item.due||item.deadline)?'会议原约定　':''}
                {item.kind==='cancelled'?'原时间已取消':uncertain(item)?'时间待确认':item.due?.replace('T',' ')||item.deadline||'时间待确认'}</span>
            </div>
            {item.condition&&<p className="meet-condition"><strong>条件与限制　</strong>{item.condition}</p>}
            <details className="meet-evidence" open={item.quotes.length>1}>
              <summary><Quote size={14}/>{item.quotes.length>1?'原话与后续更正':'查看原话'} · {item.quotes.length} 条<ChevronDown size={14}/></summary>
              <Evidence item={item} locate={locate}/>
            </details>
            {outcome&&!revised?<div className="meet-insight">
              <strong>{outcome.state==='closed'?'已登记办结凭证':!running?'已暂停核查':
                reviewStage(running,review?.checkedAt)??(running.reviewAt&&running.reviewAt===running.reviewedAt?'已到核查时间':'待核对凭证')}</strong>
              {outcome.state==='closed'?'本人确认于 '+new Date(outcome.at).toLocaleString('zh-CN',{hour12:false})+'。凭证保存在原职责。':
                !running?'请到原职责核对后再恢复。':(running.reviewAt?'核查提醒 '+new Date(running.reviewAt).toLocaleString('zh-CN',{hour12:false})+'。':'')+'可在原职责改期或登记凭证。'}
            </div>:<div className="meet-insight"><strong>建议先做</strong>{nextCheck(uncertain(item)?{...item,owner:''}:item)}</div>}
            {review?.recovery&&<RecoveryNotice job={review.recovery}/>}
            {running&&<details className="meet-progress">
              <summary>{running.error?'上次复查遇到问题':running.status==='queued'||running.status==='running'?'管家正在复查':'查看最近复查结果'}</summary>
              <p>{running.error||running.runs[0]?.summary||'暂时没有已完成的复查。'}</p>
              {running.nextAt&&<small>下一次核查　{new Date(running.nextAt).toLocaleString('zh-CN',{hour12:false})}</small>}
            </details>}
            {revised&&<p className="meet-warning">后续原文与已保存的职责不同。请先核对原职责，确认暂停后再按新约定跟进。</p>}
            <div className="meet-line">
              <button className="text-button" onClick={()=>save({dismissed:hidden?session.dismissed.filter(v=>v!==row.key):[...session.dismissed,row.key],selected:session.selected.filter(v=>v!==row.key)})}>{hidden?'恢复显示':'暂时搁置'}</button>
              {linked&&<div className="actions-row">
                <a className="text-button" href={'#/live?job='+encodeURIComponent(linked.id)}>查看职责</a>
                {canReview&&outcome&&<button className="text-button" onClick={()=>showProgress(linked.id)}>核对接单进度</button>}
                {running&&<button className="btn" onClick={()=>setPause(running)}><Pause size={14}/>暂停原职责</button>}
              </div>}
              {canPrepare&&<button className={selected.length?'btn':'btn primary'} disabled={!canOpen}
                onClick={()=>prepare(row)}>核对并跟进<ArrowRight size={15}/></button>}
            </div>
          </article>
        })}
      </div>}
    </div>}
    {evidence&&<Overlay title="选择要跟进的原话" close={()=>chooseQuote(undefined)}>
      <p>这条纪要引用了多句话。请选择其中一条，核对后再交给管家。</p>
      <div className="mm-library">{evidence.map(q=><button key={q.id} className="mm-saved" onClick={()=>{
        chooseQuote(undefined);followLine({kind:'open',text:q.text,refs:[q.line],fragmentIds:q.id?[q.id]:[]})
      }}><Quote size={15}/><span>{q.text}<small>第 {q.line} 行　{q.speaker||'发言人待确认'}</small></span><ArrowRight size={15}/></button>)}</div>
    </Overlay>}
    {edit&&<Editor item={edit} meeting={session} sessionRev={sessionRev} close={()=>setEdit(undefined)} proceed={proceed} inline={!!inline}
      reviewHint={staleEdit?<p className="meet-warning" role="alert">这条原话或对应职责已变更。请返回会后核对区查看最新进度。</p>:reviewHint}/>}
    {pause&&<Confirm title="暂停原职责？" copy={'将停止后续复查，保留已有资料和历史。原职责为「'+pause.goal+'」。'} ok="确认暂停" close={()=>setPause(undefined)}
      onConfirm={()=>{setPause(undefined);void load(pause)}}/>}
    {reset&&<Overlay title="新建会后记录" close={()=>setReset(false)}>
      <div className="meet-edit">
        {session.text.trim()&&<p>保留本场后，可{inline?'从「其他记录」':''}切回这 {session.text.length.toLocaleString()} 字原文、纪要补充和勾选项。只在本标签页暂存，刷新或切换身份会清空。</p>}
        {active&&<p className="meet-warning">新建会停止浏览器听写，只保留已定稿的句子。</p>}
        <small>清空会丢弃当前原文和未保存的修改。会议室的字幕接收、已存纪要和已有职责不受影响。</small>
        <div className="actions-row end">
          <button className="btn" onClick={()=>setReset(false)}>取消</button>
          <button className="btn meet-discard" onClick={()=>startNew(false)}>清空并开始</button>
          {!!session.text.trim()&&<button className="btn primary" onClick={()=>startNew(true)}>保留本场并新建</button>}
        </div>
      </div>
    </Overlay>}
    {subtitles&&<MeetingSubtitlePreview draft={subtitles} close={()=>preview(undefined)} apply={appendSubtitles}/>}
    {progress!==undefined&&canReview&&<MeetingProgress sessionRev={sessionRev} job={progress} close={()=>{showProgress(undefined);void load()}}/>}
    {voice&&<Overlay title="使用浏览器听写" close={()=>setVoice(false)}>
      <div className="meet-edit">
        <p>将使用本机麦克风进行中文听写。浏览器可能把音频发送给其语音识别服务商处理，无法保证离线。请先取得所有参会者的同意，并确认符合单位的资料规定。</p>
        <p>管家仅接收转写文字，不能自动辨认身份。请补上发言人姓名。你可以随时停止。</p>
        <button className="btn primary" onClick={listen}><Check size={15}/>已获许可并同意，开始听写</button>
      </div>
    </Overlay>}
  </div>
}
