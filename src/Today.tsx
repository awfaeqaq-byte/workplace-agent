import {useCallback,useEffect,useRef,useState} from 'react'
import {ArrowRight,ArrowUpRight,Factory,Globe2,Info,Link2,MessagesSquare,Monitor,Radar,RefreshCw,Table2,Users,Video} from 'lucide-react'
import type {Snapshot} from '../shared/today.ts'
import {people,type Actor} from '../shared/flows.ts'
import type {TeamIdentity} from '../shared/team.ts'
import {offerWatch} from './watch-intent.ts'
import {InspectionButton} from './Inspection.tsx'
import {Briefing,BriefingDialog} from './Briefing.tsx'
import {AgencyOverview} from './AgencyLive.tsx'
import {AgencyChoose} from './AgencyChoose.tsx'
import {periodLabels,type BriefPeriod} from '../shared/briefing-window.ts'
import {meetingEntry} from './meeting-intent.ts'
import {chatEntry,containsPrivateGoal,planGoal,reviewEntry,type GoalChoice} from './workbench-intent.ts'
import {openDowntimeSample,sendToStudio} from './studio-client.ts'
import {Loading} from './ui.tsx'
import {onTaskChange} from './runtime-changes.ts'
import {readOverview,openItems} from './overview.ts'
import {productionSample} from './workspace-samples.ts'
import {editorMemory,workspaceOwner} from './workspace-intent.ts'
import {ActivityBoard,Followups,time} from './TodayBoard.tsx'
import './today.css'

type Props={actor:Actor;rev:number;team?:TeamIdentity}
const offices:Partial<Record<Actor,string>>={boss:'星核 · 经营管家',lin:'销售管家',buyer:'采购管家',finance:'财务管家',legal:'法务管家',
  approver:'审批管家',zhou:'销售管家',chen:'销售管家',head:'销售管家',director:'我的管家'}
const links=[
  {icon:Video,label:'邀请参加会议',note:'听取决定并跟进',to:'#/meeting-desk'},
  {icon:Monitor,label:'打开管家电脑',note:'浏览网页、处理文件',to:'#/assistant?computer=1'},
  {icon:Link2,label:'对接企业系统',note:'接收事件、核实回执',to:'#/bridge'},
  {icon:Users,label:'联系其他岗位',note:'只分享选定的内容',to:'#/handoff'}
]
const modes={auto:'自动选择',live:'持续跟进',studio:'一次分析'}
const unsent=editorMemory<{goal:string;choice:GoalChoice}>()

function routeHint(route:ReturnType<typeof planGoal>){
  switch(route.kind){
    case 'briefing':return {next:'看简报',Icon:Radar,note:'查看'+periodLabels[route.period]+'的本岗跟进记录。不调用模型，也不修改任务。'}
    case 'disabled':return {next:'下一步',Icon:Info,note:route.reason}
    case 'meeting':return {next:'核对会议',Icon:Video,note:route.entry.url?
      '会议管家只接收邀请链接。入会和收音均需另行确认。':
      route.entry.mode==='minutes'?'在会议管家核对原话，先在本机整理。':'前往会议管家选择声音来源，确认后才开始听会。'}
    case 'chat':return route.web?{next:'核对网页',Icon:Globe2,note:'前往对话预览网页操作，发送前不会访问网站。'}:
      {next:'带入对话',Icon:MessagesSquare,note:'先带入对话草稿，再由你决定是否发送。'}
    case 'review':return {next:'核对网址',Icon:Globe2,note:'先填入浏览器工作区，确认后才访问网址。'}
    case 'live':return {next:'选跟进来源',Icon:Radar,note:'在主动调查中选择资料、复查周期和提醒条件。'}
    case 'studio':return {next:'选分析资料',Icon:Table2,note:'在执行中心添加数据、检查方法，再运行这一次。'}
  }
}

function Greeting({data,team}:{data:Snapshot;team?:TeamIdentity}) {
  const clock=new Date(data.at)
  const hour=clock.getHours()
  const salutation=hour<5?'夜深了':hour<11?'早上好':hour<14?'中午好':hour<18?'下午好':'晚上好'
  const actor=data.actor
  const focus=openItems(data.focus).length
  const duties=data.metrics.live+data.metrics.tracking
  const pending=data.counts.waiting
  const line=[focus&&focus+' 件事等你处理',pending&&pending+' 项等待回复',duties&&duties+' 项持续跟进中'].filter(Boolean).join('，')
  return <div className={'td-head'+(hour<5||hour>=18?' td-late':'')}>
    <div>
      <span>{clock.toLocaleDateString('zh-CN',{month:'long',day:'numeric',weekday:'long'})}
        <i aria-hidden="true"/>{offices[actor]??'个人管家'}{team?' · '+team.name:''}</span>
      <h1>{salutation}{actor!=='director'&&!team?'，'+people[actor][0]:''}</h1>
      <p>{line?line+'。':data.history.length?'待办已清空，最近的进展都在下方。':'交代一件事，我来查资料、算数据，或持续跟进。'}</p>
    </div>
  </div>
}
function Composer({actor,rev,allowComputer}:{actor:Actor;rev:number;allowComputer:boolean}) {
  const [owner]=useState(workspaceOwner)
  const [stored]=useState(()=>unsent.read(owner))
  const [briefing,showBriefing]=useState<BriefPeriod>()
  const [goal,write]=useState(stored?.goal??'')
  const [choice,pick]=useState<GoalChoice>(stored?.choice??'auto')
  const update=(value:string,mode:GoalChoice)=>{
    write(value);pick(mode)
    unsent.save(owner,value.trim()&&!containsPrivateGoal(value)?{goal:value,choice:mode}:undefined)
  }
  const text=goal.trim()
  const route=planGoal(text,choice,allowComputer)
  const {next,Icon,note}=routeHint(route)
  const enough=route.kind!=='disabled'
  return <section className="td-start" aria-label="委托新任务">
    <form className="td-composer" onSubmit={e=>{
      e.preventDefault()
      if(route.kind==='disabled'||owner!==workspaceOwner())return
      unsent.save(owner,undefined)
      switch(route.kind){
        case 'briefing':showBriefing(route.period);write('');break
        case 'meeting':meetingEntry.offer(route.entry);location.hash='/meeting-desk';break
        case 'chat':chatEntry.offer({text});location.hash='/assistant';break
        case 'review':reviewEntry.offer({address:route.address});location.hash='/desk';break
        case 'live':offerWatch(route.draft,rev,actor);break
        case 'studio':sendToStudio(text,actor,rev);break
      }
    }}>
      <div className="td-label"><img src="/nexus.svg" width="22" height="22" alt=""/>交给管家
        <span>{goal.length>=260?goal.length+' / 300':'确认后才开始'}</span></div>
      <textarea aria-label="交代新任务" aria-describedby={note?'td-route':undefined} maxLength={300} rows={2} value={goal} onChange={e=>update(e.target.value,choice)}
        onKeyDown={e=>{
          if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)&&!e.nativeEvent.isComposing&&!e.repeat){
            e.preventDefault()
            e.currentTarget.form?.requestSubmit()
          }
        }} placeholder={choice==='live'?'想让我跟进什么？比如，每天核对最新报价与设备表现':
          choice==='studio'?'说说你要的结果，比如，按产线汇总停机分钟':'查网页、整理会议，或持续跟进一件事…'}/>
      {note&&<div id="td-route" role="status" className={'td-route'+(enough?'':' td-problem')}>
        <Icon size={16} aria-hidden="true"/><span>{note}</span>
      </div>}
      {choice==='live'&&<AgencyChoose text={text} revision={rev}/>}
      <div className="td-actions">
        <div role="group" aria-label="任务类型" className="nx-segmented" data-segment-count={3} data-segment-index={['auto','live','studio'].indexOf(choice)}>{(Object.keys(modes) as GoalChoice[]).map(k=>
          <button type="button" key={k} onClick={()=>update(goal,k)} aria-pressed={choice===k}>{modes[k]}</button>)}</div>
        <button className="td-next" aria-label="下一步" aria-describedby={note?'td-route':undefined} aria-keyshortcuts="Control+Enter Meta+Enter" title={next+' · ⌘ / Ctrl + Enter'}
          disabled={!enough}><span>{next}</span><ArrowRight size={17}/></button>
      </div>
    </form>
    {briefing&&<BriefingDialog initial={briefing} actor={actor} revision={rev} close={()=>showBriefing(undefined)}/>}
    <nav className="td-shortcuts" aria-label="常用操作">
      {links.filter(l=>allowComputer||!l.to.includes('assistant')).map(({icon:Icon,label,note,to})=>
        <a href={to} key={to} title={note}><Icon size={17}/><span>{label}</span></a>)}
    </nav>
  </section>
}

function Starter({actor,rev}:Props) {
  return <section className="td-examples">
    <div>
      <button type="button" onClick={()=>offerWatch({...productionSample,urls:[],minutes:60},rev,actor)}>
        <span className="td-purpose"><Factory size={17}/>持续调查</span><ArrowUpRight size={16}/>
        <span className="td-example-body"><strong>机械臂该换了吗？</strong><small>对照良品率、停机损失和新机报价，估算多久回本。</small></span>
      </button>
      <button type="button" onClick={()=>openDowntimeSample(actor,rev)}>
        <span className="td-purpose"><Table2 size={17}/>生成工具</span><ArrowUpRight size={16}/>
        <span className="td-example-body"><strong>哪条产线停机最久？</strong><small>从表格里汇总停机时间，核对后可保存为复算工具。</small></span>
      </button>
    </div>
  </section>
}
export function Today({actor,rev,team}:Props) {
  const [data,set]=useState<Snapshot>()
  const [problem,warn]=useState('')
  const [busy,loading]=useState(false)
  const request=useRef<AbortController|undefined>(undefined)
  const blocked=actor==='guest'||actor==='status'
  const load=useCallback(async(manual=false)=>{
    if(blocked||(!manual&&request.current))return
    request.current?.abort()
    const ctl=new AbortController()
    request.current=ctl
    if(manual)loading(true)
    try{
      const snapshot=await readOverview(actor,rev,ctl.signal)
      if(ctl.signal.aborted)return
      set(snapshot);warn('')
    }catch{
      if(ctl.signal.aborted)return
      // Never show previous duties under an uncertain identity. Keep a
      // non-sensitive reload action available to recover a lost connection.
      set(undefined);warn('暂时无法核实当前岗位的工作进度。请检查连接后重试。')
    }finally{
      if(request.current===ctl){request.current=undefined;loading(false)}
    }
  },[actor,rev,blocked])
  useEffect(()=>{
    const refresh=()=>{if(!document.hidden)void load()}
    const reread=()=>set(snapshot=>snapshot?{...snapshot}:snapshot)
    refresh()
    const unsubscribe=onTaskChange('notices',refresh,()=>!!request.current)
    const timer=setInterval(refresh,9500)
    document.addEventListener('visibilitychange',refresh)
    window.addEventListener('storage',reread)
    window.addEventListener('live-badges',reread)
    return ()=>{
      unsubscribe();clearInterval(timer);request.current?.abort();request.current=undefined
      document.removeEventListener('visibilitychange',refresh)
      window.removeEventListener('storage',reread)
      window.removeEventListener('live-badges',reread)
    }
  },[load])
  if(blocked)return <section className="panel no-access"><h2>当前身份没有个人工作台权限</h2><p>请使用已加入团队的岗位或切换本机演示身份。</p><a className="btn" href="#/team">成员与设备</a></section>
  if(!data&&!problem)return <Loading/>
  const allowComputer=!!team||actor==='director'||actor==='lin'
  const starter=data&&!data.history.length&&!data.next.length&&!data.running.length&&!data.focus.length&&!data.waiting.length
  return <div className="today">
    {data?<Greeting data={data} team={team}/>:<div className="td-error" role="alert">
      <span>{problem}</span><button className="btn" onClick={()=>void load(true)} disabled={busy}>重新读取</button></div>}
    <div className="td-grid">
      <div className="td-primary">
        <Composer actor={actor} rev={rev} allowComputer={allowComputer}/>
        {data&&data.metrics.live>0&&<AgencyOverview revision={rev}/>}
        {data&&<>
          <div className="td-section"><h2>{starter?'试试示例资料':'工作动态'}</h2>
            <div className="bf-actions">
            {(data.metrics.live>0||data.metrics.tracking>0)&&<Briefing key={actor+rev} actor={actor} revision={rev}/>}
            <button onClick={()=>void load(true)} aria-label="刷新" disabled={busy} title="刷新">
              <time dateTime={data.at}>{time(data.at)} 更新</time><RefreshCw size={14} className={busy?'spin':''}/>
            </button></div></div>
          {starter?<div className="td-board td-welcome">
            <Starter actor={actor} rev={rev}/>
            <InspectionButton rev={rev} kind="home" apply={sample=>offerWatch({...sample,urls:[],minutes:0,
              cadenceNote:'样表只包含四天的合成记录。请更换为你的资料，选择复查时间，再决定是否持续跟进。'},rev,actor)}/>
            <p>示例使用模拟数据。开始后，这里会显示进展和需要你确认的事项。</p>
          </div>:<ActivityBoard data={data}/>}
        </>}
      </div>
      {data&&<Followups data={data} team={!!team} allowComputer={allowComputer} revision={rev}/>}
    </div>
  </div>
}
