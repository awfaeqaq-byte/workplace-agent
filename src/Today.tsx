import {useCallback,useEffect,useRef,useState} from 'react'
import {ArrowRight,ArrowUpRight,ArrowUp,CalendarClock,Check,ChevronRight,Clock3,FileCheck2,Globe2,History,Inbox,Layers3,Link2,LoaderCircle,MessageSquare,Monitor,Radio,RefreshCw,ShieldCheck,Users,Video,Workflow} from 'lucide-react'
import {areas,type Attention,type Snapshot} from '../shared/today.ts'
import {people,type Actor} from '../shared/flows.ts'
import type {TeamIdentity} from '../shared/team.ts'
import {offerWatch,watchDraft} from './watch-intent.ts'
import {sendToStudio} from './studio-client.ts'
import {Loading} from './ui.tsx'
import './today.css'

const offices:Partial<Record<Actor,string>>={boss:'星核 · 经营管家',lin:'销售管家',buyer:'采购管家',finance:'财务管家',legal:'法务管家',
  approver:'审批管家',zhou:'销售管家',chen:'销售管家',head:'销售管家',director:'我的管家'}
const time=(s:string)=>new Date(s).toLocaleTimeString('zh-CN',{hour12:false,hour:'2-digit',minute:'2-digit'})
function when(s:string,at:string){
  const date=new Date(s)
  if(date.toDateString()===new Date(at).toDateString())return '今天 '+time(s)
  return (date.getMonth()+1)+' 月 '+date.getDate()+' 日 '+time(s)
}
const links=[
  {icon:Video,label:'邀请参加会议',note:'听取决定并跟进',to:'#/meeting-desk'},
  {icon:Monitor,label:'打开管家电脑',note:'浏览网页、处理文件',to:'#/assistant?computer=1'},
  {icon:Link2,label:'对接企业系统',note:'接收事件、核实回执',to:'#/bridge'},
  {icon:Users,label:'联系其他岗位',note:'只分享选定的内容',to:'#/handoff'}
]
const icons={meeting:Video,live:Radio,studio:Workflow,bridge:FileCheck2,handoff:Users,companion:Inbox}
function Card({item,at}:{item:Attention;at:string}){
  const Icon=icons[item.area]
  return <a className={'td-row td-'+item.level} href={item.href}><div className="td-glyph"><Icon size={18}/></div>
    <div><p>{areas[item.area]}<span>{when(item.at,at)}</span></p><strong>{item.title}</strong><small>{item.reason}</small></div>
    <ChevronRight size={16}/></a>
}
export function Today({actor,rev,team}:{actor:Actor;rev:number;team?:TeamIdentity}){
  const [data,set]=useState<Snapshot>()
  const [problem,warn]=useState('')
  const [goal,write]=useState('')
  const [recent,history]=useState(false)
  const [showMore,more]=useState(false)
  const [choice,pick]=useState<'auto'|'live'|'studio'>('auto')
  const [busy,loading]=useState(false)
  const newest=useRef(0)
  const ctrl=useRef(new AbortController())
  const blocked=actor==='guest'||actor==='status'
  const load=useCallback(async(manual=false)=>{
    if(blocked)return
    const mine=++newest.current
    if(manual)loading(true)
    const {signal}=ctrl.current
    try{
      const res=await fetch('/v1/today',{cache:'no-store',headers:{'x-session-revision':String(rev)},signal:AbortSignal.any([signal,AbortSignal.timeout(12000)])})
      const value=await res.json()
      if(mine!==newest.current||signal.aborted)return
      if(!res.ok||value.actor!==actor)throw Error()
      set(value);warn('')
    }catch{
      if(mine!==newest.current||signal.aborted)return
      set(undefined);warn('刚才的状态已过期，请检查服务和当前登录身份。')
    }finally{if(!signal.aborted&&mine===newest.current)loading(false)}
  },[actor,rev,blocked])
  useEffect(()=>{
    ctrl.current=new AbortController()
    const refresh=()=>{if(!document.hidden)void load()}
    refresh()
    const id=setInterval(refresh,9500)
    document.addEventListener('visibilitychange',refresh)
    return ()=>{clearInterval(id);ctrl.current.abort();document.removeEventListener('visibilitychange',refresh)}
  },[load])
  if(blocked)return <section className="panel no-access"><h2>当前身份没有个人工作台权限</h2><p>请使用已加入团队的岗位或切换本机演示身份。</p><a className="btn" href="#/team">成员与设备</a></section>
  if(problem)return <div className="panel no-access" role="alert"><p>{problem}</p><button className="btn" onClick={()=>void load(true)}>重新读取</button></div>
  if(!data)return <Loading/>
  const {metrics:m,counts,at}=data
  const suggested=watchDraft(goal)
  const tracking=choice==='live'||choice==='auto'&&!!suggested
  const active=m.live+m.tracking
  const rows=recent?data.history:data.focus
  const allowComputer=team||actor==='director'||actor==='lin'
  return <div className="today">
    <div className="td-head">
      <div><span>{new Date(at).toLocaleDateString('zh-CN',{weekday:'long',month:'long',day:'numeric'})}{team?' · '+team.name+' / '+people[actor][1]:' · 本机工作区'}</span>
        <h1>{offices[actor]??'我的管家'}</h1></div>
      <div className="td-stamp"><button className="btn" disabled={busy} onClick={()=>void load(true)}><RefreshCw size={14} className={busy?'spin':''}/>刷新</button>
        <small>{time(at)} 更新</small></div>
    </div>
    <div className="td-grid">
      <div className="td-primary">
        <form className="td-composer" onSubmit={e=>{
          e.preventDefault()
          const text=goal.trim()
          if(!text||text.length<2)return
          if(tracking)offerWatch(suggested??{goal:text,minutes:60,urls:[]},rev,actor)
          else sendToStudio(text,actor,rev)
        }}>
          <div className="td-label"><span className="td-symbol"><Layers3 size={16}/></span>交给管家<span>先确认资料和权限</span></div>
          <textarea aria-label="交代新任务" maxLength={300} rows={3} value={goal} onChange={e=>write(e.target.value)}
            placeholder="想让我处理什么，或持续关注哪件事？"/>
          <div className="td-actions">
            <div>{(['auto','live','studio'] as const).map((k,i)=><button type="button" key={k} onClick={()=>pick(k)} aria-pressed={choice===k}>{['自动选择','持续跟进','一次分析'][i]}</button>)}</div>
            <button className="td-next" aria-label="下一步" disabled={goal.trim().length<2}><span>{tracking?'选跟进来源':'选分析资料'}</span><ArrowUp size={18}/></button>
          </div>
        </form>
        <div className="td-shortcuts">
          {links.filter(l=>allowComputer||!l.to.includes('assistant')).map(({icon:Icon,label,note,to})=>
            <a href={to} key={to}><Icon size={19}/><span>{label}<small>{note}</small></span><ArrowUpRight size={14}/></a>)}
        </div>
        <section className="panel td-board">
          <header><div className="td-switch">
            <button onClick={()=>{history(false);more(false)}} aria-pressed={!recent}><Inbox size={17}/>需要你处理 <em>{data.focus.length}</em></button>
            <button onClick={()=>{history(true);more(false)}} aria-pressed={recent}><History size={17}/>最近完成</button></div>
            {counts.waiting>0&&<span className="td-waiting">另有 {counts.waiting} 项等待对方处理</span>}</header>
          {rows.length>0?<>
            {rows.slice(0,showMore?rows.length:4).map(i=><Card key={i.area+i.id} at={at} item={i}/>)}
            {rows.length>4&&<button className="td-more" onClick={()=>more(v=>!v)}>{showMore?'收起':'查看其余 '+(rows.length-4)+' 项'}</button>}
          </>:<div className="td-empty">
            <span>{recent?<History/>:<Check/>}</span>
            <div><h3>{recent?'还没有完成记录':'暂时没有需要确认的事项'}</h3>
              <p>{recent?'调查结果、工具返回和岗位回复会出现在这里。':active?'我会继续跟进。新的变化或到期事项会出现在这里。':'设置一项职责后，我会在有变化或需要你决定时提醒。'}</p></div>
          </div>}
        </section>
      </div>
      <aside className="td-rail">
        <section className="panel td-monitor">
          <header><h2><Radio size={18}/>后台跟进</h2><a href="#/live">查看职责 <ArrowRight size={13}/></a></header>
          <dl>{[['持续跟进',active],['累计检查',m.checks],['静默复查',m.silent]].map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
          {data.next.length>0?<div className="td-upcoming"><h3><CalendarClock size={15}/>接下来</h3>
            {data.next.slice(0,5).map((v,i)=><a key={i} href={v.href}><span>{v.busy?<><LoaderCircle size={14} className="spin"/>处理中</>:when(v.at,at)} · {v.kind}</span><b>{v.title}</b></a>)}
          </div>:<div className="td-onboard">
            <h3>从一份真实资料开始</h3>
            <p>选一份内部记录，或添加公开网址。设好复查时间，关掉网页也能继续跟进。</p>
            <a href="#/live"><Globe2 size={16}/>设置主动调查<ChevronRight size={15}/></a></div>}
          <footer><Clock3 size={13}/>{counts.working?counts.working+' 项任务正在排队或运行':'当前没有排队中的任务'}</footer>
        </section>
        <section className="panel td-quick">
          <a href="#/studio"><Workflow size={16}/>执行中心<small>{m.tools} 个可用工具</small><ChevronRight size={14}/></a>
          {allowComputer&&<a href="#/assistant"><MessageSquare size={16}/>和管家对话<small>{m.files} 份工作文件</small><ChevronRight size={14}/></a>}
          <a href="#/companion"><Inbox size={16}/>个人收件箱<small>{data.quiet?'勿扰时段':'记忆与偏好'}</small><ChevronRight size={14}/></a>
          <a href="#/team"><ShieldCheck size={16}/>{team?'已登录的设备':'建立团队'}<small>{team?'查看授权':'邀请同事'}</small><ChevronRight size={14}/></a>
        </section>
        <p className="td-note"><ShieldCheck size={15}/><span>只汇总当前岗位获准查看的事项。{team?'跨岗协作需要单独授权。':'可以建立独立团队，分配岗位和设备。'}</span></p>
      </aside>
    </div>
  </div>
}
