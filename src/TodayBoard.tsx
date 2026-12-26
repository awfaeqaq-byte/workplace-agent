import {useState} from 'react'
import {ArrowDownUp,ArrowRight,CalendarClock,CheckCheck,ChevronRight,Clock3,FileCheck2,Inbox,LoaderCircle,MessageSquare,Radio,Radar,Search,ShieldCheck,Users,Video,Workflow,Wrench,X} from 'lucide-react'
import {areas,type Attention,type Snapshot} from '../shared/today.ts'
import {openItems} from './overview.ts'
import {ReviewLog} from './ReviewLog.tsx'

export const time=(s:string)=>new Date(s).toLocaleTimeString('zh-CN',{hour12:false,hour:'2-digit',minute:'2-digit'})
function when(s:string,at:string) {
  const date=new Date(s)
  const current=new Date(at)
  if(date.toDateString()===current.toDateString())return '今天 '+time(s)
  current.setDate(current.getDate()+1)
  if(date.toDateString()===current.toDateString())return '明天 '+time(s)
  return (date.getMonth()+1)+' 月 '+date.getDate()+' 日 '+time(s)
}

const icons={meeting:Video,live:Radar,studio:Workflow,bridge:FileCheck2,handoff:Users,companion:Inbox}
function Card({item,at}:{item:Attention;at:string}) {
  const Icon=icons[item.area]
  return <a className={'td-row td-'+item.level} href={item.href}>
    <div className="td-glyph"><Icon size={18}/></div>
    <div><strong>{item.title}</strong>
      <small>{areas[item.area]}<i aria-hidden="true"/>{item.reason}</small></div>
    <time dateTime={item.at}>{when(item.at,at)}</time><ChevronRight size={16}/>
  </a>
}

const views = {focus:'需要你处理', running:'进行中', waiting:'等回复', history:'最近完成'}
const empty={
  focus:['暂时没有需要确认的事项','需要你确认或有新进展时，会在这里提醒。'],
  running:['当前没有正在执行的任务','管家开始调查或复算时，你能在这里看见进度。'],
  waiting:['没有等待回复的事项','跨岗请求和待核对的企业回执会在这里汇总。'],
  history:['还没有完成记录','这里保留最近 20 条结果，包括没有变化的复查。']
}
type View = keyof typeof views
export function ActivityBoard({data}:{data:Snapshot}) {
  const [picked,choose]=useState<View>()
  const [limit,more]=useState(5)
  const [query,filter]=useState('')
  const [oldest,reverse]=useState(false)
  const focus=openItems(data.focus)
  const view=picked??(focus.length?'focus':data.running.length?'running':data.waiting.length?'waiting':'focus')
  const records=view==='focus'?focus:data[view]
  const normalized=(s:string)=>s.normalize('NFKC').toLowerCase().trim()
  const term=normalized(query)
  const matching=term?records.filter(i=>normalized([areas[i.area],i.title,i.reason].join(' ')).includes(term)):records
  const visible=oldest?[...matching].sort((a,b)=>Date.parse(a.at)-Date.parse(b.at)):matching
  const sortLabel=(oldest?'恢复默认顺序':'按最早时间排序')
  return <section className="panel td-board" aria-label="工作动态">
    <header><div className="td-switch" role="group" aria-label="按进度查看">
      {(Object.keys(views) as View[]).map(key=>
        <button key={key} type="button" onClick={()=>{choose(key);more(5);filter('');reverse(false)}} aria-pressed={view===key}>
          {views[key]}{key==='focus'?<em>{focus.length}</em>:key!=='history'&&data[key].length>0?<span>{data[key].length}</span>:null}
        </button>)}
    </div></header>
    {(records.length>5||!!query||oldest)&&<div className="td-filter">
      <label><Search size={15}/><input aria-label="筛选当前事项" placeholder="按标题、岗位或进展筛选" value={query} maxLength={90}
        onChange={e=>{choose(view);filter(e.target.value);more(5)}}/></label>
      {query&&<button type="button" aria-label="清空筛选" className="icon" onClick={()=>filter('')}><X size={15}/></button>}
      <button type="button" title={sortLabel} aria-label={sortLabel} className="icon" aria-pressed={oldest} onClick={()=>{choose(view);reverse(!oldest)}}><ArrowDownUp size={16}/></button>
    </div>}
    {visible.length>0?<>
      {visible.slice(0,limit).map(item=><Card key={item.href+'-'+item.id} at={data.at} item={item}/>)}
      {visible.length>5&&<button type="button" className="td-more" onClick={()=>more(limit>=visible.length?5:limit+10)}>
        {limit>=visible.length?'收起':'再看 '+Math.min(10,visible.length-limit)+' 项'}</button>}
    </>:<div className="td-empty">
      {term?<Search size={30}/>:view==='focus'?<CheckCheck size={30}/>:<Clock3 size={27}/>}
      <div><h3>{term?'没有符合条件的事项':empty[view][0]}</h3>
        <p>{term?'换个关键词，或者清空筛选条件。':empty[view][1]}</p></div>
      {view==='waiting'&&!term&&<a href="#/handoff">发起岗位协作 <ArrowRight size={14}/></a>}
      {view==='focus'&&!term&&data.history.length>0&&<button className="text-button" onClick={()=>{choose('history');more(5);reverse(false)}}>查看最近完成 <ArrowRight size={14}/></button>}
    </div>}
  </section>
}

type Props={data:Snapshot;team:boolean;allowComputer:boolean;revision:number}
export function Followups({data,team,allowComputer,revision}:Props) {
  const [expanded,expand]=useState(false)
  const {metrics:m,next,at,counts}=data
  const active=m.live+m.tracking
  return <aside className="td-rail" aria-label="后台与授权">
    <section className="panel td-monitor">
      <header><h2><Radio size={19}/>后台跟进</h2><a href="#/live">查看职责 <ArrowRight size={14}/></a></header>
      {(active>0||m.checks>0)&&<dl>{[['持续跟进',active],['累计检查',m.checks],['静默复查',m.silent]].map(([label,value])=>
        <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>}
      {m.checks>0&&<ReviewLog actor={data.actor} revision={revision}/>}
      {next.length>0?<div className="td-upcoming">
        <h3><CalendarClock size={16}/>接下来</h3>
        {next.slice(0,expanded?next.length:4).map((v,i)=><a key={v.href+v.kind+i} href={v.href}>
          <span>{v.busy?<><LoaderCircle size={14} className="spin"/>处理中</>:<>
            {v.at<at&&<strong>已到期 · </strong>}<time dateTime={v.at}>{when(v.at,at)}</time></>} · {v.kind}</span>
          <b>{v.title}</b>
        </a>)}
        {next.length>4&&<button className="td-more" aria-expanded={expanded} onClick={()=>expand(!expanded)}>
          {expanded?'收起计划':'查看其余 '+(next.length-4)+' 项计划'}</button>}
      </div>:<div className="td-onboard">
        {active?<><h3>当前没有排定的复查</h3><p>查看职责的最近检查结果，核实是否要更新来源。</p></>:
          <><ol className="td-steps">
            <li><FileCheck2 size={16}/>选择内部记录或公开网页</li>
            <li><Clock3 size={16}/>约定多久查一次、何时提醒</li>
            <li><CheckCheck size={16}/>有新进展时，回到这里核对依据</li>
          </ol><p>本机服务运行时，关掉网页也会继续检查。</p></>}
        <a href="#/live"><Radar size={16}/>{active?'查看调查状态':'设置主动调查'}<ArrowRight size={15}/></a>
      </div>}
      {counts.working>0&&<footer><Clock3 size={14}/>{counts.working} 项任务正在排队或运行</footer>}
    </section>
    {data.reuse.length>0&&<section className="panel td-reuse">
      <h2><Wrench size={17}/>可以留下的方法</h2>
      {data.reuse.map(v=><a href={'#/studio?run='+v.id} key={v.id}>
        <b>{v.title}</b><span>近 30 天算过 {v.versions} 份不同数据，查看并决定是否保存</span>
        <ChevronRight size={16}/>
      </a>)}
    </section>}
    <section className="td-quick" aria-label="个人空间">
      <a href="#/studio"><Workflow size={17}/>执行中心<small>{m.tools?m.tools+' 个可用工具':'分析资料'}</small><ChevronRight size={14}/></a>
      {allowComputer&&<a href="#/assistant"><MessageSquare size={17}/>和管家对话<small>{m.files?m.files+' 份工作文件':'写作与浏览'}</small><ChevronRight size={14}/></a>}
      <a href="#/companion"><Inbox size={17}/>个人收件箱<small>{data.quiet?'勿扰时段':'记忆与偏好'}</small><ChevronRight size={14}/></a>
      <a href="#/team"><ShieldCheck size={17}/>{team?'已登录的设备':'建立团队'}<small>{team?'查看授权':'邀请同事'}</small><ChevronRight size={14}/></a>
    </section>
    <p className="td-note"><ShieldCheck size={15}/>仅汇总当前岗位有权查看的事项。</p>
  </aside>
}
