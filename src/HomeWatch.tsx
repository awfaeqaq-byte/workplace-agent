import {onTaskChange} from './runtime-changes.ts'
import {RecoveryNotice} from './RecoveryNotice.tsx'
import {useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react'
import {Clock3,LoaderCircle,Pause,Play,RefreshCw} from 'lucide-react'
import type {Actor} from '../shared/flows.ts'
import type {LiveCommand,LiveInput,LiveJob,LiveRun} from '../shared/live.ts'
import {calendarLabel,isCalendarSchedule} from '../shared/live-calendar.ts'
import {JobForm} from './Live.tsx'
import {ResearchPanel} from './ResearchPanel.tsx'
import {isWatchSuggestion} from '../shared/desktop-choice.ts'
import {meetingOutcome} from '../shared/meeting-minutes.ts'
import {watchDraft,watchPlan} from './watch-intent.ts'
import {workspaceOwner} from './workspace-intent.ts'
import {productionSample} from './workspace-samples.ts'
import {request} from './live-request.ts'
import {badgeChanged} from './live-badges.ts'
import './home-watch.css'

type Props={
  actor:Actor;sessionRev:number;goal:string;minutes?:number;jobId?:string;suggestedUrl?:string
  meeting?:{notes:string;reviewAt?:string}
  onClose:()=>void;onUpdate:()=>void;onAsk:(text:string)=>void
}
type Action='pause'|'resume'|'run'
const phases={queued:'已排队',running:'正在调查',active:'跟进中',failed:'调查失败',paused:'已暂停',revoked:'已撤权'}
const stamp=(at:string)=>new Date(at).toLocaleString('zh-CN',{dateStyle:'short',timeStyle:'short',hour12:false})
const interval=(n:number)=>n===60?'每小时':n===1440?'每天':n===10080?'每周':'每 '+n+' 分钟'
function webUrl(raw:string){
  if(!URL.canParse(raw))return false
  const url=new URL(raw)
  return ['http:','https:'].includes(url.protocol)&&!url.username&&!url.password
}

// A follow-up from a meeting retains its original wording and consent.
// It cannot silently acquire web or workspace access from the general editor.
type MeetingProps=Pick<Props,'goal'|'onClose'>&{
  meeting:NonNullable<Props['meeting']>;busy:boolean;start:(input:LiveInput)=>void
}
function MeetingWatch({goal,meeting,busy,start,onClose}:MeetingProps){
  const possible=goal.trim().length>=2&&!!meeting.notes.trim()
  return <form className="hw-form" onSubmit={event=>{
    event.preventDefault()
    if(!busy&&possible)start({goal,notes:meeting.notes,reviewAt:meeting.reviewAt,urls:[],query:'',everyMinutes:60})
  }}>
    <fieldset disabled={busy}>
      <strong>{goal}</strong>
      <details><summary>核对会议原话</summary><blockquote>{meeting.notes.split('\n').slice(1).join('\n')}</blockquote></details>
      <small>只在本岗每小时核对一次，不联网或通知他人。{meeting.reviewAt?'核查提醒 '+stamp(meeting.reviewAt):''}</small>
      <div className="actions-row">
        <button className="btn primary" type="submit" disabled={!possible}>
          {busy&&<LoaderCircle size={15} className="spin"/>}{busy?'正在核对登记…':'确认开始跟进'}</button>
        <button className="btn ghost" type="button" onClick={onClose}>取消</button>
      </div>
    </fieldset>
  </form>
}

function Lines({items}:{items:string[]}){
  return items.length?<ul>{items.map((text,i)=><li key={i}>{text}</li>)}</ul>:null
}

function WatchReport({run,current}:{run:LiveRun;current:boolean}){
  const review=run.discovery?.equipmentReview
  const focus=review?.items.find(i=>i.id===review.focusId)
  const costs=focus?.economics??run.discovery?.economics
  const signals=run.discovery?.signals.filter(s=>s.state!=='missing'&&(!focus||s.group===focus.group)).slice(0,3)
  const number=(value:number)=>value.toLocaleString('zh-CN',{maximumSignificantDigits:8})
  return <div className="hw-report">
    <small>{current?'本次结论':'上次完成的调查'} · {stamp(run.at)}</small>
    <p>{run.summary}</p>
    {run.research&&<ResearchPanel data={run.research}/>}
    {!!signals?.length&&<table aria-label="调查指标变化">
      <thead><tr><th>指标</th><th>历史参照</th><th>本次</th></tr></thead>
      <tbody>{signals.map((s,i)=><tr key={i}>
        <th scope="row">{s.group&&s.group+' · '}{s.field}</th>
        <td>{number(s.baseline)}{s.unit}</td><td>{number(s.value)}{s.unit}</td>
      </tr>)}</tbody>
    </table>}
    {costs&&review?.costReview!==false&&<>
      {(focus?.quoteState==='conditional'||costs.quoteChecks?.some(c=>c.state==='used'&&!c.validTo))&&
        <p className="hw-warning">报价缺少有效期，请在采购前重新核实。</p>}
      {!run.summary.includes(costs.conclusion)&&<p>{costs.conclusion}</p>}
      {focus?.action&&<p>{focus.action}</p>}
    </>}
    {!!run.warnings.length&&<div className="hw-warning"><Lines items={run.warnings}/></div>}
    {!!run.changes.length&&<div><strong>较上次变化</strong><Lines items={run.changes}/></div>}
    <details>
      <summary>查看依据{run.evidence.length?'（'+run.evidence.length+'）':''}</summary>
      <Lines items={run.findings}/>
      {costs&&review?.costReview!==false&&!!(costs.workings.length||costs.missing.length)&&
        <details><summary>查看成本试算与缺失项</summary><Lines items={[...costs.workings,...costs.missing]}/></details>}
      {run.evidence.map((item,i)=><div className="hw-source" key={i}>
        <strong>{item.title||'资料 '+(i+1)}</strong>
        {webUrl(item.url)&&<a href={item.url} target="_blank" rel="noreferrer">{item.url}</a>}
        <blockquote>{item.excerpt||'没有可展示的文本摘录。'}</blockquote>
      </div>)}
      {!run.evidence.length&&!run.findings.length&&<small>本轮暂无可查阅的原始记录。</small>}
      {!!run.next.length&&<><strong>建议核查</strong><Lines items={run.next}/></>}
    </details>
  </div>
}

function WatchResult({job,busy,act,onAsk}:{job:LiveJob;busy:boolean;act:(op:Action)=>void;onAsk:Props['onAsk']}){
  if(job.status==='revoked')return <p role="status">这项跟进已撤回，已隐藏原内容。</p>
  const href='#/live?job='+encodeURIComponent(job.id)
  if(job.bindingLost)return <div className="hw-warning" role="status">
    文件授权失效，跟进已暂停。<a className="text-button" href={href}>去原职责重新选择文件</a>
  </div>
  const run=job.runs[0]
  const outcome=meetingOutcome(job)
  // Closing a meeting duty pauses the scheduler. Never interpret that
  // pause as permission to resume, or repeat the last pre-closure report.
  if(outcome?.state==='closed'){
    const recorded=job.book?.cases.some(c=>c.origin===run.signal&&c.state==='closed'&&c.receipt?.trim())
    return <>
      <strong>{job.goal}</strong>
      <div className="hw-time" role="status">
        <strong>{recorded?'已登记办结凭证':'办结凭证待核对'}</strong> · {stamp(outcome.at)}
      </div>
      <a className="text-button" href={href}>查看原职责的办结记录</a>
    </>
  }
  const working=job.status==='queued'||job.status==='running'
  const paused=job.status==='paused'
  const schedule=job.calendar&&isCalendarSchedule(job.calendar)?calendarLabel(job.calendar):interval(job.everyMinutes)
  return <>
    <strong>{job.goal}</strong>
    <div className="hw-time" role="status">
      {working?<LoaderCircle size={15} className="spin"/>:<Clock3 size={15}/>}
      {phases[job.status]} · {schedule}{!working&&job.nextAt&&' · 下次复查 '+stamp(job.nextAt)}
    </div>
    <RecoveryNotice job={job}/>
    {job.notes===productionSample.notes&&<small>本机机械臂样例 · A01 的 6 天模拟数据</small>}
    {job.error&&<p role="alert" className="hw-warning">{job.error}</p>}
    {outcome?.state==='tracking'&&<div className="actions-row">
      <strong>待核对凭证</strong>
      <a className="text-button" href={href}>去原职责登记凭证</a>
    </div>}
    {run&&<WatchReport run={run} current={job.status==='active'}/>}
    <div className="actions-row">
      {!working&&!paused&&<button type="button" className="btn" disabled={busy} onClick={()=>act('run')}>
        <RefreshCw size={14}/>立即复查</button>}
      <button type="button" className="btn" disabled={busy||job.status==='queued'} onClick={()=>act(paused?'resume':'pause')}>
        {paused?<Play size={14}/>:<Pause size={14}/>}{paused?'恢复跟进':'暂停跟进'}</button>
      <a className="text-button" href={href}>查看调查历史与设置</a>
      {run&&<button type="button" className="text-button" onClick={()=>onAsk(run.discovery?.equipmentReview?
        '评估更换设备是否划算时，还需要核实哪些成本和报价条件？':'帮我列一份核实调查结论的通用检查清单。')}>起草核对清单</button>}
    </div>
  </>
}

export function HomeWatch(props:Props){
  if(props.actor==='guest'||props.actor==='status')return <p>当前身份无法查看跟进任务。</p>
  // Scope drafts, receipts and in-flight work to the exact conversation entry.
  return <WatchThread key={JSON.stringify([props.actor,props.sessionRev,props.jobId,props.goal,props.minutes,props.suggestedUrl])} {...props}/>
}

function WatchThread({sessionRev,jobId,onUpdate,...props}:Props){
  const [owner]=useState(workspaceOwner)
  const [job,setJob]=useState<LiveJob>()
  const [id,select]=useState(jobId)
  const [error,warn]=useState('')
  const [conflict,setConflict]=useState(false)
  const [busy,lock]=useState(false)
  const ticket=useRef<AbortController|null>(null)
  const writing=useRef(false)
  const registration=useRef<{body:string;key:string}|undefined>(undefined)
  const announced=useRef<number|undefined>(undefined)
  const update=useRef(onUpdate)
  useLayoutEffect(()=>{update.current=onUpdate},[onUpdate])
  const sync=useCallback(async(cmd?:LiveCommand)=>{
    if(owner!==workspaceOwner()||writing.current||(!cmd&&(!id||ticket.current)))return
    ticket.current?.abort()
    const req=new AbortController()
    ticket.current=req
    const current=()=>!req.signal.aborted&&owner===workspaceOwner()
    if(cmd){writing.current=true;lock(true);warn('');setConflict(false)}
    try{
      let state
      try{state=await request(sessionRev,req.signal,cmd)}
      catch(e){
        const code=(e as {code?:number}).code
        if(!current())return
        if(cmd?.op==='create'&&cmd.key&&(!code||code===408||code>=500)){
          // A dropped response does not grant permission to send another POST.
          state=await request(sessionRev,req.signal,undefined,cmd.key)
          if(!state.createdId)throw Error('没有查到登记。原样重试将沿用同一操作号。')
        }else if(id&&cmd&&code===409){
          // A worker can advance the revision while a control is being pressed.
          // Show the new record before allowing another user-confirmed write.
          state=await request(sessionRev,req.signal)
          if(current())setConflict(true)
        }else throw e
      }
      if(!current())return
      const selected=cmd?.op==='create'?state.createdId:id
      if(!selected)throw Error('暂时不能确认登记。原样重试将沿用同一操作号。')
      select(selected)
      const fresh=state.jobs.find(j=>j.id===selected)
      setJob(fresh)
      warn(fresh?'':'未找到这项跟进，请核对当前身份或查看最新记录。')
      if(announced.current!==fresh?.rev){
        announced.current=fresh?.rev
        badgeChanged()
        update.current()
      }
      return !!fresh
    }catch(e){
      if(!current())return
      if(id)setJob(undefined)
      warn(e instanceof Error&&e.name==='Error'&&e.message?e.message:'未能确认这次操作的结果，请重新核对记录。')
    }finally{
      if(ticket.current===req){
        ticket.current=null
        if(cmd){writing.current=false;lock(false)}
      }
    }
  },[id,sessionRev,owner])

  const working=job?.status==='running'||job?.status==='queued'
  useEffect(()=>{
    if(!id)return
    const refresh=()=>{if(!document.hidden)void sync()}
    if(!job)refresh()
    const unsubscribe=onTaskChange('work',refresh,()=>!!ticket.current)
    const timer=setInterval(refresh,working?1300:12000)
    document.addEventListener('visibilitychange',refresh)
    return ()=>{unsubscribe();clearInterval(timer);document.removeEventListener('visibilitychange',refresh)}
  },[id,working,sync])
  useLayoutEffect(()=>()=>{ticket.current?.abort();ticket.current=null},[])
  const draft=useMemo(()=>{
    if(jobId||props.meeting)return
    const parsed=watchDraft(props.goal)
    const hint=props.suggestedUrl
    const urls=isWatchSuggestion(hint)&&!/https?:\/\//i.test(props.goal)?[hint]:parsed?.urls??[]
    const plan=props.minutes?{minutes:props.minutes}:parsed??watchPlan(props.goal)
    return {...plan,goal:props.goal,urls}
  },[jobId,props.meeting,props.goal,props.minutes,props.suggestedUrl])
  function create(input:LiveInput){
    const body=JSON.stringify(input)
    if(registration.current?.body!==body)registration.current={body,key:crypto.randomUUID()}
    void sync({op:'create',key:registration.current.key,input})
  }
  return <section className="hw-thread" aria-label="持续跟进">
    {conflict&&job&&<p className="hw-warning" role="alert">跟进状态已经变化。请核对最新记录后再操作。</p>}
    {error&&(id||props.meeting)&&<div className="hw-warning" role="alert">{error}
      {id&&<button type="button" className="text-button" disabled={busy} onClick={()=>void sync()}>重新核对</button>}</div>}
    {!id?props.meeting?<MeetingWatch {...props} meeting={props.meeting} start={create} busy={busy}/>:
      <JobForm embedded sessionRev={sessionRev} draft={draft} followPeriod={!props.minutes}
        submit={async cmd=>!!await sync(cmd)} busy={busy} error={error} clearError={()=>warn('')} cancel={props.onClose}/>:
      job?<WatchResult job={job} busy={busy} act={op=>void sync({op,id:job.id,rev:job.rev})} onAsk={props.onAsk}/>:
      !error&&<p role="status">正在读取跟进进度…</p>}
  </section>
}
