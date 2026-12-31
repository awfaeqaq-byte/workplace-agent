import {lazy,Suspense,useCallback,useEffect,useId,useRef,useState,type CSSProperties,type ReactNode,type RefObject} from 'react'
import {ArrowUpRight,ArrowRight,CheckCheck,ChevronRight,Clock3,FileText,Globe2,
  ListTodo,MessagesSquare,Network,Radio,RefreshCw,RotateCw,Table2,Video,X} from 'lucide-react'
import type {Actor} from '../shared/flows.ts'
import {areas,type Snapshot} from '../shared/today.ts'
import {checkArea,homeProgress} from './home-progress.ts'
import {when} from './local-time.ts'
import {onTaskChange} from './runtime-changes.ts'
import {openItems,readOverview} from './overview.ts'
import {mark} from './ChatTurn.tsx'
import {workspaceOwner} from './workspace-intent.ts'
import {workFromLink,workNames,type HomeWork} from './home-action.ts'
import {ModuleArrow} from './ModuleArrow.tsx'
import {chatMeeting} from './meeting-intent.ts'
import {BriefingBody} from './Briefing.tsx'
import {periodLabels} from '../shared/briefing-window.ts'
import './home.css'

const Calculation=lazy(async()=>({default:(await import('./HomeCalculation.tsx')).HomeCalculation}))
const Receipt=lazy(async()=>({default:(await import('./HomeReceipt.tsx')).HomeReceipt}))
const Watch=lazy(async()=>({default:(await import('./HomeWatch.tsx')).HomeWatch}))
const Run=lazy(async()=>({default:(await import('./HomeRun.tsx')).HomeRun}))
const Meeting=lazy(async()=>({default:(await import('./HomeMeeting.tsx')).HomeMeeting}))
const Group=lazy(async()=>({default:(await import('./Handoff.tsx')).Handoff}))

// Foreground reads use the same role-bound, summary-only projection as Today.
// The overview is never appended to model context.
export function useHomeOverview(enabled:boolean,actor:Actor,revision:number){
  const [owner]=useState(workspaceOwner)
  const [snapshot,set]=useState<Snapshot>()
  const [failed,fail]=useState(false)
  const request=useRef<AbortController|undefined>(undefined)
  const refresh=useCallback(()=>{
    if(!enabled||owner!==workspaceOwner())return
    request.current?.abort()
    const ctl=request.current=new AbortController()
    readOverview(actor,revision,ctl.signal).then(data=>{
      if(!ctl.signal.aborted&&owner===workspaceOwner()){set(data);fail(false)}
    }).catch(()=>{if(!ctl.signal.aborted){set(undefined);fail(true)}})
      .finally(()=>{if(request.current===ctl)request.current=undefined})
  },[enabled,actor,revision,owner])
  useEffect(()=>{
    if(!enabled)return
    refresh()
    const update=()=>{if(!document.hidden)refresh()}
    const unsubscribe=onTaskChange('notices',update,()=>!!request.current)
    const timer=setInterval(update,15_000)
    document.addEventListener('visibilitychange',update)
    window.addEventListener('live-badges',update)
    window.addEventListener('studio-changed',update)
    return ()=>{
      unsubscribe();clearInterval(timer);request.current?.abort()
      document.removeEventListener('visibilitychange',update)
      window.removeEventListener('live-badges',update)
      window.removeEventListener('studio-changed',update)
    }
  },[enabled,refresh])
  const focus=snapshot?openItems(snapshot.focus):[]
  const {rows:entries,schedule}=snapshot?homeProgress(snapshot,focus):{rows:[],schedule:[]}
  return {snapshot,failed,refresh,entries,schedule,attention:focus.length}
}
type Overview=ReturnType<typeof useHomeOverview>
export type OpenWork=(item:HomeWork)=>void

// One continuous band of lines, with a cut-out for the sun. Static when
// reduced motion is requested. Each mounted instance owns its own SVG ids.
function Horizon(){
  const id=useId()
  return <svg className="hm-horizon" viewBox="0 0 302 114" aria-hidden="true" fill="none">
    <defs>
      <linearGradient id={id+'line'}>
        <stop stopColor="#85bca7" stopOpacity="0"/><stop offset=".29" stopColor="#77b8a1"/>
        <stop offset=".69" stopColor="#087660"/><stop offset=".96" stopColor="#6db197"/><stop offset="1" stopColor="#6db197" stopOpacity="0"/>
      </linearGradient>
      <linearGradient id={id+'sun'} x2="0" y2="1">
        <stop stopColor="#ff6328"/><stop offset="1" stopColor="#ffbe72"/>
      </linearGradient>
    </defs>
    <g className="hm-orbit"><g className="hm-sun">
      <circle className="hm-orbit-ring" cx="193" cy="57" r="43" stroke="#f3ac71" strokeWidth=".8" strokeDasharray="1.6 4"/>
      <circle cx="193" cy="57" r="32" fill={'url(#'+id+'sun)'}/>
    </g></g>
    <path d="M0 83Q55 46 100 66T198 66Q242 35 302 49V114H0Z" fill="var(--nx-canvas)"/>
    <g className="hm-waves" stroke={'url(#'+id+'line)'} strokeWidth="1.15" strokeLinecap="round">
      {Array.from({length:13},(_,i)=><path key={i} style={{'--wave':i} as CSSProperties}
        d={'M0 '+(81+i*2.5)+' C66 '+(12+i*6)+' 111 '+(124-i*4.7)+' 191 '+(68+i*2.9)+' S259 '+(40+i*5)+' 302 '+(40+i*4)}/>)}
    </g>
    <g className="hm-current" stroke={'url(#'+id+'line)'} strokeWidth="1.4" strokeLinecap="round">
      {[2,6,10].map(i=><path key={i} strokeDasharray="10 24" style={{'--wave':i} as CSSProperties}
        d={'M0 '+(81+i*2.5)+' C66 '+(12+i*6)+' 111 '+(124-i*4.7)+' 191 '+(68+i*2.9)+' S259 '+(40+i*5)+' 302 '+(40+i*4)}/>)}
    </g>
  </svg>
}

export function HomeIntro({open,resume,attention}:{open:OpenWork;resume?:(()=>void);attention:number}){
  const [date,set]=useState(()=>new Date())
  useEffect(()=>{const timer=setInterval(()=>set(new Date()),60000);return ()=>clearInterval(timer)},[])
  const hour=date.getHours()
  const hello=hour<5?'夜深了':hour<11?'早上好':hour<13?'中午好':hour<18?'下午好':'晚上好'
  return <div className="hm-intro">
    <Horizon/>
    <h1>{attention>0?<span>先处理 {attention} 项工作。</span>:<>{hello}，<span>今天想先办什么？</span></>}</h1>
    <div className="hm-date">
      <time>{date.toLocaleDateString('zh-CN',{month:'long',day:'numeric'})} {date.toLocaleDateString('zh-CN',{weekday:'long'})}</time>
      {attention>0?<button onClick={()=>open({kind:'progress',goal:''})}>查看当前工作 <ChevronRight size={14}/></button>:
        <button onClick={()=>open({kind:'brief',period:'today',goal:''})}>今日简报 <ChevronRight size={14}/></button>}
      {resume&&<button onClick={resume}>继续对话 <ArrowRight size={14}/></button>}
    </div>
  </div>
}

const ideas=[
  [Radio,'帮我盯一下二号线机械臂的运行情况，结合最新报价评估是否值得更换。'],
  [Table2,'按产线汇总停机分钟，看看哪条产线停机最久。'],
  [Video,'帮我整理会议纪要，找出负责人和截止时间。'],
  [ListTodo,'今天有哪些待办事项？'],
  [Clock3,'现在有哪些任务在跑？'],
  [FileText,'昨晚你在后台查了什么？'],
  [Globe2,'打开哔哩哔哩，搜索工业机械臂。'],
  [Radio,'每天复查采购公告，发现中标结果时提醒我。'],
  [MessagesSquare,'帮我写一封询价邮件，问清机械臂单价、交期和维保条款。'],
] as const

type ProgressProps={overview:Overview;open:OpenWork}
export function ProgressList({overview,open,limit}:ProgressProps&{limit?:number}){
  const {entries,schedule,failed,refresh,snapshot}=overview
  const [byTime,showTime]=useState(false)
  if(failed)return <div className="hm-error" role="alert">暂时无法读取进度。<button onClick={refresh}>重试</button></div>
  if(!snapshot)return <div className="hm-loading" role="status">正在核对本岗进度…</div>
  if(!entries.length)return <p className="hm-no-work">还没有待办或执行记录。开始跟进或分析数据后，可以在这里查看进度。</p>
  const calendar=byTime&&!limit&&schedule.length>0
  const visible=calendar?schedule.map(check=>({...check,area:checkArea(check),reason:check.kind,
    status:Date.parse(check.at)<=Date.parse(snapshot.at)?'已到时间':'已安排',upcoming:[check]})):entries.slice(0,limit)
  return <>
    {!limit&&schedule.length>0&&<div className="hm-tabs nx-segmented" role="group" aria-label="事项视图" data-segment-count={2} data-segment-index={calendar?1:0}>
      <button type="button" aria-pressed={!calendar} onClick={()=>showTime(false)}>全部事项 {entries.length}</button>
      <button type="button" aria-pressed={calendar} onClick={()=>showTime(true)}>后续安排 {schedule.length}</button>
    </div>}
    <ul className="hm-list">
      {visible.map((item,i)=>{
        const work=workFromLink(item.href,item.title)
        const Icon=item.status==='待处理'?ListTodo:item.status==='有结果'||item.status==='已核对'?CheckCheck:Clock3
        const next=item.upcoming[0]
        const label=next?.kind==='调查'?'下次调查':next?.kind==='复算'?'下次复算':next?.kind
        const body=<><Icon size={17}/><span><b>{item.title}</b>
          {!calendar&&item.reason!==next?.kind&&<small>{areas[item.area]} · {item.reason}</small>}
          {next&&<time dateTime={next.at}>
            {label} · {when(next.at,snapshot.at)}
            {item.upcoming.length>1&&' · 另有 '+(item.upcoming.length-1)+' 项安排'}
          </time>}</span>
          <em>{item.status}</em>{work?<ModuleArrow/>:<ArrowUpRight size={16}/>}</>
        return <li key={calendar?item.href+':'+i:item.href}>{work?<button type="button" onClick={()=>open(work)}>{body}</button>:
          <a href={item.href}>{body}</a>}</li>
      })}
    </ul>
  </>
}

export function HomeStart({overview,open,fill,showPeers}:ProgressProps&{fill:(value:string)=>void;showPeers:boolean}){
  const [batch,next]=useState(0)
  const show=overview.entries.length>0
  return <>
    <div className="hm-quick" role="group" aria-label="直接办理">
      <button onClick={()=>open({kind:'watch',goal:''})}><Radio size={17}/>主动调查</button>
      <button onClick={()=>open({kind:'meeting',goal:'参加会议'})}><Video size={17}/>参加会议</button>
      {showPeers&&<button onClick={()=>open({kind:'peers',goal:''})}><Network size={16}/>联系管家</button>}
    </div>
    <section className="hm-continue" aria-label={show?'最近事项':'对话示例'}>
      <div className="hm-row">
        <h2>{show?'接着处理':'试试这样说'}</h2>
        {show?<button onClick={()=>open({kind:'progress',goal:''})}>全部事项 <ArrowRight size={15}/></button>:
          <button onClick={()=>next((batch+1)%3)}><RotateCw size={14}/>换一组</button>}
      </div>
      {show?<ProgressList overview={overview} open={open} limit={3}/>:
        <ul className="hm-list hm-ideas">
          {ideas.slice(batch*3,batch*3+3).map(([Icon,goal])=><li key={goal}>
            <button type="button" onClick={()=>fill(goal)} title="填入对话框，可继续编辑">
              <Icon size={17}/><span>{goal}</span><ModuleArrow/>
            </button>
          </li>)}
        </ul>}
      {overview.failed&&<div className="hm-error">未能加载最近事项 <button onClick={overview.refresh}>重新读取</button></div>}
    </section>
  </>
}

export type WorkItem=HomeWork&{key:string;anchor?:string;prompt?:string;afterDesktop?:string}
export function HomeActivity({item,actor,sessionRev,open,overview,onClose,onAsk,leaveRef,editing,desktop}:ProgressProps&{
  desktop?:ReactNode
  item:WorkItem;actor:Actor;sessionRev:number;onClose:()=>void;onAsk:(text:string)=>void
  editing:RefObject<boolean>
  leaveRef:RefObject<((go:()=>void)=>void)|null>
}){
  const {kind,goal,period,record,prompt}=item
  const props={actor,sessionRev,goal,onUpdate:()=>{
    if(kind==='watch'||kind==='studio')editing.current=false
    overview.refresh()
  },onClose,onAsk}
  const meeting=kind==='meeting'?chatMeeting(goal,'auto',false):null
  const summary=meeting?.url?'核对会议邀请':meeting?.raw?'整理会议纪要':prompt
  const [windowPeriod,setPeriod]=useState(period)
  const title=kind==='brief'&&windowPeriod?periodLabels[windowPeriod]+'简报':workNames[kind]
  return <article className="nx-turn hm-work" data-home-work={item.key} tabIndex={-1} aria-label={title}>
    {prompt&&<div className="nx-question"><div className="nx-human">{summary}</div></div>}
    <div className="hm-byline">{mark(22)}<strong>{kind==='desktop'?'Nexus 管家':title}</strong>
      {kind==='progress'&&<a className="hm-overview" href="#/today">工作概览 <ArrowUpRight size={14}/></a>}
      {kind==='progress'&&<button type="button" aria-label="刷新事项" onClick={overview.refresh}><RefreshCw size={15}/></button>}
      <button type="button" title="关闭此操作" aria-label="关闭此操作" onClick={onClose}><X size={17}/></button>
    </div>
    <div className="hm-content" onInputCapture={()=>{
      if(kind==='watch'||kind==='studio'||kind==='peers'||kind==='handoff')editing.current=true
    }}>
      <Suspense fallback={<p className="hm-loading" role="status">正在读取本岗资料…</p>}>
        {kind==='desktop'?desktop:kind==='watch'?<Watch {...props} minutes={item.minutes} jobId={record}/>:
          kind==='calculation'&&record?<Calculation key={sessionRev+':'+record} sessionRev={sessionRev} id={record}/>:
          kind==='receipt'&&record?<Receipt key={sessionRev+':'+record} sessionRev={sessionRev} id={record}/>:
          kind==='studio'?<Run {...props} runId={record}/>:
          kind==='meeting'?<Meeting {...props} invitation={record} leaveRef={leaveRef}/>:
          kind==='peers'||kind==='handoff'?<Group actor={actor} sessionRev={sessionRev} peers={kind==='peers'} ticket={record}/>:
          kind==='brief'?<BriefingBody initial={period??'recent'} actor={actor} revision={sessionRev} onPeriod={setPeriod}
            startWatch={()=>open({kind:'watch',goal:''})}/>:
          <ProgressList overview={overview} open={open}/>}
      </Suspense>
    </div>
  </article>
}
