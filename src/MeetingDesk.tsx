import {useEffect,useMemo,useRef,useState} from 'react'
import {ArrowRight,Check,ClipboardList,Clock3,FileUp,LockKeyhole,Mic,Pause,Plus,Quote,RotateCcw,Square,UserRound} from 'lucide-react'
import {people,type Actor} from '../shared/flows.ts'
import type {LiveJob,LiveState} from '../shared/live.ts'
import {identify,localDate,meetingDraft,nextCheck,transcriptLimit,type MeetingItem} from '../shared/meeting-desk.ts'
import {Confirm,Overlay} from './ui.tsx'
import {MeetingRoom} from './MeetingRoom.tsx'
import './meeting-desk.css'

type Props={actor:Actor;sessionRev:number;onDraft:(goal:string,notes:string,reviewAt?:string)=>void}
type Session={key:string;id:string;day:string;text:string;dismissed:string[];drafts:Record<string,MeetingItem>}
// Keep unfinished items only for this tab and identity, without writing the
// transcript to browser storage or to the server on every interim utterance.
let memory:Session|undefined
const empty=(key:string):Session=>({key,id:crypto.randomUUID(),day:localDate(),text:'',dismissed:[],drafts:{}})
const token=(i:MeetingItem)=>JSON.stringify(i.quotes)
const labels={commitment:'承诺',question:'待核问题',change:'变更待核实',cancelled:'已取消',revised:'已更正'}
type Speech={
  lang:string;continuous:boolean;interimResults:boolean;start:()=>void;abort:()=>void
  onresult:(e:{resultIndex:number;results:ArrayLike<{isFinal:boolean;0:{transcript:string}}>})=>void
  onerror:(e:{error:string})=>void; onend:()=>void
}
type Recognizer=new()=>Speech
function speechEngine(){
  const w=window as Window&{SpeechRecognition?:Recognizer;webkitSpeechRecognition?:Recognizer}
  return w.SpeechRecognition??w.webkitSpeechRecognition
}
function Evidence({item}:{item:MeetingItem}){
  return <div className="meet-proof">
    {item.quotes.map((q,i)=><blockquote key={i}>
      <small>第 {q.line} 行 {q.time}　{q.speaker||'未标注发言人'}{i>0?' · 后续发言':''}</small>
      <div>{q.text}</div>
    </blockquote>)}
  </div>
}
function Editor({item,meeting,close,proceed}:{item:MeetingItem;meeting:Session;close:()=>void;proceed:(v:MeetingItem)=>void}){
  const [draft,setDraft]=useState(item)
  const [allowed,setAllowed]=useState(false)
  const check=meetingDraft(draft,meeting.id,meeting.day)
  const valid=draft.owner.trim()&&draft.action.trim()&&check.goal.length<=300&&check.notes.length<=30000
  return <Overlay title="核对跟进内容" sub="仅交给当前身份的管家" close={close} wide>
    <div className="meet-edit">
      <Evidence item={item}/>
      {['question','change'].includes(item.kind)&&<p className="meet-warning">未识别到确定承诺。请先核实发言人、变更范围和时间，或仅创建求证事项。</p>}
      <label>跟进事项<textarea rows={2} value={draft.action} onChange={e=>setDraft({...draft,action:e.target.value})}/></label>
      <div className="meet-pair">
        <label>责任人<input type="text" value={draft.owner} maxLength={46} placeholder="请核实后填写" onChange={e=>setDraft({...draft,owner:e.target.value})}/></label>
        <label>提醒核查时间（本机时间）<input type="datetime-local" value={draft.due} onChange={e=>setDraft({...draft,due:e.target.value})}/></label>
      </div>
      <label>前置条件和限制<input type="text" value={draft.condition} placeholder="无条件可留空" onChange={e=>setDraft({...draft,condition:e.target.value})}/></label>
      <div className="meet-insight"><strong>建议先做</strong>{nextCheck(draft)}</div>
      {check.goal.length>300&&<p role="alert" className="meet-warning">请简化事项或条件，超出职责长度 {check.goal.length-300} 字。</p>}
      {check.notes.length>30000&&<p role="alert" className="meet-warning">原文过长，请先缩短会议输入。</p>}
      <label className="meet-allow"><input type="checkbox" checked={allowed} onChange={e=>setAllowed(e.target.checked)}/>
        我有权将这条发言及其更正用于个人跟进。只带入上面的原文、核对信息和建议，不通知他人。</label>
      <div className="meet-line">
        <small>下一页点击「开始调查」后才生效。</small>
        <button className="btn primary" disabled={!allowed||!valid} onClick={()=>proceed(draft)}>继续到职责草稿<ArrowRight size={15}/></button>
      </div>
    </div>
  </Overlay>
}

export function MeetingDesk(props:Props){
  return <Desk key={props.actor+'-'+props.sessionRev} {...props}/>
}
function Desk({actor,sessionRev,onDraft}:Props){
  const key=actor+'-'+sessionRev
  const [session,setSession]=useState(()=>memory?.key===key?memory:empty(key))
  const [edit,setEdit]=useState<MeetingItem>()
  const [reset,setReset]=useState(false)
  const [voice,setVoice]=useState(false)
  const [active,setActive]=useState(false)
  const [partial,setPartial]=useState('')
  const [error,setError]=useState('')
  const [network,setNetwork]=useState('')
  const [jobs,setJobs]=useState<LiveJob[]>()
  const [pause,setPause]=useState<LiveJob>()
  const [showAll,setShowAll]=useState(false)
  const [importing,setImporting]=useState(false)
  const speech=useRef<Speech|undefined>(undefined)
  const picker=useRef<HTMLInputElement>(null)
  const stored=useRef(session)
  const revision=useRef(0)
  function save(change:Partial<Session>){
    const next={...stored.current,...change}
    memory=stored.current=next
    setSession(next)
  }
  function stop(){
    const current=speech.current
    speech.current=undefined
    try{current?.abort()}catch{/* The browser can already have stopped recognition. */}
    setActive(false);setPartial('')
  }
  function append(value:string){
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
    const ticket=++revision.current
    try{
      const res=await fetch('/v1/live',{
        method:target?'POST':'GET',cache:'no-store',
        headers:{'x-session-revision':String(sessionRev),...(target?{'content-type':'application/json'}:{})},
        body:target?JSON.stringify({op:'pause',id:target.id,rev:target.rev}):undefined,
      })
      if(!res.ok)throw Error()
      const result:LiveState=await res.json()
      if(revision.current!==ticket)return
      const prefix='会议跟进 '+stored.current.id+'/'
      setJobs(result.jobs.filter(j=>j.notes.includes(prefix)))
      setNetwork('')
    }catch{
      if(revision.current===ticket){
        setJobs(undefined)
        setNetwork(target?'职责状态可能已变，未确认是否暂停。请点「核对进度」后再操作。':'暂时无法核对已建立的职责，请检查本机服务并重试。')
      }
    }
  }
  useEffect(()=>{
    memory=stored.current
    void load()
    const hide=()=>{if(document.hidden)stop()}
    document.addEventListener('visibilitychange',hide)
    window.addEventListener('pagehide',stop)
    return ()=>{
      revision.current++
      document.removeEventListener('visibilitychange',hide)
      window.removeEventListener('pagehide',stop)
      stop()
    }
  },[])
  async function importText(file:File){
    setImporting(true);setError('')
    const id=session.id
    try{
      if(file.size>120004)throw Error()
      const data=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer()).replace(/\r\n?/g,'\n')
      if(!data.trim()||data.includes('\0'))throw Error()
      if(stored.current.id===id&&memory?.id===id)append(data)
    }catch{setError('请导入 UTF-8 编码的非空文本或字幕，最多 30,000 字符。')}
    finally{setImporting(false)}
  }
  function listen(){
    const Engine=speechEngine()
    if(!Engine||speech.current)return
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
  const items=useMemo(()=>identify(session.text,session.day),[session.text,session.day])
  const visible=items.filter(i=>showAll||!session.dismissed.includes(token(i)))
  function proceed(item:MeetingItem){
    stop()
    save({drafts:{...session.drafts,[item.id]:item}})
    const draft=meetingDraft(item,session.id,session.day)
    onDraft(draft.goal,draft.notes,draft.reviewAt)
  }
  return <div className="meet-desk">
    <div className="page-header">
      <div className="meet-line"><h1>会议跟进</h1><span className="tag">{people[actor][0]}</span></div>
      <button className="btn" onClick={()=>setReset(true)} disabled={importing}><Plus size={15}/>新会议</button>
    </div>
    <MeetingRoom name={people[actor][0]} sessionRev={sessionRev} onDraft={onDraft} review={text=>{if(append(text))picker.current?.closest('section')?.scrollIntoView({block:'start'})}}/>
    <div className="meet-grid">
      <section className="panel meet-source">
        <div className="meet-line"><h2><Quote size={17}/>会议原文</h2>
          <input type="file" hidden ref={picker} aria-label="选择字幕或会议文本" accept=".srt,.vtt,.txt,.md" onChange={e=>{
            const file=e.target.files?.[0]
            e.target.value=''
            if(file)void importText(file)
          }}/>
          <button className="text-button" disabled={importing||active} onClick={()=>picker.current?.click()}><FileUp size={15}/>追加文本或字幕</button>
        </div>
        <label className="meet-line">会议日期<input type="date" value={session.day} disabled={active} onChange={e=>save({day:e.target.value,drafts:{}})}/></label>
        <textarea className="meet-transcript" aria-label="会议原文" spellCheck={false} autoComplete="off"
          placeholder={'粘贴会议转写，或逐行记下发言。建议标注发言人。\n\n姓名：发言内容'}
          value={session.text} disabled={importing}
          onChange={e=>{
            if(e.target.value.length>transcriptLimit)return setError('最多 30,000 字符，超长内容未写入。')
            setError('');save({text:e.target.value})
          }}/>
        {partial&&<p className="meet-interim">听写中　{partial}</p>}
        <div className="meet-line">
          {active?<button className="btn meet-stop" onClick={stop}><Square size={14}/>停止听写</button>:
            <button className="btn" onClick={()=>setVoice(true)} disabled={!speechEngine()||importing}><Mic size={15}/>麦克风听写</button>}
          <small>{session.text.length.toLocaleString()} / 30,000</small>
        </div>
        {active&&<small role="status">正在使用麦克风。切到后台或离开此页会停止，只保留已确认的句子。</small>}
        {!speechEngine()&&<small>当前浏览器不支持语音识别。可输入文字或导入字幕。</small>}
        {error&&<div role="alert" className="meet-warning">{error}</div>}
        <small>支持 UTF-8 的 TXT、MD、SRT 和 VTT。按会议日期推算相对时间，请核实发言人和期限。</small>
        <p className="meet-privacy"><LockKeyhole size={16}/>只导入你获准处理的内容。原文在当前标签页临时保留，刷新会清空。管家不会自动派单、发言或联系参会人。</p>
      </section>
      <div className="meet-work">
        <div className="meet-line">
          <h2><ClipboardList size={18}/>待核事项　{visible.length}</h2>
          <div className="actions-row">
            {session.dismissed.length>0&&<button className="text-button" onClick={()=>setShowAll(!showAll)}>{showAll?'隐藏已搁置':'显示已搁置'}</button>}
            <button className="text-button" onClick={()=>void load()}><RotateCcw size={14}/>核对进度</button>
          </div>
        </div>
        {network&&<div role="alert" className="meet-warning">{network}</div>}
        {!visible.length&&<div className="panel meet-zero">
          <ClipboardList size={28}/><h3>{!session.text?'开会时就能跟进':'暂时没有待核事项'}</h3>
          <p>管家从原话中找出谁答应了什么、何时交付、还在等什么。出现改期或取消时，保留前后发言供你核对。</p>
          <small>仅按文本线索识别，可能漏掉隐含承诺。请补充明确的责任人和动作。</small>
        </div>}
        {visible.map(item=>{
          const marker='会议跟进 '+session.id+'/'+item.id
          const related=jobs?.filter(j=>j.notes.split('\n')[0]===marker)
          const running=related?.find(j=>j.status!=='paused'&&j.status!=='revoked')
          const old=session.drafts[item.id]
          const same=old&&token(old)===token(item)
          const hidden=session.dismissed.includes(token(item))
          const revised=running&&(!running.notes.includes('会议日期　'+session.day)||
            item.quotes.some(q=>!running.notes.includes('　'+(q.speaker||'未标注发言人')+'　'+q.text)))
          const canPrepare=!hidden&&!running&&item.kind!=='cancelled'
          return <article key={item.id} className="panel meet-card">
            <div className="meet-line">
              <span className={'tag '+(item.kind==='cancelled'?'meet-cancel':'')}>{labels[item.kind]}</span>
              <small>{running?revised?'原职责仍在运行':'已建立职责':related?.length?'原职责已停止':same?'曾转为草稿，请核对是否已保存':'待人工核对'}</small>
            </div>
            <h3>{item.action}</h3>
            <div className="meet-meta">
              <span><UserRound size={15}/>{item.owner||'责任人待确认'}</span>
              <span><Clock3 size={15}/>{item.kind==='cancelled'?'原时间已取消':item.due?.replace('T',' ')||item.deadline||'时间待确认'}</span>
            </div>
            {item.condition&&<p><strong>条件与限制　</strong>{item.condition}</p>}
            <Evidence item={item}/>
            <div className="meet-insight"><strong>建议先做</strong>{nextCheck(item)}</div>
            {running&&<details className="meet-progress">
              <summary>{running.error?'上次复查遇到问题':running.status==='queued'||running.status==='running'?'管家正在复查':'查看最近复查结果'}</summary>
              <p>{running.error||running.runs[0]?.summary||'暂时没有已完成的复查。'}</p>
              {running.nextAt&&<small>下一次核查　{new Date(running.nextAt).toLocaleString('zh-CN',{hour12:false})}</small>}
            </details>}
            {revised&&<p className="meet-warning">后续原文与已保存的职责不同。请先核对原职责，确认暂停后再按新约定跟进。</p>}
            <div className="meet-line">
              <button className="text-button" onClick={()=>save({dismissed:hidden?session.dismissed.filter(v=>v!==token(item)):[...session.dismissed,token(item)]})}>{hidden?'恢复显示':'暂时搁置'}</button>
              {running&&<div className="actions-row">
                <a className="text-button" href={'#/live?job='+encodeURIComponent(running.id)}>查看职责</a>
                <button className="btn" onClick={()=>setPause(running)}><Pause size={14}/>暂停原职责</button>
              </div>}
              {canPrepare&&<button className="btn primary" disabled={!jobs||!session.day||importing}
                onClick={()=>{stop();setEdit(same?old:item)}}>核对并跟进<ArrowRight size={15}/></button>}
            </div>
          </article>
        })}
      </div>
    </div>
    {edit&&<Editor item={edit} meeting={session} close={()=>setEdit(undefined)} proceed={proceed}/>}
    {pause&&<Confirm title="暂停原职责？" copy={'将停止后续复查，保留已有资料和历史。原职责为「'+pause.goal+'」。'} ok="确认暂停" close={()=>setPause(undefined)}
      onConfirm={()=>{setPause(undefined);void load(pause)}}/>}
    {reset&&<Confirm title="开始新会议？" copy="当前转写和未处理事项将清空，已建立的职责仍在主动管家中继续跟进。" ok="清空并开始" close={()=>setReset(false)}
      onConfirm={()=>{stop();save(empty(key));setReset(false);setError('');setShowAll(false);void load()}}/>}
    {voice&&<Overlay title="使用浏览器听写" close={()=>setVoice(false)}>
      <div className="meet-edit">
        <p>将使用本机麦克风进行中文听写。浏览器可能把音频发送给其语音识别服务商处理，无法保证离线。请先取得所有参会者的同意，并确认符合单位的资料规定。</p>
        <p>管家仅接收转写文字，不能自动辨认身份。请补上发言人姓名。你可以随时停止。</p>
        <button className="btn primary" onClick={listen}><Check size={15}/>已获许可并同意，开始听写</button>
      </div>
    </Overlay>}
  </div>
}
