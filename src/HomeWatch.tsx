import {onTaskChange} from './runtime-changes.ts'
import {RecoveryNotice} from './RecoveryNotice.tsx'
import {useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react'
import {Clock3,FileSpreadsheet,LoaderCircle,Pause,Play,RefreshCw} from 'lucide-react'
import type {Actor} from '../shared/flows.ts'
import type {LiveCommand,LiveInput,LiveJob,LiveRun} from '../shared/live.ts'
import {calendarLabel,isCalendarSchedule} from '../shared/live-calendar.ts'
import {hasMeetingAccess} from '../shared/meeting-links.ts'
import {meetingOutcome} from '../shared/meeting-minutes.ts'
import {watchDraft,watchPlan} from './watch-intent.ts'
import {workspaceOwner} from './workspace-intent.ts'
import {productionSample} from './workspace-samples.ts'
import {request} from './live-request.ts'
import {badgeChanged} from './live-badges.ts'
import {NexusSelect,NexusOption} from './NexusSelect.tsx'

import './home-watch.css'

type Props={
  actor:Actor;sessionRev:number;goal:string;minutes?:number;jobId?:string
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

type EditorProps=Pick<Props,'goal'|'minutes'|'meeting'|'onClose'>&{busy:boolean;start:(input:LiveInput)=>void}
function WatchEditor({goal:original,minutes,meeting,busy,start,onClose}:EditorProps){
  const [goal,setGoal]=useState(original)
  const suggestion=useMemo(()=>meeting?undefined:watchDraft(goal),[goal,meeting])
  const plan=useMemo(()=>suggestion??watchPlan(goal),[suggestion,goal])
  const [notes,setNotes]=useState(meeting?.notes??'')
  const [addresses,setSites]=useState<string>()
  const sites=addresses??suggestion?.urls.join('\n')??''
  const [query,setQuery]=useState('')
  // While drafting, follow the typed goal only until the user edits the
  // corresponding control. Never add an address after they cleared the list.
  const [chosen,setPeriod]=useState<string|undefined>(()=>minutes?String(minutes):undefined)
  const period=chosen??(plan.calendar?'calendar':String(plan.minutes||''))
  const [custom,setCustom]=useState('')
  const calendar=period==='calendar'?plan.calendar:undefined
  const everyMinutes=calendar?1440:Number(period==='custom'?custom:period)
  const urls=[...new Set(sites.split('\n').map(s=>s.trim()).filter(Boolean))]
  const sample=notes===productionSample.notes
  const web=!!(urls.length||query.trim())
  const issue=meeting?'':
    goal.trim().length===1||goal.trim().length>300?'请用 2 至 300 字描述跟进目标。':
    hasMeetingAccess([goal,sites,query,notes].join('\n'))?'请移除口令或入会信息，会议请在听会时授权。':
    !Number.isInteger(everyMinutes)||everyMinutes<1||everyMinutes>10080?plan.cadenceNote||'请设置 1 至 10,080 分钟的复查间隔。':
    urls.length>4?'最多可指定 4 个公开网址。':
    urls.some(url=>url.length>2000||!webUrl(url))?'请逐行填写公开的 HTTP 或 HTTPS 网址，移除登录信息。':''
  const possible=goal.trim().length>=2&&!!(notes.trim()||web)&&!issue
  return <form className="hw-form" onSubmit={event=>{
    event.preventDefault()
    if(busy||!possible)return
    // The meeting approval depends on the exact reviewed wording. The user
    // cannot add a web search or change the scheduled reminder in this step.
    if(meeting)start({goal:original,notes:meeting.notes,reviewAt:meeting.reviewAt,urls:[],query:'',everyMinutes:60})
    else start({goal:goal.trim(),notes:notes.trim(),urls,query:query.trim(),everyMinutes,calendar})
  }}>
    <fieldset disabled={busy}>
      {meeting?<><strong>{original}</strong>
        <details><summary>核对会议原话</summary><blockquote>{meeting.notes.split('\n').slice(1).join('\n')}</blockquote></details>
        <small>只在本岗每小时核对一次，不联网或通知他人。{meeting.reviewAt?'核查提醒 '+stamp(meeting.reviewAt):''}</small>
      </>:<>
        <div className="hw-row">
          <label>跟进目标<textarea rows={2} maxLength={300} value={goal} placeholder="要跟进什么？何时提醒你？"
            onChange={e=>{setGoal(e.target.value);if(chosen==='calendar')setPeriod(undefined)}}/></label>
          <div>
            <label>复查频率<NexusSelect value={period} onChange={e=>setPeriod(e.target.value)}>
              <NexusOption disabled value="">请核对时间</NexusOption>
              {plan.calendar&&<NexusOption value="calendar">{calendarLabel(plan.calendar)}</NexusOption>}
              {[...new Set([60,1440,10080,minutes??plan.minutes])].filter(n=>n>0).map(n=>
                <NexusOption key={n} value={String(n)}>{interval(n)}</NexusOption>)}
              <NexusOption value="custom">自定义间隔</NexusOption>
            </NexusSelect></label>
            {period==='custom'&&<label>间隔分钟数<input type="number" min={1} max={10080} step={1}
              required value={custom} onChange={e=>setCustom(e.target.value)}/></label>}
          </div>
        </div>
        <div className="hw-row">
          <label>本机资料<textarea rows={3} value={notes} maxLength={30000} spellCheck={false}
            onChange={e=>setNotes(e.target.value)} placeholder="粘贴文字或表格，复查时沿用这份内容"/></label>
          <div>
            <label>公开网址<textarea rows={1} value={sites} spellCheck={false} onChange={e=>setSites(e.target.value)}
              placeholder="每行一个，最多 4 个"/></label>
            <label>公开搜索词<input type="text" maxLength={100} value={query} onChange={e=>setQuery(e.target.value)}
              placeholder="选填，仅限公开信息"/></label>
          </div>
        </div>
        {!notes&&<button type="button" className="text-button" onClick={()=>setNotes(productionSample.notes)}>
          <FileSpreadsheet size={15}/>使用机械臂样例</button>}
        {sample&&<div className="actions-row"><small>已选 A01 的 6 天模拟数据，含停机、残值和报价。</small>
          <button className="text-button" type="button" onClick={()=>setNotes('')}>移除样例</button></div>}
        {issue?<p className="hw-warning" role="alert">{issue}</p>:<small>{!goal.trim()?'先说明跟进目标，再核对频率和资料。':possible?
          '先检查一次，再按所选频率复查。'+(web?'网站可见地址，搜索服务可见搜索词。':
            '仅核对粘贴的内容，不会自动读取设备或抓取新报价。'):
          '请提供至少一项资料。需要定期获取新信息时，填写公开网址或搜索词。'}</small>}
      </>}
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
      {run&&<button type="button" className="text-button" onClick={()=>onAsk(run.discovery?.equipmentReview?
        '评估更换设备是否划算时，还需要核实哪些成本和报价条件？':'帮我列一份核实调查结论的通用检查清单。')}>起草核对清单</button>}
    </div>
  </>
}

export function HomeWatch(props:Props){
  if(props.actor==='guest'||props.actor==='status')return <p>当前身份无法查看跟进任务。</p>
  // Scope drafts, receipts and in-flight work to the exact conversation entry.
  return <WatchThread key={JSON.stringify([props.actor,props.sessionRev,props.jobId,props.goal,props.minutes])} {...props}/>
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
  function create(input:LiveInput){
    const body=JSON.stringify(input)
    if(registration.current?.body!==body)registration.current={body,key:crypto.randomUUID()}
    void sync({op:'create',key:registration.current.key,input})
  }
  return <section className="hw-thread" aria-label="持续跟进">
    {conflict&&job&&<p className="hw-warning" role="alert">跟进状态已经变化。请核对最新记录后再操作。</p>}
    {error&&<div className="hw-warning" role="alert">{error}
      {id&&<button type="button" className="text-button" disabled={busy} onClick={()=>void sync()}>重新核对</button>}</div>}
    {!id?<WatchEditor {...props} start={create} busy={busy}/>:
      job?<WatchResult job={job} busy={busy} act={op=>void sync({op,id:job.id,rev:job.rev})} onAsk={props.onAsk}/>:
      !error&&<p role="status">正在读取跟进进度…</p>}
  </section>
}
