import {useLayoutEffect,useRef,useState,type ReactNode,type RefObject} from 'react'
import {
  ArrowRight,ArrowUp,ArrowUpRight,ChartNoAxesCombined,ChevronDown,Clock3,
  Database,FileCheck2,Globe2,ListChecks,ListTodo,Mail,MessagesSquare,Monitor,Radar,
  RefreshCw,Search,Square,Table2,Terminal,TrendingUp,Workflow,Wrench,X,FileAudio,Video,Plus,
  type LucideIcon,
} from 'lucide-react'
import {periodLabels,type BriefPeriod} from '../shared/briefing-window.ts'
import {sources,type Engine,type Source,type Turn} from '../shared/chat.ts'
import {localSearchSite,nativeSearchSite,type WebTask} from '../shared/web-intent.ts'
import {draftIssue,limits,watchInput,type ChatMode} from './chat-draft.ts'
import {watchDraft} from './watch-intent.ts'
import {calendarLabel} from '../shared/live-calendar.ts'
import {chatMeeting} from './meeting-intent.ts'
import {runtimeLabels,workNames,type HomeWork,type RuntimeView} from './home-action.ts'
import type {DesktopIntent} from '../shared/desktop.ts'
import type {BrowseChoice} from './desktop-navigation.ts'
import {ChatDictation} from './ChatDictation.tsx'
import {PairLocal} from './PairLocal.tsx'
import {NexusSelect,NexusOption} from './NexusSelect.tsx'


const suggestions=[
  {icon:Mail,title:'跟进老客户',label:'查历史询价，起草回访邮件',prompt:'查一下远川设备二号线的历史询价，帮我写一封简短的回访邮件。'},
  {icon:ListChecks,title:'整理会议待办',label:'列出负责人和截止时间',prompt:'把交期评审整理成一份按人分工的待办清单，标出最后确认的时间。'},
  {icon:TrendingUp,title:'核对一笔毛利',label:'对照运价和成本，解释差额',prompt:'乙线毛利为什么只有 800 元？帮我核对一下计算过程。'},
]
const personal=[
  {icon:ListChecks,title:'整理我的记录',label:'提炼行动、时间和待核问题',prompt:'请从下面的记录中提取行动、时间和缺口。'},
  {icon:Mail,title:'准备内部回复',label:'梳理重点，起草一封回复',prompt:'整理成简短的内部回复，不直接发送。'},
  {icon:FileCheck2,title:'核查依据',label:'找出有待补充的材料',prompt:'请逐条核查以下说法的依据。'},
]
const monitoring=[
  {icon:Wrench,title:'设备运行与报价',label:'对照异常、残值和更换成本',prompt:'每天检查产线机械臂的停机时长和良品率，结合最新报价和设备残值，评估是否值得更换。'},
  {icon:Radar,title:'追踪投标结果',label:'复查公告原文和更正记录',prompt:'每天复查采购公告，核对投标项目、标段和更正记录，发现正式结果时告诉我。'},
  {icon:FileCheck2,title:'复核政策变化',label:'找出内部制度需要核查的地方',prompt:'每周跟进公开政策变化，对照现行内部制度，标出需要核查的条款。'},
]
const execution=[
  {icon:ChartNoAxesCombined,title:'汇总停机时长',label:'按产线统计停机分钟',prompt:'按产线汇总停机分钟'},
  {icon:Workflow,title:'试算加权合格率',label:'合并各批次的产量和合格数',prompt:'根据各批次的实际产量计算整体合格率'},
  {icon:ListChecks,title:'核对交付承诺',label:'区分已确认和待核实的事项',prompt:'哪些事项已经确认，哪些还要核实？'},
]
const quickWork=[
  {icon:Globe2,title:'打开公开网页',label:'核对哔哩哔哩官网',prompt:'开网页搜bilibili'},
  {icon:FileAudio,title:'从录音整理纪要',label:'转写并核对会后事项',prompt:'帮我把录音转成会议纪要'},
  {icon:Radar,title:'跟进设备报价',label:'定期检查报价变化',prompt:'每天跟进机械臂最新报价，价格变化时提醒我。'},
]
const meetingShortcuts=[
  {icon:Video,title:'参加会议',label:'核对入会与声音授权',prompt:'请参加会议'},
  {icon:ListChecks,title:'整理会议文字',label:'填入指令后整理会议纪要',prompt:'整理会议纪要'},
]
const tasks=[
  {icon:Globe2,title:'打开网页并保存',label:'将网页标题和正文保存为文件',prompt:'打开 https://example.com，读取网页标题和正文，保存为 example.txt'},
  {icon:Search,title:'搜索公开资料',label:'搜索 Playwright 并概括结果',prompt:'搜索 Playwright，告诉我看到了什么'},
  {icon:Terminal,title:'运行终端命令',label:'查看当前目录，计算 125 × 8',prompt:'在终端执行 pwd，再运行 calc 125*8'},
]
const browserTasks=[
  {icon:Globe2,title:'核对网页内容',label:'读取 example.com 的标题和正文',prompt:'打开 https://example.com，读取网页标题和正文。'},
  tasks[1],
  {icon:FileCheck2,title:'查看版本信息',label:'核对 Python 官方下载页的版本',prompt:'打开 https://www.python.org/downloads/，核对页面列出的版本和发布日期。'},
]
const fileTasks=[
  {icon:FileCheck2,title:'查看工作文件',label:'列出当前目录里的文件',prompt:'请列出工作区里的文件名和各自大小。'},
  tasks[2],
  {icon:Terminal,title:'验算成本',label:'用终端计算含运费的总价',prompt:'在终端运行 calc 125*8+60，核对 8 件货物加运费的总价。'},
]
const modes=[
  {id:'chat',name:'对话',icon:MessagesSquare},
  {id:'watch',name:'持续跟进',icon:Radar},
  {id:'studio',name:'执行任务',icon:Workflow},
] as const
const modeDescriptions:Record<ChatMode,string>={
  chat:'自由提问，由管家判断办理方式',
  watch:'定期复查变化，必要时提醒你',
  studio:'添加资料与工具，确认后执行',
}
type Props={
  conversation:string;desktopAction?:DesktopIntent;desktopShown?:boolean;browserPreview?:string;agency?:ReactNode;webWorkspace?:boolean
  openDesktop?:()=>void;browse?:BrowseChoice;toggleVision:()=>void
  period?:BriefPeriod;delegation?:boolean;home?:boolean;progressQuery?:RuntimeView;action?:HomeWork;openWork?:(work:HomeWork)=>void
  text:string;source:Source;mode:ChatMode;minutes?:number;team?:boolean
  web:WebTask|null
  empty:boolean;computer:boolean;browserOnly:boolean;fileOnly?:boolean;disabled:boolean;sending:boolean
  engine:Engine;last?:Turn;blocked:string|false;input:RefObject<HTMLTextAreaElement|null>
  update:(text:string)=>void;setSource:(source:Source)=>void;setMode:(mode:ChatMode)=>void
  setMinutes:(minutes:number|undefined)=>void;toggleComputer:(on:boolean)=>void
  retry:()=>void;retrying:boolean;stop:()=>void;submit:(mode:ChatMode,goal:string,previewed?:BrowseChoice['mode'])=>void
  fill:(s:string)=>void;reviewAddress?:string;reviewWeb:()=>void
}
const placeholder=(mode:ChatMode,empty:boolean,computer:boolean,browserOnly:boolean)=>{
  if(computer)return browserOnly?'输入公开网址，或告诉我你想查什么…':'告诉我想访问的网页、要查的内容或要处理的文件…'
  if(mode==='watch')return '需要持续关注什么？出现哪些变化时提醒你？'
  if(mode==='studio')return '描述想得到的结果，下一步可以添加数据或选择工具…'
  return empty?'给管家发消息…':'继续追问，或交代一件新任务…'
}

function webPreview(task:WebTask,last?:Turn){
  const {intent,result,view,scroll,summarize,file}=task
  const review=last?.workspace?last.steps.at(-1)?.web:undefined
  if(!intent&&!task.current){
    if(review?.state==='login')return '本机浏览器 · 上次搜索需要登录，请改用其他公开来源'
    if(review?.state==='empty'&&!task.refine)return '本机浏览器 · 上次搜索没有可选结果，请先修改搜索词'
  }
  const steps:string[]=[]
  if(task.compare)steps.push(task.compare==='recent'?'并排核对最近两条已读内容，不访问新网页':'仅支持本机对照，附加操作不会执行')
  else if(task.chooseAnother)steps.push('先确认要换哪一条，不自动打开')
  else if(task.returnResults)steps.push('回到刚才的搜索列表，不重新搜索')
  else if(task.nextResult)steps.push('核对刚才的列表，打开上次所选结果的下一条')
  else if(task.refine){
    const site=review?.state==='empty'?review.searchSite:review?.comparison?undefined:localSearchSite(last?.refs.at(-1)?.quote.split('\n')[0]??'')
    steps.push(site?'在'+site+'继续搜索「'+task.refine+'」':'先核对上次访问的站点，再站内搜索「'+task.refine+'」')
  }else if(intent?.kind==='search')steps.push('通过百度搜索「'+intent.target+'」')
  else if(intent){
    const url=new URL(intent.target)
    const site=nativeSearchSite(intent.target)
    if(intent.siteName)steps.push('发送后直接打开 '+url.hostname)
    else if(site&&url.searchParams.get('keyword'))
      steps.push((site==='B 站'?'在 B 站':'在'+site)+'搜索「'+url.searchParams.get('keyword')+'」')
    else steps.push('打开 '+url.hostname)
  }else if(result)steps.push('核对上次的搜索列表')
  else if(!scroll)steps.push('核对当前页')
  if(result)steps.push('打开第 '+result+' 条结果')
  if(scroll)steps.push('向'+(scroll==='down'?'下':'上')+'滚动一屏')
  if(view)steps.push(view==='title'?'读取标题':view==='results'?'列出可见结果':'读取可见内容')
  if(summarize)steps.push('交给 Codex 总结')
  if(file)steps.push('新建 '+file)
  return (intent?.siteName?'':'本机浏览器 · ')+steps.join(' → ')
}

// Presentation only. The server checks the launcher grant on each request.
export const pairingPrompt=(detail:string)=>detail.includes('此浏览器未配对')||detail.includes('打开 Nexus Codex')

function ModelIssue({engine,retry,retrying,hideLink}:Pick<Props,'engine'|'retry'|'retrying'>&{hideLink:boolean}){
  const codex=engine.provider==='codex'
  const connect=codex&&engine.state==='missing'
  const label=codex?'Codex 暂不可用':
    (engine.state==='missing'?'未配置本机模型':'本机模型暂不可用')
  return <div className="nx-model-issue" role="status" id="nx-model-issue">
    {connect&&pairingPrompt(engine.detail)?<PairLocal/>:connect?<span>请检查本机 Codex 是否已安装并登录。</span>:<details><summary>{label}<ChevronDown size={13}/></summary>
      <p>{engine.detail}</p>
    </details>}
    {!hideLink&&<a href="#/desk" title="无需对话模型即可核对公开网页">网页核阅<ArrowUpRight size={14}/></a>}
    <button type="button" disabled={retrying} onClick={retry} title="只检查模型状态，不会重发消息"><RefreshCw size={14} className={retrying?'spin':''}/>{retrying?'检查中':codex?'重新检查':'重试'}</button>
  </div>
}

function resize(el:HTMLTextAreaElement){
  el.style.height='auto'
  el.style.height=(el.scrollHeight+1)+'px'
}

function MenuAction({icon:Icon,title,description,onClick,pressed,disabled}:{
  icon:LucideIcon;title:string;description:string;onClick:()=>void;pressed?:boolean;disabled?:boolean
}){
  return <button type="button" className="nx-menu-action" aria-label={title} aria-pressed={pressed} disabled={disabled} onClick={onClick}>
    <span className="nx-menu-icon"><Icon size={18}/></span>
    <span className="nx-menu-copy"><strong>{title}</strong><small>{description}</small></span>
  </button>
}

export function ChatComposer({
  conversation,desktopAction,desktopShown,browserPreview,agency,webWorkspace,openDesktop,browse,toggleVision,
  text,source,mode,minutes,team,empty,computer,web,browserOnly,fileOnly,disabled,sending,engine,last,blocked,input,
  update,setSource,setMode,setMinutes,toggleComputer,retry,retrying,stop,submit,fill,reviewAddress,reviewWeb,period,delegation,home,progressQuery,action,openWork,
}:Props){
  const composing=useRef(false)
  const preview=useRef<HTMLSpanElement>(null)
  const [shortcuts,showShortcuts]=useState(false)
  const box=useRef<HTMLDivElement>(null)
  const shortcutButton=useRef<HTMLButtonElement>(null)
  const q=text.trim()
  const chatting=mode==='chat'
  const meeting=chatting&&!delegation?chatMeeting(q,source,computer):null
  const issue=draftIssue(mode,text)
  const showCount=!!issue||q.length>=limits[mode]*.85
  const missing=engine.state==='missing'
  const codex=chatting&&engine.provider==='codex'
  // A previous model error must not block independent browser navigation.
  // Missing also covers an unpaired browser, which cannot send any action.
  const localWeb=!!web&&!web.summarize
  const cannotSubmit=disabled||!q||!!issue||!!browse?.blocked||!action&&!delegation&&!period&&!meeting&&(chatting&&(missing||!!blocked)||codex&&engine.state==='error'&&!localWeb)
  function send(){
    if(cannotSubmit||composing.current)return
    // Only legacy clients rely on a visible preview for image permission.
    // The desktop agent asks when a screenshot is actually requested.
    if(document.hidden)return
    if(browse&&browse.mode!=='text'){
      const el=preview.current
      const expected=browserPreview
      if(!el||!expected||!el.textContent.includes(expected))return
      if(el.checkVisibility?.({visibilityProperty:true,opacityProperty:true})===false)return
      const rect=el.getBoundingClientRect()
      if(!rect.width||!rect.height||rect.top<0||rect.bottom>innerHeight||
        !el.contains(document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2))){
        el.scrollIntoView({block:'center'})
        return
      }
    }
    showShortcuts(false)
    submit(mode,q,browse?.mode)
  }
  const watch=chatting&&!delegation&&!meeting&&!issue&&!computer&&!disabled?watchDraft(text||last?.text||''):undefined
  const canTransfer=chatting&&!delegation&&!issue&&!meeting&&!computer&&!disabled&&!reviewAddress&&q.length>=2&&q.length<=limits.studio&&!watch
  const auto=chatting&&!computer&&source==='auto'
  const localChoices=auto&&(missing||engine.state==='error')
  const computerExamples=missing?(fileOnly?[]:[quickWork[0]]):fileOnly?fileTasks:browserOnly?browserTasks:tasks
  const examples=computer?computerExamples:mode==='watch'?monitoring:mode==='studio'?execution:
    localChoices?quickWork:team?personal:codex&&auto&&!fileOnly?[quickWork[0],suggestions[0],suggestions[1]]:suggestions
  const detected=mode==='watch'?watchInput(text):undefined
  const suggested=detected?.calendar?'指定时刻':detected?.cadenceNote?'待核对':
    detected&&![60,1440,10080].includes(detected.minutes)?'每 '+detected.minutes+' 分钟':''
  const cadence=minutes??(suggested?'suggested':detected?.minutes??1440)
  const scheduleSummary=detected?.calendar?calendarLabel(detected.calendar):detected?.cadenceNote
  const needsModel=!action&&chatting&&!delegation&&!period&&!meeting&&(!reviewAddress||codex)&&(missing||engine.state==='error'&&!localWeb)
  const description=[issue&&'nx-input-issue',browse&&!disabled&&'nx-browse-preview',needsModel&&'nx-model-issue',(reviewAddress||codex||period)&&'nx-codex-scope'].filter(Boolean).join(' ')
  const hint=desktopShown&&auto?'继续对话，或告诉我在云电脑上做什么…':computer&&fileOnly?'告诉我想核对的工作文件或计算内容…':
    home&&auto?(empty?'给管家发消息…':'继续追问，或交代一件新任务…'):
    localChoices?'可以先核阅网页、整理会议或设置长期跟进。':
    placeholder(mode,empty,computer,browserOnly)

  const closeMenu=()=>{showShortcuts(false);input.current?.focus({preventScroll:true})}
  useLayoutEffect(()=>{if(computer||disabled)showShortcuts(false)},[computer,disabled])
  useLayoutEffect(()=>{
    if(!shortcuts)return
    if(shortcutButton.current===document.activeElement)
      box.current?.querySelector<HTMLElement>('#nx-shortcuts :is(button,[role=combobox])')?.focus({preventScroll:true})
    const click=(e:PointerEvent)=>{
      if(e.target instanceof Element&&!box.current?.contains(e.target)&&!e.target.closest('dialog'))showShortcuts(false)
    }
    document.addEventListener('pointerdown',click)
    return ()=>document.removeEventListener('pointerdown',click)
  },[shortcuts])

  useLayoutEffect(()=>{if(input.current)resize(input.current)},[input,text,empty,computer,mode,hint])
  useLayoutEffect(()=>{
    const el=input.current
    if(!el)return
    // Only react to width changes. Observing our own height write creates loops.
    let width=el.clientWidth
    const observer=new ResizeObserver(()=>{
      if(width!==el.clientWidth){width=el.clientWidth;resize(el)}
    })
    observer.observe(el)
    return ()=>observer.disconnect()
  },[input])

  return <>
    <div className="nx-editor" ref={box} onKeyDown={e=>{
      if(shortcuts&&e.key==='Escape'&&!e.nativeEvent.isComposing){
        e.preventDefault();e.stopPropagation();showShortcuts(false);shortcutButton.current?.focus()
      }
    }}>
      {needsModel&&<ModelIssue engine={engine} retry={retry} retrying={retrying} hideLink={!!reviewAddress||!!web||!!blocked}/>}
      {action&&!disabled?<div className="nx-switch-tip nx-web-intent hm-intent" role="status">
        <Workflow size={15}/><span ref={preview} id={browse?'nx-browse-preview':undefined}>{progressQuery?runtimeLabels[progressQuery]:workNames[action.kind]} · {desktopAction?{
          open:'展开桌面',hide:'收起桌面',terminal:'打开终端',files:'查看工作文件',browser:browserPreview??'打开浏览器面板',
          status:'查看当前状态',plan:'仅发送这条指令给 Codex，确认后执行'
        }[desktopAction]:progressQuery==='cooperation'?'只查协作状态，不发消息':action.kind==='watch'?'先核对资料与复查频率':action.kind==='studio'?'先核对输入与执行方式':action.kind==='meeting'?'在本机核对会议内容与授权':'仅在本机打开'}</span>
        {browse?.toggle&&<button type="button" onClick={toggleVision}>{browse.toggle}</button>}
      </div>:delegation&&!disabled?<div className="nx-switch-tip nx-web-intent" role="status">
        <MessagesSquare size={16}/><span>小组委托 · 下一步核对收件管家</span>
      </div>:period&&!disabled?<div className="nx-switch-tip nx-web-intent" role="status">
        <Clock3 size={16}/><span>查看{periodLabels[period]}简报 · 本岗记录</span>
      </div>:reviewAddress?<div className="nx-switch-tip nx-web-intent nx-review-link" role="status">
        <Globe2 size={16} aria-hidden="true"/>
        <span>{new URL(reviewAddress).hostname}{missing?' · 可单独核阅':' · 发送消息仅作对话'}</span>
        <button type="button" onClick={reviewWeb}>转到网页核阅<ArrowUpRight size={15}/></button>
      </div>:meeting&&!disabled?<div className="nx-switch-tip nx-web-intent" role="status">
        <ListChecks size={16}/><span>{meeting.preferred==='file'?'前往会议管家，本机转写录音':meeting.mode==='listen'?'前往会议管家，确认入会与声音授权':'前往会议管家，在本机提炼纪要'} · 不发送给模型</span>
      </div>:web&&!missing&&!disabled&&!blocked&&<div className="nx-switch-tip nx-web-intent" role="status">
        <Globe2 size={16} aria-hidden="true"/>
        <span>{webPreview(web,last)}</span>
        {web.intent?.siteName&&Object.keys(web).length===1&&
          <button type="button" onClick={()=>{update('用百度搜 '+web.intent!.siteName);input.current?.focus()}}>改用百度搜索</button>}
      </div>}
      <form className="nx-box" onSubmit={e=>{
        e.preventDefault()
        send()
      }}>
        <textarea aria-label={chatting?'给管家发消息':mode==='watch'?'填写跟进目标':'填写执行任务'}
          aria-invalid={!!issue} aria-describedby={description||undefined}
          placeholder={hint} ref={input} rows={1} readOnly={disabled&&!sending}
          value={text} onChange={e=>{showShortcuts(false);update(e.target.value)}}
          onCompositionStart={()=>{composing.current=true}} onCompositionEnd={()=>{composing.current=false}}
          onKeyDown={e=>{
            if(e.key!=='Enter'||e.nativeEvent.isComposing||composing.current||e.nativeEvent.keyCode===229)return
            if(!e.shiftKey&&(e.ctrlKey||e.metaKey||!matchMedia('(pointer:coarse)').matches)){
              e.preventDefault()
              if(!e.repeat)send()
            }
          }}/>
        {issue&&<p className="nx-limit" id="nx-input-issue" role="alert">{issue}</p>}
        <div className="nx-controls">
          {!computer&&<button type="button" className="nx-more" ref={shortcutButton} aria-label={home?'更多办理方式':'快捷操作'} title="更多操作和资料"
            aria-expanded={shortcuts} aria-controls={shortcuts?'nx-shortcuts':undefined} disabled={disabled}
            onClick={()=>showShortcuts(v=>!v)}>{shortcuts?<X size={18}/>:<Plus size={20}/>}</button>}
          {!computer&&!chatting&&<button type="button" className="nx-mode" disabled={disabled} onClick={()=>setMode('chat')}
            aria-label="恢复自动判断"><X size={13}/>{mode==='watch'?'跟进':'执行'}</button>}
          {computer?<button type="button" className="nx-mode" disabled={disabled} onClick={()=>toggleComputer(false)} title="退出网页工作区，保留工作内容" aria-label="切回普通对话">
            <Monitor size={15}/>网页工作区<X size={14}/>
          </button>:mode==='watch'?<label className="nx-chat-source">
            <Clock3 size={15}/>{cadence==='suggested'?suggested:cadence===60?'每小时':cadence===1440?'每天':'每周'}<ChevronDown size={13}/>
            <NexusSelect aria-label="复查周期" value={cadence} onChange={e=>setMinutes(e.target.value==='suggested'?undefined:Number(e.target.value))}>
              {suggested&&<NexusOption value="suggested">{scheduleSummary||suggested}</NexusOption>}
              <NexusOption value={60}>每小时</NexusOption><NexusOption value={1440}>每天</NexusOption><NexusOption value={10080}>每周</NexusOption>
            </NexusSelect>
          </label>:chatting&&!team&&source!=='auto'&&<button type="button" className="nx-mode nx-source-pin" disabled={disabled}
            onClick={()=>{setSource('auto');closeMenu()}} aria-label="取消指定资料" title="仅限本轮，点击取消">
            {source==='general'?<MessagesSquare size={15}/>:<Database size={15}/>}{sources[source]}<X size={14}/>
          </button>}
          <div className="nx-right">
            {showCount&&<small className="nx-count">{q.length} / {limits[mode]}</small>}
            {chatting&&!disabled&&!computer&&!shortcuts&&<ChatDictation key={conversation} input={input} update={update}/>}
            {/* Aborting may turn this button back into a submit button before the click completes. */}
            {sending?<button type="button" onClick={event=>{event.preventDefault();stop()}} className="nx-send nx-stop" aria-label="停止生成" title="停止生成"><Square size={14} fill="currentColor"/></button>:
              chatting?<button type="submit" className="nx-send" disabled={cannotSubmit} aria-label={delegation?'预览委托':period?'查看简报':'发送消息'} title={delegation?'预览委托':period?'查看简报':'发送消息'}><ArrowUp size={21}/></button>:
              <button type="submit" className="nx-next" disabled={cannotSubmit}>{mode==='watch'?'核对跟进设置':home?'核对执行设置':'转到执行中心'}<ArrowRight size={16}/></button>}
          </div>
        </div>
      </form>
      {!shortcuts&&!computer&&!desktopShown&&webWorkspace&&openDesktop&&<div className="nx-composer-tray" role="group" aria-label="输入框工具">
        <div className="nx-tray-left">
          <button type="button" aria-label="新建任务" disabled={disabled} onClick={()=>{setMode('studio');input.current?.focus({preventScroll:true})}}>
            <Workflow size={17}/><span>新建任务</span>
          </button>
          <button type="button" aria-label="快捷办理" disabled={disabled} onClick={()=>{shortcutButton.current?.focus({preventScroll:true});showShortcuts(true)}}>
            <ListTodo size={17}/><span>快捷办理</span>
          </button>
        </div>
        <button type="button" className="nx-desktop-app" aria-label="使用云电脑" title="打开管家的云电脑" disabled={disabled} onClick={openDesktop}>
          <Monitor size={17}/><span>使用云电脑</span>
        </button>
      </div>}
      {shortcuts&&!computer&&<div className="nx-more-panel" role="group" id="nx-shortcuts"
        aria-label={home?'选择办理方式':'选择要填入的指令'}>
        <div className="nx-menu-section">
          {!team&&chatting&&<label className="nx-menu-action nx-menu-source nx-menu-primary" title="只限制下一条消息">
            <span className="nx-menu-icon"><Database size={18}/></span>
            <span className="nx-menu-copy"><strong>指定资料</strong><small>选择下一条消息可使用的资料</small></span>
            <ChevronDown size={15}/>
            <NexusSelect aria-label="选择资料来源" value={source} onChange={e=>{setSource(e.target.value as Source);closeMenu()}}>
              {Object.entries(sources).map(([id,name])=><NexusOption key={id} value={id}>{name}</NexusOption>)}
            </NexusSelect>
          </label>}
          {agency&&<div className="nx-menu-agency">{agency}</div>}
          {webWorkspace&&<MenuAction icon={Monitor} title="网页工作区" description="在独立工作区中浏览公开网页"
            onClick={()=>{showShortcuts(false);toggleComputer(true)}}/>}
          {home&&<MenuAction icon={ListTodo} title="我的事项" description="查看待办、安排与当前进度"
            onClick={()=>{showShortcuts(false);openWork?.({kind:'progress',goal:''})}}/>}
        </div>
        <div className="nx-menu-section">
          <div className="nx-menu-heading"><span>{home?'办理方式':'任务方式'}</span><small>按需选择，随时可改</small></div>
          {modes.map(({id,name,icon})=>id==='chat'&&chatting?null:
            <MenuAction key={id} icon={icon} title={name} description={modeDescriptions[id]} pressed={mode===id}
              onClick={()=>{closeMenu();setMode(id)}}/>)}
          {home?<>
            <MenuAction icon={Video} title="参加会议" description="核对入会、录音与共享授权"
              onClick={()=>{showShortcuts(false);openWork?.({kind:'meeting',goal:'参加会议'})}}/>
            <MenuAction icon={Clock3} title="今日简报" description="查看本岗进展与待办摘要"
              onClick={()=>{showShortcuts(false);openWork?.({kind:'brief',period:'today',goal:''})}}/>
            <MenuAction icon={Table2} title="分析数据" description="添加数据，选择工具后执行"
              onClick={()=>{showShortcuts(false);openWork?.({kind:'studio',goal:''})}}/>
            {codex&&<MenuAction icon={MessagesSquare} title="小组管家" description="邀请其他岗位一起协作"
              onClick={()=>{showShortcuts(false);openWork?.({kind:'peers',goal:''})}}/>}
            {chatting&&<MenuAction icon={Globe2} title="联网查资料" description="查找公开来源并保留出处"
              onClick={()=>{closeMenu();fill('帮我搜索工业机械臂的最新公开报价，列出来源和日期。')}}/>}
          </>:<>
            {watch&&<MenuAction icon={Radar} title="转为长期职责" description="将当前内容转为持续跟进"
              onClick={()=>{closeMenu();submit('watch',watch.goal)}}/>}
            {canTransfer&&!period&&!web&&<MenuAction icon={ArrowUpRight} title="转到执行中心" description="核对工具与资料后再执行"
              onClick={()=>{closeMenu();submit('studio',q)}}/>}
          </>}
        </div>
        {!home&&auto&&<div className="nx-menu-section">
          <div className="nx-menu-heading"><span>快捷指令</span><small>先填入指令，等你确认</small></div>
          {[...quickWork,...meetingShortcuts,{title:'查看昨晚简报',label:'填入指令查看本岗记录',prompt:'昨晚你查了什么？',icon:Clock3}].map(({title,label,prompt,icon})=>
            <MenuAction key={title} icon={icon} title={title} description={label} disabled={disabled}
              onClick={()=>{showShortcuts(false);fill(prompt)}}/>)}
        </div>}
      </div>}
      {!chatting&&<p className="nx-transfer-note" role="status">
        {scheduleSummary&&<span>{minutes===undefined?scheduleSummary:'已改用手选固定间隔，原话中的日期和时刻不生效。'}</span>}
        {mode==='watch'?'下一步核对目标、资料和周期，确认后才开始跟进。':'下一步添加资料、选择工具，确认后才开始执行。'}
        <span>不会带入对话记录。</span>
      </p>}
    </div>
    {!home&&empty&&!shortcuts&&examples.length>0&&<div className="nx-examples" aria-label="任务示例">
      {examples.map(({icon:Icon,prompt,label,title})=>
        <button key={title} type="button" disabled={disabled} onClick={()=>fill(prompt)} title="填入输入框，可编辑后再提交">
          <span className="nx-example-icon"><Icon size={18}/></span>
          <span><b>{title}</b><small>{label}</small></span><ArrowUpRight size={15}/>
        </button>)}
    </div>}
  </>
}
