import {useEffect,useState} from 'react'
import {ArrowUpRight,CalendarClock,CheckCheck,ChevronRight,Clock3,FileCheck2,History,RefreshCw,TriangleAlert} from 'lucide-react'
import type {Actor} from '../shared/flows.ts'
import type {ReviewEntry,ReviewFeed} from '../shared/today.ts'
import {workspaceFetch} from './workspace-intent.ts'
import {reviewLink} from './review-link.ts'
import {Overlay} from './ui.tsx'
import './review-log.css'

const labels={
  all:'全部',notice:'有提醒',quiet:'静默复查',limited:'需核实'
}
type Filter=keyof typeof labels
const formats=new Intl.DateTimeFormat('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false})

function rowInfo(r:ReviewEntry){
  switch(r.decision){
    case 'notice':return {text:'产生新提醒',icon:ArrowUpRight}
    case 'due':return {text:'已到期复核',icon:CalendarClock}
    case 'initial':return {text:'首次核对',icon:FileCheck2}
    case 'quiet':return {text:'静默复查',icon:CheckCheck}
    case 'record':return {text:'已核对',icon:Clock3}
  }
}
function Check({item:r}:{item:ReviewEntry}){
  const {icon:Icon,text}=rowInfo(r)
  const activity=r.area==='studio'?'持续复算':'主动调查'
  return <li>
    <a className={'rv-entry rv-'+r.decision} href={reviewLink(r)}>
      <span className="rv-dot" aria-hidden="true"><Icon size={17}/></span>
      <div>
        <div className="rv-stamp"><span>{activity}</span><time dateTime={r.at}>{formats.format(new Date(r.at))}</time></div>
        <strong>{r.title}</strong>
        <div className="rv-result">
          <span>{text}</span>
          {r.changed&&<span>{r.area==='studio'?'结果变化':'发现变化'}</span>}
          {r.limited&&<span className="rv-limited"><TriangleAlert size={13}/>有资料需核实</span>}
        </div>
      </div>
      <ChevronRight size={16} aria-hidden="true"/>
    </a>
  </li>
}

function include(v:ReviewEntry,filter:Filter){
  if(filter==='limited')return v.limited
  if(filter==='notice')return v.decision==='notice'||v.decision==='due'
  return filter==='all'||v.decision===filter
}

function Log({actor,revision}:{actor:Actor;revision:number}){
  const [request,reload]=useState(0)
  const [status,set]=useState<ReviewFeed|'error'>()
  const [filter,choose]=useState<Filter>('all')
  useEffect(()=>{
    const stop=new AbortController()
    async function load(){
      try{
        const response=await workspaceFetch('/v1/today/reviews',{
          cache:'no-store',headers:{'x-session-revision':String(revision)},
          signal:AbortSignal.any([stop.signal,AbortSignal.timeout(10000)])
        })
        if(!response.ok)throw Error()
        const data:ReviewFeed=await response.json()
        if(data?.actor!==actor||!Array.isArray(data.entries))throw Error()
        if(!stop.signal.aborted)set(data)
      }catch{if(!stop.signal.aborted)set('error')}
    }
    void load()
    return ()=>stop.abort()
  },[request,revision,actor])
  const refresh=()=>{set(undefined);reload(n=>n+1)}
  if(!status)return <p className="rv-feedback" role="status">正在读取本岗复查记录…</p>
  if(status==='error')return <div className="rv-feedback">
    <p role="alert">暂时读不到当前岗位的记录，请检查工作区连接。</p>
    <button className="btn" onClick={refresh}>重新读取</button>
  </div>
  const shown=status.entries.filter(item=>include(item,filter))
  return <section className="rv-log" aria-label="本岗复查明细">
    <div className="rv-intro"><p>仅列出持续跟进中保留的{status.more?'最近 30 次':''}核对。静默表示本轮没有新增提醒，资料仍可能有变化。</p>
      <button className="icon" onClick={refresh} title="刷新记录" aria-label="刷新记录"><RefreshCw size={16}/></button>
    </div>
    <div className="rv-filters" role="group" aria-label="筛选复查记录">
      {(Object.keys(labels) as Filter[]).map(key=>
        <button key={key} aria-pressed={key===filter} onClick={()=>choose(key)}>{labels[key]}</button>)}
    </div>
    {shown.length?<ol>{shown.map(item=><Check key={item.area+item.id+item.at} item={item}/>)}</ol>:
      <div className="rv-feedback"><p role="status">{filter==='all'?'当前没有可回看的复查。':'当前没有符合筛选条件的记录。'}</p>
        {filter!=='all'&&<button className="btn" onClick={()=>choose('all')}>显示全部</button>}</div>}
  </section>
}

export function ReviewLog({actor,revision}:{actor:Actor;revision:number}){
  const [open,set]=useState(false)
  return <>
    <button className="rv-open" type="button" onClick={()=>set(true)} aria-haspopup="dialog">
      <History size={16}/>查看复查记录<ChevronRight size={15}/>
    </button>
    {open&&<Overlay title="复查记录" sub="后台跟进" close={()=>set(false)}>
      <Log actor={actor} revision={revision}/>
    </Overlay>}
  </>
}
