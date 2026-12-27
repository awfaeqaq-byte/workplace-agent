import {useEffect,useState} from 'react'
import {Activity,ArrowUpRight,ChevronDown,FileBarChart,RefreshCw,TriangleAlert} from 'lucide-react'
import type {Actor} from '../shared/flows.ts'
import type {BriefRound,ReviewBriefing} from '../shared/today.ts'
import {periodLabels,type BriefPeriod} from '../shared/briefing-window.ts'
import {isCalendarZone} from '../shared/live-calendar.ts'
import {workspaceFetch,workspaceOwner} from './workspace-intent.ts'
import {briefHint,briefLabel,briefRows,briefTotals,roundNames,type BriefRow} from './briefing.ts'
import {reviewLink} from './review-link.ts'
import {Overlay} from './ui.tsx'
import './briefing.css'

type Props={actor:Actor;revision:number;startWatch?:()=>void}
type Filter='all'|'notified'|'issue'|'empty'
const format=new Intl.DateTimeFormat('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false})
const stamp=(at:string)=>format.format(new Date(at))
const precise=new Intl.DateTimeFormat('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false})
function roundTime(row:BriefRow,v:BriefRound){
  const time=precise.format(new Date(v.at))
  const duplicate=row.rounds.some(o=>o!==v&&precise.format(new Date(o.at))===time)
  return duplicate?time+v.at.slice(19,23):time
}
const kind=(v:BriefRound)=>v.limited?'risk':v.decision==='due'||v.decision==='notice'?'alert':v.changed?'changed':'regular'
const toRound=(row:BriefRow,r:BriefRound)=>reviewLink({area:row.area,id:row.id,at:r.at})

function Subject({item:r}:{item:BriefRow}){
  const target=(r.area==='live'?'#/live?job=':'#/studio?watch=')+encodeURIComponent(r.id)
  const showReminder=r.notice&&r.notice!==r.latest
  const area=r.area==='live'?'主动调查':'持续复算'
  const hint=briefHint(r)
  return <li className="bf-subject">
    <header><span>{area}{r.state==='busy'&&r.latest?' · 正在处理新一轮':''}</span>
      <strong className={r.issue?'risk':r.notice?'alert':''}>{!r.latest&&r.capped?'本期记录可能已轮换':briefLabel(r)}</strong>
    </header>
    <h3>{r.title}</h3>
    {hint&&<p className="bf-hint">{showReminder&&!r.issue&&<span>上次提醒</span>}{hint}</p>}
    <div className="bf-links">
      {r.state==='failed'||!r.latest?<a href={target}>查看当前状态 <ArrowUpRight size={14}/></a>:
        <a href={toRound(r,r.latest)}>最近核对 {stamp(r.latest.at)} <ArrowUpRight size={14}/></a>}
      {showReminder&&r.notice&&<a href={toRound(r,r.notice)}>上次提醒 {stamp(r.notice.at)} <ArrowUpRight size={14}/></a>}
    </div>
    {r.prior>0&&<p>另有 {r.prior} 轮对应旧目标或原文件，未计入当前资料。</p>}
    {!!r.rounds.length&&<details>
      <summary>
        <span aria-hidden className="bf-track">{[...r.rounds].reverse().map((v,i)=><i key={i} className={kind(v)}/>)}</span>
        <span>{r.rounds.length} 轮{r.quiet?' · '+r.quiet+' 静默':''}{r.changes?' · '+r.changes+' 有变化':''}{r.limited?' · '+r.limited+' 需核实':''}</span>
        <ChevronDown size={15}/>
      </summary>
      <ol>{r.rounds.map((v,i)=><li key={v.at+i}>
        <a href={toRound(r,v)}>
          <time dateTime={v.at}>{roundTime(r,v)}</time>
          <span>{roundNames[v.decision]}{v.changed?' · 有变化':''}{v.limited?' · 资料需核实':''}</span>
          <ArrowUpRight size={14}/>
        </a>
      </li>)}</ol>
    </details>}
  </li>
}

function Content({data,refresh,period,zone,startWatch}:{data:ReviewBriefing;refresh:()=>void;period:BriefPeriod;zone:string;startWatch?:()=>void}){
  const [filter,select]=useState<Filter>('all')
  const [limit,more]=useState(8)
  // Busy and failed describe the live queue now. Do not attribute them to
  // last night's checks or count them as incidents in a historical shift.
  const past=period==='yesterday'||period==='night'
  const rows=briefRows(past?data.subjects.map(item=>({...item,state:'watching'})):data.subjects),totals=briefTotals(rows)
  const partial=rows.some(r=>r.capped)
  const shown=rows.filter(r=>filter==='all'||(filter==='issue'?r.issue:filter==='notified'?r.notice:!r.latest))
  const title=totals.issues?'优先核实 '+totals.issues+' 项':totals.notified?totals.notified+' 项曾有提醒':
    totals.checked?'已核对 '+totals.checked+' 项':partial?'本期记录可能已轮换':'没有保留的本期核对结果'
  const filters:[Filter,string,number][]=[
    ['all','全部',rows.length],['issue','需核实',totals.issues],['notified','曾提醒',totals.notified],['empty','暂无结果',totals.empty]
  ]
  return <section className="bf-content">
    <div className="bf-stamp">
      <time dateTime={data.at}>{stamp(data.start)} 至 {stamp(data.at)}{period!=='recent'&&' · '+zone}</time>
      <button type="button" className="text-button" onClick={refresh}><RefreshCw size={14}/>更新简报</button>
    </div>
    <div className="bf-lead">
      {totals.issues?<TriangleAlert size={23}/>:<Activity size={23}/>}
      <div><h3>{title}</h3>
        <p>{rows.length} 项跟进中，{totals.checked} 项有记录。保留 {totals.rounds} 轮核对，其中 {totals.quiet} 轮静默。</p>
      </div>
    </div>
    {(partial||data.more)&&<p className="bf-limit" role="note">
      {partial&&'部分事项已达到记录保留上限，实际核对次数可能更多。'}
      {data.more&&'每类只列出前 100 项，以下统计仅覆盖列出的事项。'}
    </p>}
    {!rows.length&&<p className="bf-empty">本岗目前没有跟进中的调查或复算。{startWatch?<button className="text-button" type="button" onClick={startWatch}>开始跟进</button>:<a href="#/live">打开主动调查 <ArrowUpRight size={14}/></a>}</p>}
    {rows.length>0&&<>
      <div className="bf-filter" role="group" aria-label="筛选简报">
        {filters.map(([key,label,n])=><button type="button" key={key} aria-pressed={filter===key}
          onClick={()=>{select(key);more(8)}}>{label} <span>{n}</span></button>)}
      </div>
      <ul className="bf-list">{shown.slice(0,limit).map(row=><Subject key={row.area+row.id} item={row}/>)}</ul>
      {!shown.length&&<p className="bf-empty" role="status">没有符合此条件的跟进。<button className="text-button" onClick={()=>select('all')}>查看全部</button></p>}
      {shown.length>limit&&<button className="btn" onClick={()=>more(limit+8)}>再看 {Math.min(shown.length-limit,8)} 项</button>}
    </>}
    <footer>
      仅统计本岗仍在跟进的调查和复算。{past?'仅回顾所选时段，不计当前队列状态。':'需核实包括最近检查失败或最新资料有缺口。'}曾提醒包含到期复核，后续静默不表示已办结。
      每项调查最多保留 10 轮，复算最多 12 轮。查看时以原记录为准。
    </footer>
  </section>
}

function Brief({actor,revision,period,zone,startWatch}:Props&{period:BriefPeriod;zone:string}){
  const [data,receive]=useState<ReviewBriefing|'error'>()
  const [id,update]=useState(0)
  const refresh=()=>{receive(undefined);update(n=>n+1)}
  useEffect(()=>{
    const owner=workspaceOwner()
    let current:AbortController|undefined
    async function load(){
      current?.abort()
      current=undefined
      receive(undefined)
      if(document.hidden)return
      if(owner!==workspaceOwner()){receive('error');return}
      const ctrl=new AbortController()
      current=ctrl
      try{
        const query=period==='recent'?'':'?'+new URLSearchParams({period,zone})
        const res=await workspaceFetch('/v1/today/briefing'+query,{headers:{'x-session-revision':String(revision)},
          cache:'no-store',redirect:'error',signal:AbortSignal.any([ctrl.signal,AbortSignal.timeout(12000)])})
        if(!res.ok)throw Error()
        const report:ReviewBriefing=await res.json()
        if(report?.actor!==actor||!Array.isArray(report.subjects)||workspaceOwner()!==owner)throw Error()
        if(!ctrl.signal.aborted)receive(report)
      }catch{if(!ctrl.signal.aborted)receive('error')}
    }
    void load()
    document.addEventListener('visibilitychange',load)
    window.addEventListener('offline',load)
    window.addEventListener('online',load)
    return ()=>{
      current?.abort()
      document.removeEventListener('visibilitychange',load)
      window.removeEventListener('offline',load)
      window.removeEventListener('online',load)
    }
  },[actor,revision,id,period,zone])
  if(!data)return <p className="bf-empty" role="status">正在核对本岗记录…</p>
  if(data==='error')return <div className="bf-empty" role="alert">
    暂时无法核对工作区和岗位。请确认连接后重试。
    <button className="btn" onClick={refresh}>重新读取简报</button>
  </div>
  return <Content data={data} startWatch={startWatch} refresh={refresh} period={period} zone={zone}/>
}

export function BriefingDialog({initial,close,...props}:Props&{initial:BriefPeriod;close:()=>void}){
  const [period,select]=useState(initial)
  return <Overlay title={periodLabels[period]+'简报'} sub="我的后台跟进" wide close={close}>
    <BriefingBody {...props} initial={period} onPeriod={select}/>
  </Overlay>
}

export function BriefingBody({initial,onPeriod,...props}:Props&{initial:BriefPeriod;onPeriod?:(value:BriefPeriod)=>void}){
  const [period,choose]=useState(initial)
  function select(value:BriefPeriod){choose(value);onPeriod?.(value)}
  const [zone]=useState(()=>Intl.DateTimeFormat().resolvedOptions().timeZone)
  const supported=isCalendarZone(zone)
  return <>
    <div className="bf-window">
      <div role="group" aria-label="选择简报时段" className="bf-period">
        {(Object.keys(periodLabels) as BriefPeriod[]).map(k=>
          <button type="button" key={k} aria-pressed={period===k} onClick={()=>select(k)}>{periodLabels[k]}</button>)}
      </div>
      {period==='night'&&<p>昨晚 20:00 到今早 08:00 前，未到 08:00 时只统计到现在。</p>}
    </div>
    {period!=='recent'&&!supported?<p className="bf-empty" role="alert">无法确定本机时区，请改看最近 24 小时。</p>:
      <Brief {...props} key={props.actor+'/'+props.revision+'/'+period} period={period} zone={zone}/>}
  </>
}

export function Briefing(props:Props){
  const [open,show]=useState(false)
  return <>
    <button type="button" className="bf-open" aria-haspopup="dialog" onClick={()=>show(true)}><FileBarChart size={15}/>24 小时简报</button>
    {open&&<BriefingDialog {...props} initial="recent" close={()=>show(false)}/>}
  </>
}
