import {useCallback,useEffect,useRef,useState} from 'react'
import {ArrowRight,ArrowUpRight,Factory,Link2,Monitor,RefreshCw,Table2,Users,Video} from 'lucide-react'
import type {Snapshot} from '../shared/today.ts'
import {people,type Actor} from '../shared/flows.ts'
import type {TeamIdentity} from '../shared/team.ts'
import {offerWatch,watchDraft} from './watch-intent.ts'
import {openDowntimeSample,sendToStudio} from './studio-client.ts'
import {Loading} from './ui.tsx'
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
type Choice=keyof typeof modes
const unsent=editorMemory<{goal:string;choice:Choice}>()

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
  const [goal,write]=useState(stored?.goal??'')
  const [choice,pick]=useState<Choice>(stored?.choice??'auto')
  const update=(value:string,mode:Choice)=>{
    write(value);pick(mode)
    unsent.save(owner,value.trim()?{goal:value,choice:mode}:undefined)
  }
  const text=goal.trim()
  const suggested=watchDraft(text)
  const tracking=choice==='live'||choice==='auto'&&!!suggested
  const enough=text.length>=2
  const next=!enough&&choice==='auto'?'下一步':tracking?'选跟进来源':'选分析资料'
  return <section className="td-start" aria-label="委托新任务">
    <form className="td-composer" onSubmit={e=>{
      e.preventDefault()
      if(!enough)return
      unsent.save(owner,undefined)
      if(tracking)offerWatch(suggested??{goal:text,minutes:60,urls:[]},rev,actor)
      else sendToStudio(text,actor,rev)
    }}>
      <div className="td-label"><img src="/nexus.svg" width="22" height="22" alt=""/>交给管家
        <span>{goal.length>=260?goal.length+' / 300':'确认后才开始'}</span></div>
      <textarea aria-label="交代新任务" maxLength={300} rows={2} value={goal} onChange={e=>update(e.target.value,choice)}
        onKeyDown={e=>{
          if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)&&!e.nativeEvent.isComposing&&!e.repeat){
            e.preventDefault()
            e.currentTarget.form?.requestSubmit()
          }
        }} placeholder={choice==='live'?'想让我跟进什么？比如，每天核对最新报价与设备表现':
          choice==='studio'?'说说你要的结果，比如，按产线汇总停机分钟':'你想让我做什么？'}/>
      <div className="td-actions">
        <div role="group" aria-label="任务类型">{(Object.keys(modes) as Choice[]).map(k=>
          <button type="button" key={k} onClick={()=>update(goal,k)} aria-pressed={choice===k}>{modes[k]}</button>)}</div>
        <button className="td-next" aria-label="下一步" aria-keyshortcuts="Control+Enter Meta+Enter" title={next+' · ⌘ / Ctrl + Enter'}
          disabled={!enough}><span>{next}</span><ArrowRight size={17}/></button>
      </div>
    </form>
    <nav className="td-shortcuts" aria-label="常用操作">
      {links.filter(l=>allowComputer||!l.to.includes('assistant')).map(({icon:Icon,label,note,to})=>
        <a href={to} key={to} title={note}><Icon size={17}/><span>{label}</span></a>)}
    </nav>
  </section>
}

function Starter({actor,rev}:Props) {
  return <section className="td-examples">
    <h2>试试示例资料</h2>
    <div>
      <button type="button" onClick={()=>offerWatch({...productionSample,urls:[],minutes:60},rev,actor)}>
        <Factory size={20}/><span><strong>机械臂该换了吗？</strong><small>结合良品率、停机损失和新机报价持续调查</small></span><ArrowUpRight size={16}/>
      </button>
      <button type="button" onClick={()=>openDowntimeSample(actor,rev)}>
        <Table2 size={20}/><span><strong>哪条产线停机最久？</strong><small>汇总停机分钟，验证后可保存为工具</small></span><ArrowUpRight size={16}/>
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
    const timer=setInterval(refresh,9500)
    document.addEventListener('visibilitychange',refresh)
    window.addEventListener('storage',reread)
    window.addEventListener('live-badges',reread)
    return ()=>{
      clearInterval(timer);request.current?.abort();request.current=undefined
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
        {data&&<>
          <div className="td-section"><h2>工作动态</h2>
            <button onClick={()=>void load(true)} aria-label="刷新" disabled={busy} title="刷新">
              <time dateTime={data.at}>{time(data.at)} 更新</time><RefreshCw size={14} className={busy?'spin':''}/>
            </button></div>
          <ActivityBoard data={data}/>
          {starter&&<Starter actor={actor} rev={rev}/>}
        </>}
      </div>
      {data&&<Followups data={data} team={!!team} allowComputer={allowComputer}/>}
    </div>
  </div>
}
