import {useEffect,useRef,useState} from 'react'
import {ArrowUpRight,Check,ChevronDown,Radio,ShieldCheck} from 'lucide-react'
import type {LiveState,LiveJob} from '../shared/live.ts'
import {roomLimits,wall,type RoomCommand,type RoomNote,type RoomResponse,type RoomView} from '../shared/meeting-room.ts'
import {MeetingGuests,useMeetingGuests} from './MeetingGuests.tsx'
import {ownLocalJob} from '../shared/meeting-guests.ts'

type Props={sessionRev:number;name:string;review:(t:string)=>void;onDraft:(goal:string,notes:string,reviewAt?:string)=>void}
const labels:Record<RoomNote['state'],string>={
  uncertain:'需要确认',created:'已安排',suggested:'可跟进',conflict:'安排冲突',changed:'已改期',paused:'已暂停',
  linked:'已关联',recheck:'已安排复查',blocked:'暂不执行'
}
async function request<T>(rev:number,path:string,body?:RoomCommand):Promise<T>{
  const r=await fetch('/v1/'+path,{method:body?'POST':'GET',cache:'no-store',
    headers:{'x-session-revision':String(rev),...(body?{'content-type':'application/json'}:{})},
    body:body?JSON.stringify(body):undefined})
  const data=await r.json()
  if(!r.ok)throw Error(data.message||'身份或会议状态已改变，请刷新。')
  return data
}
function Event({note,review}:{note:RoomNote;review:Props['review']}){
  const {owner,subject,quote,due,jobId,state}=note
  return <article className="mr-note" data-state={state}>
    <div className="meet-line">
      <strong>{owner||'未标注'}{subject?' · '+subject:''}</strong><b>{labels[state]}</b>
    </div>
    {quote&&<p>“{quote}”</p>}
    <small>{note.detail}</small>
    {due&&<div>核查时间　{wall(due)}</div>}
    {jobId&&<a className="text-button" href={'#/live?job='+jobId}>核对职责进度 <ArrowUpRight size={14}/></a>}
    {!jobId&&quote&&<button className="text-button" onClick={()=>review((owner?owner+'：':'')+quote)}>放到下方逐条核对</button>}
  </article>
}

export function MeetingRoom({name,sessionRev,review,onDraft}:Props){
  const [room,setRoom]=useState<RoomView>()
  const guests=useMeetingGuests(sessionRev,room)
  const [share,setShare]=useState(false)
  const [open,setOpen]=useState(false)
  const [consent,setConsent]=useState(false)
  const [auto,setAuto]=useState(false)
  const [jobs,setJobs]=useState<LiveJob[]>([])
  const [choice,setChoice]=useState('')
  const [alias,setAlias]=useState('')
  const [read,setRead]=useState(false)
  const [busy,setBusy]=useState(false)
  const [text,setText]=useState('')
  const [ticket,setTicket]=useState('')
  const [message,setMessage]=useState('')
  const [error,setError]=useState('')
  const [all,setAll]=useState(false)
  const [closing,setClosing]=useState(false)
  const event=useRef(crypto.randomUUID())
  const seq=useRef(0)
  const active=room?.state==='listening'
  const selected=jobs.find(j=>j.id===choice)
  const ready=consent&&!busy&&(!choice||!!selected&&alias.trim().length>=2)
  async function refresh(cmd?:RoomCommand){
    const current=++seq.current
    if(cmd){setBusy(true);setError('')}
    try{
      const state=await request<RoomResponse>(sessionRev,'meetings',cmd)
      if(current!==seq.current)return
      setRoom(state.room)
      if(state.room?.state==='listening'&&!room)setOpen(true)
      if(state.room?.rev!==room?.rev||state.room?.id!==room?.id)setTicket('')
      if(state.ticket)setTicket(state.ticket)
      if(cmd?.op==='caption'){
        event.current=crypto.randomUUID()
        setText('')
        setMessage('已处理这段字幕。只列出识别到的事项。')
      }
      if(cmd?.op==='invite'||cmd?.op==='end'||cmd?.op==='revoke'){
        setClosing(false);setConsent(false);setAuto(false);setChoice('');setRead(false);setAlias('');setShare(false)
        setText('');setMessage('');setAll(false)
      }
    }catch(e){
      if(current===seq.current)setError(e instanceof Error?e.message:'暂时无法读取会议状态。')
    }finally{if(cmd)setBusy(false)}
  }
  useEffect(()=>{
    void refresh()
    return ()=>{seq.current++}
  },[])
  useEffect(()=>{
    if(!active||busy)return
    const timer=setInterval(()=>{if(!document.hidden)void refresh()},3500)
    return ()=>clearInterval(timer)
  },[active,busy,room?.rev])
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
    void refresh({op:'invite',grant:{consent:true,auto,link,share:share&&guests.view?.enabled?true:undefined}})
  }
  const send=(op:'issue'|'disconnect'|'end'|'revoke')=>room&&void refresh({op,id:room.id,rev:room.rev})
  function append(){
    if(!room||busy||!text.trim())return
    void refresh({op:'caption',id:room.id,rev:room.rev,eventId:event.current,text})
  }
  return <><section className="panel mr" aria-label="进行中的会议">
    <div className="meet-line">
      <h2><Radio size={18}/>{active?'管家在场 · '+name:'邀请管家参加会议'}</h2>
      <button className="btn" aria-expanded={open} onClick={()=>setOpen(!open)}>
        {open?'收起':active?'查看进展':'设置邀请'} <ChevronDown size={15}/>
      </button>
    </div>
    {!open&&<small>{active?'本场已收到 '+room.batches+' 段字幕，建立 '+room.created+' 项核查提醒。':'在会议中陆续接收字幕。可单独授权定时核查、识别改期和复查本机资料。'}</small>}
    {open&&!active&&<>
      {room&&<div className="meet-insight">
        {room.state==='ended'?'已结束字幕接收，已建立的职责继续运行。':'会议授权已撤回。请核对是否有被手工修改、需要单独处理的职责。'}
        {room.state==='ended'&&room.created>0&&<button className="text-button" onClick={()=>setClosing(true)}>暂停本场自动提醒</button>}
      </div>}
      {!!room?.notes.length&&room.notes.map(n=><Event key={n.id} note={n} review={review}/>)}
      <div className="mr-grid">
        <div className="mr-options">
          <strong>本岗位 · {name}</strong>
          <p>接收定稿字幕，无需开麦。临时会议最多 {roomLimits.hours} 小时，服务重启后失效。只保留最近 {roomLimits.items} 条候选供本机核对。</p>
          <label className="mr-check"><input type="checkbox" checked={auto} onChange={e=>setAuto(e.target.checked)}/>
            <span>允许为明确承诺建立本机核查提醒
              <small>只保存责任人、时间和相关原句，最多 {roomLimits.jobs} 项。同一发言人明确改期或取消时可调整提醒。条件句和外部操作留给我确认。</small>
            </span></label>
          {guests.view?.enabled&&<label className="mr-check"><input type="checkbox" checked={share} onChange={e=>setShare(e.target.checked)}/>
            <span>允许本场按选段邀请其他岗位管家
              <small>仅在内存保留最近 24 句可选原话。选定岗位、核对原话并确认后才能发出邀请，对方同意后才能阅读。</small>
            </span></label>}
        </div>
        <div className="mr-options">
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
            <span>明确说资料已更新时，允许本场自动复查一次</span></label></>:<small>只显示已启用且没有任何联网设置的本机职责。不会自动发邮件、提交或改写源文件。</small>}
        </div>
      </div>
      <div className="meet-line">
        <label className="mr-check"><input type="checkbox" checked={consent} onChange={e=>setConsent(e.target.checked)}/>
          我已获准将本场定稿字幕交给当前岗位管家临时处理</label>
        <button className="btn primary" disabled={!ready} onClick={invite}><ShieldCheck size={16}/>邀请入会</button>
      </div>
    </>}
    {active&&open&&<>
      <div className="mr-progress">
        <span>已收 {room.batches} 段 · {room.characters.toLocaleString()} 字</span>
        <span>{room.auto?'已建 '+room.created+' 项提醒':'仅建议'}</span>
        <span>北京时间 {wall(room.expires)} 到期</span>
      </div>
      {room.share&&<small>结束或撤销本场会立即停止其他岗位对选段的后续读取，不影响对方已独立确认的跟进。</small>}
      <div className="mr-grid">
        <div className="mr-options">
          <label>追加定稿字幕
            <textarea aria-label="追加定稿字幕" rows={5} maxLength={roomLimits.batch} value={text} disabled={busy}
              placeholder="按「发言人：原话」分行，日期和时间按北京时间识别。"
              onChange={e=>{event.current=crypto.randomUUID();setText(e.target.value);setMessage('')}}/>
          </label>
          <div className="meet-line">
            <small>每段最多 {roomLimits.batch} 字，本场共 50 万字。</small>
            <button className="btn primary" disabled={busy||!text.trim()} onClick={append}>送入本场</button>
          </div>
          {!!message&&<small role="status"><Check size={13}/> {message}</small>}
          {room.link&&<p>已关联「{room.link.alias}」 · {room.checked?'复查已使用':room.link.recheck?'可自动复查一次':'仅关联'}</p>}
          <details>
            <summary>接入本机字幕流</summary>
            <p>限当前登录会话通过同源接口推送定稿字幕。每次许可只能使用一次，2 分钟后失效。未连接第三方会议服务。</p>
            <button className="text-button" disabled={busy} onClick={()=>send('issue')}>生成一次性字幕许可</button>
            <button className="text-button" disabled={busy} onClick={()=>send('disconnect')}>断开字幕流</button>
            {ticket&&<><small>仅交给本机可信接入程序，调用约定见 docs/meeting-room.md。</small>
              <textarea readOnly aria-label="本机字幕接入参数" rows={4} value={JSON.stringify({id:room.id,rev:room.rev,sessionRev,ticket})}/></>}
          </details>
          <div className="actions-row">
            <button className="btn" disabled={busy} onClick={()=>send('end')}>结束接收，保留提醒</button>
            <button className="text-button" disabled={busy} onClick={()=>setClosing(true)}>撤销会议授权</button>
          </div>
        </div>
        <div className="mr-notes">
          <div className="meet-line"><strong>会议中发现的事项</strong>
            <button className="text-button" disabled={busy} onClick={()=>void refresh()}>刷新进度</button></div>
          {!room.notes.length&&<small>原话里的明确核查、改期、取消与冲突会依次出现在这里。不会将会议发言视为完成凭证。</small>}
          {room.notes.slice(0,all?undefined:4).map(n=><Event key={n.id} note={n} review={review}/>)}
          {room.notes.length>4&&<button className="text-button" onClick={()=>setAll(!all)}>{all?'收起早前记录':'查看更早记录'}</button>}
        </div>
      </div>
    </>}
    {closing&&<div className="meet-warning">停止接收字幕并尝试暂停本场自动建立的提醒。手工更改的职责及之前关联的职责保持原状。
      <div className="actions-row">
        <button className="btn" onClick={()=>setClosing(false)}>返回本场</button>
        <button className="btn" disabled={busy} onClick={()=>send('revoke')}>确认撤销并暂停提醒</button>
      </div>
    </div>}
    {error&&<p role="alert" className="meet-warning">{error}</p>}
  </section>
    <MeetingGuests state={guests} sessionRev={sessionRev} onDraft={onDraft}/>
  </>
}
