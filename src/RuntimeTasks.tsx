import {onTaskChange} from './runtime-changes.ts'
import {useEffect,useLayoutEffect,useRef,useState} from 'react'
import {ArrowUpRight,BookMarked,ChevronRight,ClipboardList,MessagesSquare,Users,Clock3,Inbox,Monitor,Network,Radio,RefreshCw,Search,Square,SquareTerminal,Table2,Video,X} from 'lucide-react'
import type {DesktopTask} from '../shared/desktop.ts'
import {schedulerNames,type RuntimeReport} from '../shared/runtime-health.ts'
import type {RuntimeItem,RuntimeOverview} from '../shared/runtime-overview.ts'
import {desktopTaskName,desktopTaskText,needsAttention,needsReview} from './DesktopTask.tsx'
import {Remembered} from './Remembered.tsx'
import {workFromLink,type RuntimeView} from './home-action.ts'
import {Confirm,Overlay} from './ui.tsx'
import {workspaceFetch,workspaceOwner} from './workspace-intent.ts'
import './runtime-tasks.css'

type Props={
  initial:RuntimeView;canUsePeers:boolean
  revision:number;canUseMac:boolean;openDesktop:(app?:'browser'|'terminal')=>void;openWork?:(item:Pick<RuntimeItem,'href'|'title'>)=>void;onClose:()=>void
  disabledNavigation?:boolean
}
type DesktopRow={
  source:'desktop';id:string;title:string;detail:string;state:DesktopTask['state']|'review';updatedAt:number;nextAt?:never
  app:'browser'|'terminal';needsInput:boolean
}
type Row=RuntimeItem|DesktopRow
const sources={
  peer:['小组管家',MessagesSquare],handoff:['岗位协作',Users],live:['持续跟进',Radio],meeting:['会议跟进',Video],studio:['执行中心',Table2],bridge:['企业系统',Network],desktop:['云电脑',Monitor]
} as const
const states={running:'运行中',waiting:'等待中',review:'待核对',interrupted:'已中断',failed:'未完成',done:'已完成',stopped:'已停止'}
const groups=['进行中','待核对','近期记录'] as const
// An ended browser run cannot be resumed. Keep the result in the timeline
// instead of presenting it as another item that still needs a decision.
const groupOf=(row:Row)=>row.source==='desktop'&&row.app==='browser'&&row.state==='failed'?2:
  ({running:0,waiting:0,review:1,interrupted:1,failed:1,done:2,stopped:2})[row.state]
const paused=(row:Row)=>row.state==='stopped'&&(row.source==='live'||row.source==='meeting')
const recoveryLabel='查看恢复选项'
const awaitingInput=(row:Row)=>row.source==='desktop'&&row.needsInput
function stateLabel(row:Row){
  if(paused(row))return '已暂停'
  if(awaitingInput(row))return '等你处理'
  if(row.source==='bridge'&&row.state==='done')return '回执已核实'
  return states[row.state]
}
const expiryOf=(row:Row)=>row.source==='desktop'?Infinity:row.expiresAt??Infinity
const reviewDeadline=(row:Row)=>row.state==='review'?expiryOf(row):Infinity
function byPriority(a:Row,b:Row){
  return Number(awaitingInput(b))-Number(awaitingInput(a))||
    Number(b.state==='running')-Number(a.state==='running')||
    reviewDeadline(a)-reviewDeadline(b)||b.updatedAt-a.updatedAt
}
// Search only the authorized snapshot. The reference can be pasted from an
// existing receipt, without fetching any task body or putting it in chat.
const normalize=(value:string)=>value.normalize('NFKC').toLowerCase()
function matches(row:Row,words:string[]){
  const text=normalize([sources[row.source][0],groups[groupOf(row)],stateLabel(row),row.title,row.detail,row.id,paused(row)?recoveryLabel:''].join(' '))
  return words.every(word=>text.includes(word))
}
const stamp=(at:number)=>new Date(at).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false})

function desktopRow(task:DesktopTask):DesktopRow{
  return {source:'desktop',id:task.id,title:desktopTaskName(task),detail:desktopTaskText(task),needsInput:needsAttention(task),
    state:needsReview(task)?'review':task.state,updatedAt:task.updatedAt,app:task.kind==='terminal'?'terminal':'browser'}
}

type Source='work'|'peer'|'desktop'
const endpoints={work:'/v1/runtime/tasks',peer:'/v1/chat/peers/tasks',desktop:'/v1/chat/desktop'}
async function request(revision:number,signal:AbortSignal,action:Source|{op:'cancel';id:string}){
  const source=typeof action==='string'?action:'desktop'
  const op=typeof action!=='string'?action:action==='desktop'?{op:'tasks'}:undefined
  const res=await workspaceFetch(endpoints[source],{
    method:op?'POST':'GET',cache:'no-store',body:op?JSON.stringify(op):undefined,
    headers:{'x-session-revision':String(revision),...(op?{'content-type':'application/json'}:{})},
    signal:AbortSignal.any([signal,AbortSignal.timeout(op?.op==='cancel'?12000:8000)])
  })
  if(!res.ok)throw Error('任务状态不可用')
  return res.json()
}

// A slow or unpaired desktop must not hide the user's other work. Each source
// schedules its own next check only after its last request has settled.
function useSource(owner:object,revision:number,refresh:number,source:Source,enabled=true){
  const [view,setView]=useState<{rows:Row[];refresh:number;issue?:string;truncated?:boolean;runtime?:RuntimeReport}>()
  // A slow poll must never extend the lifetime of a ticket or an approval.
  useEffect(()=>{
    if(!enabled||!view)return
    const expiry=Math.min(...view.rows.map(expiryOf))
    if(!isFinite(expiry))return
    const timer=setTimeout(()=>setView(prev=>prev&&{...prev,
      rows:prev.rows.filter(r=>expiryOf(r)>Date.now())
    }),Math.min(2_000_000_000,Math.max(0,expiry-Date.now())))
    return ()=>clearTimeout(timer)
  },[enabled,view])
  useEffect(()=>{
    if(!enabled){setView(undefined);return}
    const desktop=source==='desktop'
    let timer:number|undefined,controller:AbortController|undefined
    let reading=false,superseded=false
    const stop=()=>{controller?.abort();clearTimeout(timer);reading=false}
    async function load(){
      stop()
      if(document.hidden||owner!==workspaceOwner()){setView(undefined);return}
      reading=true
      superseded=false
      controller=new AbortController()
      const {signal}=controller
      const valid=()=>!signal.aborted&&!document.hidden&&workspaceOwner()===owner
      try{
        const data=await request(revision,signal,source)
        if(!valid()||superseded)return
        const rows:Row[]=desktop?(data.tasks as DesktopTask[]).map(desktopRow):(data as RuntimeOverview).items
        if(!Array.isArray(rows))throw Error('没有任务记录响应')
        if(data.offline){
          setView({refresh,rows:[],issue:'小组中继暂时离线，已隐藏小组收发记录。'})
          timer=window.setTimeout(load,30000)
          return
        }
        const fresh=rows.filter(r=>expiryOf(r)>Date.now())
        const runtime=source==='work'?(data as RuntimeOverview).runtime:undefined
        setView({refresh,rows:fresh,truncated:!!data.truncated,runtime})
        const running=fresh.some(r=>r.state==='running')
        const now=Date.now()
        let delay=source==='peer'?15000:runtime&&runtime.state!=='ready'?5000:running?(desktop?1500:5000):desktop?Infinity:30000
        for(const row of fresh){
          if(row.source==='handoff'&&row.state!=='done')delay=Math.min(delay,15000)
          if(row.nextAt)delay=Math.min(delay,row.nextAt>now?row.nextAt-now+500:15000)
          if(row.source==='bridge'&&row.state==='waiting')delay=Math.min(delay,30000)
          if(row.source!=='desktop'&&row.expiresAt)delay=Math.min(delay,row.expiresAt>now?row.expiresAt-now:5000)
        }
        if(isFinite(delay))timer=window.setTimeout(load,Math.min(2_000_000_000,delay))
      }catch{
        if(valid()){
          setView({refresh,rows:[],issue:source==='peer'?'小组进度无法读取，请核对本机配对后重试。':desktop?'云电脑记录暂时不可用，请检查本机配对。':'工作区任务暂时无法读取，请刷新重试。'})
          timer=window.setTimeout(load,30000)
        }
      }finally{
        if(valid())reading=false
      }
    }
    // A change received during a lookup already schedules one follow-up.
    // Don't publish the pre-change result in the gap between those reads.
    const unsubscribe=onTaskChange(source,load,()=>reading,()=>{superseded=true})
    void load()
    document.addEventListener('visibilitychange',load)
    window.addEventListener('online',load)
    return ()=>{
      stop()
      unsubscribe()
      document.removeEventListener('visibilitychange',load)
      window.removeEventListener('online',load)
    }
  },[owner,revision,refresh,source,enabled])
  return enabled?view:{refresh,rows:[]}
}

const checkText={starting:'启动中',ok:'正常',retrying:'正在重试',delayed:'检查延迟',unavailable:'配置不可用'}
function Services({report}:{report:RuntimeReport}){
  const failed=report.checks.filter(c=>c.state==='delayed'||c.state==='retrying'||c.state==='unavailable')
  const first=failed[0]
  const title=first?(failed.length>1?failed.length+' 项后台服务异常':schedulerNames[first.id]+checkText[first.state]):
    report.state==='ready'?'后台服务正常':'正在启动后台服务'
  return <details className="rt-services" data-service={report.state}>
    <summary><span className="rt-service-dot" aria-hidden/><span role="status">{title}</span><ChevronRight size={15} aria-hidden/></summary>
    <ul aria-label="后台服务状态">{report.checks.map(({id,state})=>
      <li key={id}><span>{schedulerNames[id]}</span><span data-check={state}>{checkText[state]}</span></li>)}</ul>
    <p>{failed.some(c=>c.state==='unavailable')?'请管理员核对企业连接配置并重启服务。已提交的操作请先查原动作号。':first?'后台会自动复查。已提交的操作请先核对回执，避免重复办理。':'这里显示后台检查是否正常运行。每件事的结果请看任务记录。'}</p>
  </details>
}

type LinkProps={item:Row}&Pick<Props,'openDesktop'|'openWork'|'onClose'|'disabledNavigation'>
function TaskLink({item,openDesktop,openWork,onClose,disabledNavigation}:LinkProps){
  const terminal=item.source==='desktop'&&item.app==='terminal'
  const desktopAction=item.state==='running'?(terminal?'打开终端':'打开云电脑'):(terminal?'查看当前终端':'查看当前浏览器')
  const [source,Icon]=terminal?['云电脑',SquareTerminal] as const:sources[item.source]
  const inChat=item.source==='desktop'||!!openWork&&workFromLink(item.href,item.title)
  const body=<><span className="rt-source"><Icon size={18} aria-hidden/></span>
    <span className="rt-content">
      <span className="rt-meta">{source}<span className={'rt-state '+(awaitingInput(item)?'review':item.state)}>{stateLabel(item)}</span>
        <time dateTime={new Date(item.updatedAt).toISOString()} title={item.source==='peer'?'创建或本机核查时间':'更新时间'}>{stamp(item.updatedAt)}</time>
      </span>
      <strong>{item.title}</strong>
      <span className="rt-detail">{item.detail}</span>
      {item.nextAt&&<span className="rt-next"><Clock3 size={13} aria-hidden/>下次检查 {stamp(item.nextAt)}</span>}
      {paused(item)&&!disabledNavigation&&<span className="rt-resume">{recoveryLabel}</span>}
      {item.source==='desktop'&&<span className="rt-open">{desktopAction} <ChevronRight size={14} aria-hidden/></span>}
    </span>
    {item.source!=='desktop'&&!disabledNavigation&&(inChat?<ChevronRight size={16} aria-hidden/>:<ArrowUpRight size={16} aria-hidden/>)}
  </>
  if(disabledNavigation)return <div className="rt-link" aria-disabled="true">{body}</div>
  if(item.source!=='desktop'&&!inChat)return <a className="rt-link" href={item.href} onClick={onClose}>{body}</a>
  return <button className="rt-link" type="button" onClick={()=>{
    onClose()
    if(item.source==='desktop')openDesktop(item.app)
    else openWork?.(item)
  }}>{body}</button>
}

export function RuntimeTasks({initial,canUsePeers,revision,canUseMac,openDesktop,openWork,onClose,disabledNavigation}:Props){
  const [owner]=useState(workspaceOwner)
  const [refresh,reload]=useState(0)
  const [query,setQuery]=useState('')
  const search=useRef<HTMLInputElement>(null)
  const [offline,setOffline]=useState(false)
  const [filter,select]=useState<number>()
  const [confirm,ask]=useState<string>()
  const [stopping,setStopping]=useState<string>()
  const [attempt,setAttempt]=useState<string>()
  const [receipt,setReceipt]=useState<DesktopRow>()
  const pending=useRef<AbortController|null>(null)
  const [tab,setTab]=useState(initial)
  const cooperation=tab==='cooperation'
  const recall=tab==='recall'
  const work=useSource(owner,revision,refresh,'work',!recall&&!offline)
  const desk=useSource(owner,revision,refresh,'desktop',!cooperation&&!recall&&canUseMac&&!offline)
  const peer=useSource(owner,revision,refresh,'peer',cooperation&&canUsePeers&&!offline)
  useLayoutEffect(()=>{
    // Reset only for an explicit change of view, never on background updates.
    const panel=search.current?.closest('.modal-body')
    if(panel)panel.scrollTop=0
  },[query,filter,tab])
  useEffect(()=>{
    // A dismissed dialog must not return with a previously hidden or
    // inaccessible task, even if a reconnect finds the same id running.
    if(confirm&&!desk?.rows.some(row=>row.id===confirm&&row.state==='running'))ask(undefined)
  },[confirm,desk])
  useEffect(()=>{
    const disconnect=()=>setOffline(true)
    const reconnect=()=>setOffline(false)
    window.addEventListener('offline',disconnect)
    window.addEventListener('online',reconnect)
    return ()=>{
      window.removeEventListener('offline',disconnect)
      window.removeEventListener('online',reconnect)
    }
  },[])
  useEffect(()=>{
    const clear=()=>{pending.current?.abort();onClose()}
    window.addEventListener('nexus-session-stale',clear)
    return ()=>window.removeEventListener('nexus-session-stale',clear)
  },[onClose])
  useEffect(()=>()=>pending.current?.abort(),[])
  if(workspaceOwner()!==owner)return null
  // A poll started before Cancel can still report "running". Never restore a
  // stop button for a task with a terminal receipt from the same workspace.
  const desktop=desk?.rows.map(row=>row.state==='running'&&receipt?.id===row.id?receipt:row)??[]
  // After a dropped cancel response, reconcile only the original id from
  // the next authorized list. A different active task is never a retry.
  const result=receipt?.id===attempt?receipt:desktop.find(row=>row.id===attempt&&row.state!=='running')
  const notice=!attempt?'':result?.state==='stopped'?'已停止这项云电脑任务。':
    result?'任务状态已变化，请核对最新记录。':desk?.refresh!==refresh?'正在核对停止结果…':'尚未确认是否停止，请核对最新进度。'
  const local=work?.rows??[]
  const entries=cooperation?[...local.filter(r=>r.source==='handoff'),...peer?.rows??[]]:[...desktop,...local]
  const words=normalize(query).trim().split(/\s+/).filter(Boolean)
  const searching=words.length>0
  const rows=(searching?entries.filter(row=>matches(row,words)):entries).sort(byPriority)
  const lists=groups.map((_,i)=>rows.filter(row=>groupOf(row)===i))
  const current=filter??Math.max(0,lists.findIndex(list=>list.length))
  const target=desktop.find((row):row is DesktopRow=>row.source==='desktop'&&row.id===confirm&&row.state==='running')
  const loading=!work||!desk||!peer
  const refreshing=[work,desk,peer].some(source=>source?.refresh!==refresh)
  const issue=work?.issue||desk?.issue||peer?.issue
  const combined=tab==='pending'||cooperation||searching
  const sections=combined?(tab==='pending'?[1,0]:[1,0,2]).filter(i=>lists[i].length):[current]
  const count=sections.reduce((total,i)=>total+lists[i].length,0)
  const empty=cooperation?'暂无可查看的协作记录':combined?'当前任务列表暂无未办结记录':['目前没有进行中的任务','目前没有需要核对的任务','还没有已结束的任务'][current]
  async function stop(id:string){
    if(!canUseMac||pending.current||document.hidden||workspaceOwner()!==owner)return
    const controller=pending.current=new AbortController()
    const valid=()=>!controller.signal.aborted&&workspaceOwner()===owner
    ask(undefined);setStopping(id);setAttempt(undefined)
    try{
      const {task}=await request(revision,controller.signal,{op:'cancel',id})
      if(!valid())return
      if(task?.id!==id||task.state==='running')throw Error('停止结果未确认')
      setReceipt(desktopRow(task))
    }catch{
      // The read below also covers lost responses. Never replay cancel.
    }finally{
      pending.current=null
      if(valid()){setStopping(undefined);setAttempt(id);reload(n=>n+1)}
    }
  }
  return <><Overlay title="任务进度" sub="Nexus 管家" drawer close={onClose}>
    <div className="rt-tasks">
      <div className="rt-nav" role="group" aria-label="查看内容">
        {([['tasks','任务',ClipboardList],['cooperation','协作',MessagesSquare],['recall','记忆',BookMarked]] as const).map(([key,label,Icon])=>
          <button key={key} type="button" aria-pressed={tab===key||key==='tasks'&&tab==='pending'} disabled={!!stopping}
            onClick={()=>{setTab(key);select(undefined);setQuery('');setAttempt(undefined)}}><Icon size={16} aria-hidden/>{label}</button>)}
        <button type="button" aria-label="刷新任务进度" title="刷新任务进度" disabled={!!stopping}
          onClick={()=>{if(result)setAttempt(undefined);setOffline(false);reload(n=>n+1)}}><RefreshCw size={16} aria-hidden className={refreshing?'spin':''}/></button>
      </div>
      {disabledNavigation&&<p>当前对话处理完后，可打开任务详情。</p>}
      {recall?<Remembered {...{owner,revision,refresh,disabledNavigation,openWork,onClose}}/>:<>
      {tab!=='tasks'&&<div className="rt-caption">
        <strong>{cooperation?'管家协作':'未办结事项'}</strong>
        {!cooperation?<button className="text-button" onClick={()=>setTab('tasks')}>全部任务</button>:
          !disabledNavigation&&<a className="text-button" href={canUsePeers?'#/handoff?peers=1':'#/handoff'} onClick={onClose}>{canUsePeers?'小组管家':'岗位协作'} <ArrowUpRight size={14}/></a>}
      </div>}
      <div className="rt-toolbar">
        <div className="rt-search">
          <Search size={16} aria-hidden/>
          <input ref={search} type="search" aria-label="搜索任务" placeholder="搜索名称、状态或编号" autoComplete="off" spellCheck={false}
            maxLength={140} value={query} onChange={e=>setQuery(e.target.value)}
            onKeyDown={e=>{if(e.key==='Escape'&&query&&!e.nativeEvent.isComposing){e.preventDefault();setQuery('')}}}/>
          {query&&<button type="button" aria-label="清空搜索" onClick={()=>{setQuery('');search.current?.focus()}}><X size={16} aria-hidden/></button>}
        </div>
        {!combined&&<div role="group" aria-label="筛选任务" className="rt-filters">{groups.map((name,i)=>
          <button type="button" key={name} aria-pressed={current===i} onClick={()=>select(i)}>
            {name} <span>{(loading||issue||offline)&&!lists[i].length?'–':lists[i].length}</span>
          </button>)}
        </div>}
        {searching&&!offline&&!loading&&<span className="rt-matches" role="status">
          {count?'已加载的记录中有 '+count+' 项匹配':'已加载的记录中没有匹配项'}
        </span>}
      </div>
      {offline&&<p role="alert">网络已离线，任务列表已隐藏。恢复连接后会自动更新，也可手动刷新。</p>}
      {work?.runtime&&tab==='tasks'&&<Services report={work.runtime}/>}
      {tab==='pending'&&<p className="rt-history-note">这里显示已启动的任务和岗位核查。小组委托请看「协作」，保存的待办请看「记忆」。</p>}
      {peer?.issue&&<p role="alert">{peer.issue}</p>}
      {work?.issue&&<p role="alert">{work.issue}</p>}
      {desk?.issue&&<p role="alert">{desk.issue}</p>}
      {notice&&<p role="status">{notice}</p>}
      {loading&&<p role="status">正在查看任务进度…</p>}
      {work?.truncated&&<p>这里只列出部分记录，优先显示进行中和需要你核对的任务。</p>}
      {sections.some(i=>lists[i].some(row=>row.source==='desktop'&&row.state!=='running'))&&
        <p className="rt-history-note">云电脑任务仅保留状态。打开后显示当前网页或最近一次命令输出。</p>}
      {!searching&&!offline&&!loading&&!issue&&!work?.truncated&&!count&&<div className="rt-empty"><Inbox size={26} aria-hidden/>{empty}</div>}
      {sections.map(i=><div key={i}>
      {combined&&<h3 className="rt-group">{groups[i]} · {lists[i].length}</h3>}
      <ul className="rt-list">{lists[i].map(item=><li key={item.source+':'+item.id}>
        <TaskLink item={item} openDesktop={openDesktop} openWork={openWork} onClose={onClose} disabledNavigation={disabledNavigation}/>
        {item.source==='desktop'&&item.state==='running'&&<button type="button" className="rt-stop" disabled={!!stopping||attempt===item.id&&desk?.refresh!==refresh}
          onClick={()=>ask(item.id)}><Square size={12} aria-hidden/>{stopping===item.id?'正在停止':'停止任务'}</button>}
      </li>)}</ul>
      </div>)}
      </>}
    </div>
  </Overlay>
    {target&&<Confirm title={'停止「'+target.title+'」？'}
      copy={target.app==='terminal'?'只停止这项命令，已经写入的文件会保留。':'只停止这项云电脑任务。已完成的网页操作会保留。'}
      ok="确认停止" close={()=>ask(undefined)} onConfirm={()=>void stop(target.id)}/>}
  </>
}
