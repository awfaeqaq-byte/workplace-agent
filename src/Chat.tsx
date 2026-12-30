import {useCallback,useEffect,useLayoutEffect,useRef,useState} from 'react'
import {
  Activity,ArrowDownToLine,Cloud,House,ListTodo,Monitor,MonitorCog,PanelRightClose,RefreshCw,TextSearch,ShieldCheck,SquarePen,Undo2,X,
} from 'lucide-react'
import type {Actor} from '../shared/flows.ts'
import type {ChatView,Engine,Source,Turn} from '../shared/chat.ts'
import type {ComputerState} from '../shared/computer.ts'
import {webTask,type WebTask} from '../shared/web-intent.ts'
import {Overlay,Confirm} from './ui.tsx'
import {mark,type Live} from './ChatTurn.tsx'
import {peerIntent} from './peer-intent.ts'
import {PeerChat} from './PeerChat.tsx'
import {ChatHistory,type DesktopLine} from './ChatHistory.tsx'
import {useChatNotices} from './ChatNotices.tsx'
import type {RuntimeState} from '../shared/runtime-health.ts'
import {RuntimeTasks} from './RuntimeTasks.tsx'
import {WebComparisonWatch} from './WebComparisonWatch.tsx'
import {sameComparison} from './WebComparisonSources.ts'
import {ChatComposer,pairingPrompt} from './ChatComposer.tsx'
import {AgencyChoose} from './AgencyChoose.tsx'
import {call,ChatIssue,converse,isEngine,readChat} from './chat-client.ts'
import {draftIssue,keepDraft,readDraft,watchInput,type ChatMode} from './chat-draft.ts'
import {workspaceOwner} from './workspace-intent.ts'
import {chatEntry,reviewEntry,simpleReviewAddress} from './workbench-intent.ts'
import {DesktopSnapshot,LocalDesktop,type DesktopRequest} from './LocalDesktop.tsx'
import {desktopIntent} from '../shared/desktop.ts'
import {desktopGesture,gesturePreview,gestureProgress} from './desktop-navigation.ts'
import {Workspace,workspaceClient as client,type WorkspaceHandle} from './Workspace.tsx'
import {sendToStudio} from './studio-client.ts'
import {offerWatch} from './watch-intent.ts'
import {BriefingDialog} from './Briefing.tsx'
import {briefIntent} from './briefing-intent.ts'
import type {BriefPeriod} from '../shared/briefing-window.ts'
import {chatMeeting,meetingEntry} from './meeting-intent.ts'
import {useOpeningDraft} from './use-opening-draft.ts'
import {hasMeetingAccess} from '../shared/meeting-links.ts'
import './chat.css'
import {HomeActivity,HomeIntro,HomeStart,useHomeOverview,type WorkItem} from './Home.tsx'
import {homeAction,runtimeView,workFromLink,type RuntimeView,type HomeWork} from './home-action.ts'
import {encodeFiles,fileIssue} from './chat-files.ts'
import {preferenceRequest,skipsPersonalContext} from '../shared/companion.ts'
import {ChatPreference} from './ChatPreference.tsx'

const computerLink=()=>new URLSearchParams(location.hash.split('?')[1]).get('computer')==='1'
const onChatPage=()=>!location.hash||/^#\/?(?:assistant|home)(?:\?|$)/.test(location.hash)
const wide=()=>matchMedia('(min-width: 1021px)').matches
const disconnected=(e:unknown)=>e instanceof TypeError||e instanceof SyntaxError||e instanceof DOMException&&e.name==='TimeoutError'
const errMsg=(e:unknown)=>disconnected(e)?'工作台连接中断，请先核对结果。':e instanceof Error?e.message:'请稍后再试。'
type Props={home?:boolean;runtime?:RuntimeState;team?:boolean;localDesktop?:boolean;data:ChatView;sessionRev:number;actor:Actor;reload:()=>void}
type Review={turn:Turn;content:string;rev:number;id:string}
type Transfer={mode:Exclude<ChatMode,'chat'>|'review'|'meeting';goal:string;minutes?:number;stamp:string}
type Operation='save'|'reset'|'send'|'check'
type Notice={message:string;recover?:string;check?:boolean;undo?:{text:string;minutes?:number;source:Source;mode:ChatMode}}
const headings={
  chat:'今天想先办哪件事？',
  watch:'有什么需要我持续关注？',
  studio:'想把哪件事交给我做？',
}

function EngineStatus({engine,sending,browsing}:{engine:Engine;sending:boolean;browsing:boolean}){
  const codex=engine.provider==='codex'
  if(engine.provider==='agency')return <div className={'nx-engine nx-cloud '+engine.state} title={engine.detail} role="status">
    <i/><b>{engine.model}</b>
    <span>{engine.state==='missing'?'未配置':engine.state==='error'?'暂不可用':sending?'正在办理':engine.detail.split(' · ')[0].split('/').at(-1)}</span>
  </div>
  const status=codex?{
    cold:'按需连接',starting:'正在连接',error:'暂不可用',missing:pairingPrompt(engine.detail)?'此浏览器未配对':'请检查安装与登录',
    ready:sending?'正在回答':'联网就绪',generating:'正在处理',
  }[engine.state]:{
    cold:'按需加载',starting:'启动中',error:'暂不可用',missing:'未配置',
    ready:sending?'本机处理中':'本机就绪',generating:'本机处理中',
  }[engine.state]
  return <div className={'nx-engine '+engine.state+(codex?' nx-cloud':'')} title={engine.model+' · '+engine.detail} role="status">
    <i/><b>{browsing?'本机浏览器':codex?engine.model:engine.state==='missing'?'本机模型':engine.model.replace(/-Q\d[\w_]*$/,'')}</b>
    <span>{browsing?'正在核对':status}</span>
  </div>
}

function CodexScope({computer,mode,source,workspace,web,localReceipt,automatic}:{
  computer:boolean;mode:ChatMode;source:Source;workspace:string;web:WebTask|null;localReceipt:boolean;automatic:boolean
}){
  const [open,setOpen]=useState(false)
  const local=!!web&&!web.summarize||localReceipt
  const Icon=local?Monitor:Cloud
  return <>
    <p className="nx-foot nx-cloud-foot"><Icon size={15}/><span>
      <span id="nx-codex-scope">{mode==='watch'?'持续跟进和定时巡查不会调用 Codex。':
        mode==='studio'?'转交时不发送资料。执行中心可单独选用 Codex。':
        web?.summarize?'核对成功后才会将标题和可见文字交给 Codex 摘要，使用账户额度。':
        web?(web.intent||web.refine||web.result||web.nextResult?'网站可能收到访问请求或搜索词，本轮不调用 Codex。':'本机浏览器处理，本轮不调用 Codex。'):
        localReceipt?'上一轮由本机浏览器处理，未调用 Codex。输入新指令后可查看发送范围。':
        computer?'Codex 按需浏览，网站会收到搜索词或网址。指令、所需页面和工具结果会发往 Codex，使用账户额度。':
        source==='general'?'消息和本次对话中的通用问答或文稿会发往 Codex，使用账户额度。':
        automatic?'消息和获准引用的资料会发往 Codex，使用账户额度。按需查网页时，网站会收到搜索词或网址。可选「仅对话」关闭浏览。':
        '消息和获准引用的资料会发往 Codex，使用账户额度。'}</span>
      <button type="button" onClick={()=>setOpen(true)} aria-haspopup="dialog">发送范围</button>
    </span></p>
    {open&&<Overlay title="哪些内容会发给 Codex？" sub={computer?workspace:'管家对话'} close={()=>setOpen(false)}>
      <div className="nx-scope-details">
        <p><strong>管家对话</strong>你主动发送消息时，Nexus 会将消息、相关对话上下文和获准引用的资料联网发给 Codex。「自动选择资料」会按问题挑选资料。</p>
        <p><strong>按需浏览</strong>选择「自动选择资料」或使用电脑模式时，Codex 可根据本轮提问决定是否查公开网页。网站会收到搜索词或网址。已核对的标题或可见文字可能发给 Codex 整理。</p>
        <p><strong>仅对话</strong>关闭网页浏览。除本次提问外，管家最多引用当前会话最近四轮通用问答或文稿，并可带入你编辑的通用文稿。不会读取个人记忆或其他业务对话。</p>
        <p><strong>本机浏览器</strong>明确要求打开网址或搜索时，会在发送前显示浏览器提示。打开、搜索、读取和按序号选择结果由本机执行，外部网站会收到网址或搜索词。明确要求总结时，已核对的标题和当前可见文字会交给 Codex。请勿输入敏感信息。</p>
        <p><strong>电脑模式</strong>需要进一步分析或多步操作时，完成指令所需的页面内容和工具结果也可能发给 Codex。</p>
        <p><strong>额度与权限</strong>对话使用已登录的 Codex 账户额度。停止生成无法撤回已发出的内容。无人值守的定时巡查不会调用 Codex。执行中心须另选 Codex 并确认范围。单次委托可能调用多次，关闭页面后仍会继续。写入业务系统仍需批准。</p>
      </div>
    </Overlay>}
  </>
}

export function Chat({home=false,runtime,team,localDesktop,data,sessionRev,actor,reload}:Props){
  const [desktop,setDesktop]=useState<DesktopRequest>()
  const [desktopOpen,setDesktopOpen]=useState(false)
  // Undefined until the browser has appeared, empty while its screen is
  // unavailable. A manually opened browser may have no desktop chat turn.
  const [desktopView,setDesktopView]=useState<string>()
  const [feedActive,setFeedActive]=useState(false)
  const [desktopLines,setDesktopLines]=useState<DesktopLine[]>([])
  const updateDesktopReply=useCallback((id:string,reply:string)=>{
    setDesktopLines(lines=>lines.map(l=>l.id===id?{...l,reply}:l))
  },[])
  const canUseMac=!!localDesktop&&!team&&(actor==='director'||actor==='lin')
  const [override,setOverride]=useState<ChatView>()
  // A source permission can expire without advancing the thread's revision.
  const view=override&&(override.rev>data.rev||override.rev===data.rev&&override.expired&&!data.expired)?override:data
  const stamp=view.id+'/'+view.rev+'/'+!!view.expired
  const [owner]=useState(workspaceOwner)
  const thread=useRef({id:view.id,expired:view.expired})
  const [computer,setComputer]=useState(computerLink)
  const [landing,setLanding]=useState(()=>home&&!computerLink())
  const [work,setWork]=useState<WorkItem>()
  const [replacement,replaceWork]=useState<WorkItem|'home'|'close'>()
  const editingWork=useRef(false)
  const meetingLeave=useRef<((go:()=>void)=>void)|null>(null)
  const overview=useHomeOverview(home,actor,sessionRev)
  const canSeeTasks=actor!=='guest'&&actor!=='status'&&!view.expired
  const [tasksOpen,setTasksOpen]=useState<RuntimeView>()
  const scope=[actor,sessionRev,stamp,computer].join('/')
  const restored=readDraft(owner,scope)
  const entry=useOpeningDraft(chatEntry)
  const [primary,setEngine]=useState<Engine>(data.engine)
  const engine=computer&&primary.computer?primary.computer:primary
  const planned=engine.provider==='agency'
  const [approvedStyle,approveStyle]=useState<string>()
  const [preference,setPreference]=useState<string>()
  const canUsePeers=!team&&engine.provider==='codex'&&!pairingPrompt(engine.detail)&&(actor==='director'||actor==='lin')
  useLayoutEffect(()=>{setEngine(data.engine)},[data.engine])
  const [retry,setRetry]=useState(0)
  const [retrying,setRetrying]=useState(false)
  const [text,setText]=useState(entry?.text||restored?.text||restored?.interrupted||'')
  const [source,setSource]=useState<Source>(entry?'auto':restored?.source??'auto')
  const [mode,setMode]=useState<ChatMode>(entry?'chat':restored?.mode??'chat')
  const [selection,setSelection]=useState<{scope:string;files:File[]}>()
  const attachmentScope=planned&&mode==='chat'&&!view.expired?
    JSON.stringify([sessionRev,actor,view.id,engine.profile]):undefined
  const files=selection&&selection.scope===attachmentScope&&source==='general'?selection.files:[]
  useLayoutEffect(()=>{
    if(selection&&(selection.scope!==attachmentScope||source!=='general'))setSelection(undefined)
  },[selection,attachmentScope,source])
  const [minutes,setMinutes]=useState<number|undefined>(restored?.minutes)
  const [live,setLive]=useState<Live&{stamp:string;id:string}>()
  const [previewPeer,showPeer]=useState(false)
  const [receipt,setReceipt]=useState<{scope:string;to:string}>()
  const [briefing,showBriefing]=useState<BriefPeriod>()
  const [operation,setOperation]=useState<Operation>()
  const [review,setReview]=useState<Review>()
  const [transfer,setTransfer]=useState<Transfer>()
  const [comparison,setComparison]=useState<Turn>()
  const [reset,setReset]=useState(false)
  const [find,setFind]=useState(false)
  const [notice,setNotice]=useState<Notice|undefined>(()=>restored?.interrupted?
    {message:'上次请求的结果尚未确认，请先核对记录。',recover:restored.interrupted,check:true}:undefined)
  const [edits,setEdits]=useState(()=>new Map<string,string>(restored?.edits))
  const [mounted,setMounted]=useState(computerLink)
  const [pane,setPane]=useState(()=>computerLink()&&wide())
  // No id is required on first use. Once an id expires we need an explicit restart.
  const [workspace,setWorkspace]=useState<ComputerState|null>()
  const [workspaceOffline,setWorkspaceOffline]=useState(false)
  const persistent=workspace?.persistent||workspace?.isolation?.includes('持久文件')
  const browserOnly=!workspace?.isolation||workspace.isolation.startsWith('本机临时浏览器')
  const desk=useRef<WorkspaceHandle>(null)
  const active=useRef<AbortController|null>(null)
  const input=useRef<HTMLTextAreaElement>(null)
  const findButton=useRef<HTMLButtonElement>(null)
  const pending=live?.stamp===stamp?live:undefined
  const backup=useRef<()=>void>(()=>{})
  useLayoutEffect(()=>{
    backup.current=()=>{
      if(onChatPage()&&workspaceOwner()===owner){
        const interrupted=pending?.text||(notice?.check?notice.recover:undefined)
        keepDraft(owner,scope,{text:hasMeetingAccess(text)?'':text,source,mode,minutes,edits,interrupted})
      }
    }
  },[owner,scope,text,source,mode,minutes,edits,pending?.text,notice])
  useLayoutEffect(()=>{
    keepDraft(owner,scope)
    return ()=>backup.current()
  },[owner])
  const desktopShown=canUseMac&&desktopOpen&&!pane
  const empty=(!view.turns.length||landing&&!computer)&&!pending&&!work&&!desktopShown&&!desktopLines.length
  const last=view.turns.at(-1)
  const doc=view.turns.findLast(t=>t.kind!=='answer'&&(planned?t.agency?.profile===engine.profile:
    !t.agency&&(engine.provider!=='codex'||t.model===engine.model)))
  const disabled=!!operation
  const notices=useChatNotices(sessionRev,canSeeTasks,{openWork:(home||team)&&!computer?openWork:undefined,invitationOnly:!home,disabledNavigation:disabled})
  const canWatch=!team&&!view.expired&&!!view.id
  const candidate=canWatch&&comparison&&view.turns.find(t=>sameComparison(t,comparison))
  const unsaved=view.turns.some(t=>!t.saved&&edits.has(t.key)&&edits.get(t.key)!==t.output)
  // Explicit navigation keeps its local preview. Optional browsing does not
  // create a workspace until the server confirms the model selected it.
  const delegation=!team&&!view.expired&&!live&&!computer&&mode==='chat'&&source==='auto'&&
    (home||engine.provider==='codex'&&!pairingPrompt(engine.detail))&&(actor==='director'||actor==='lin')?
      peerIntent(text):undefined
  const briefPeriod=mode==='chat'&&!live&&!computer&&source==='auto'&&!delegation?briefIntent(text):undefined
  const meeting=mode==='chat'&&!live&&!delegation?chatMeeting(text.trim(),source,computer):null
  const progressQuery=canSeeTasks&&mode==='chat'&&source==='auto'&&!computer&&!live&&!meeting&&!delegation?runtimeView(text):undefined
  const desktopEligible=canUseMac&&!progressQuery&&mode==='chat'&&source==='auto'&&!delegation&&!live&&!meeting&&!hasMeetingAccess(text)
  const feedHere=desktopShown&&feedActive&&desktopLines.at(-1)?.anchor===last?.key
  const desktopContext=!computer&&!pane&&!!desktop&&(desktop.action==='browser'||desktopView!==undefined)
  const gesture=desktopEligible?desktopGesture(text,desktopShown,feedHere,desktopView??'',desktopContext):undefined
  const inspectDesktop=gesture?'browser':desktopEligible?desktopIntent(text,desktopOpen):undefined
  const action:HomeWork|undefined=progressQuery?{kind:'progress',goal:text.trim()}:inspectDesktop?{kind:'desktop',goal:text.trim()}:
    home&&!computer&&mode==='chat'&&source==='auto'&&!delegation&&!live?homeAction(text,planned):undefined
  const remember=planned&&!files.length&&mode==='chat'&&!action&&!meeting&&!delegation&&!briefPeriod&&
    (source==='auto'||source==='general')?preferenceRequest(text):undefined
  const style=planned&&mode==='chat'&&!action&&!meeting&&!delegation&&!briefPeriod&&!remember&&text.trim()&&!skipsPersonalContext(text)&&
    (source==='auto'||source==='general')?engine.presentation:undefined
  const styleKey=style&&JSON.stringify([stamp,engine.profile,style.pin,text,source])
  const plan=!action&&!delegation&&!meeting&&!hasMeetingAccess(text)&&!team&&engine.provider==='codex'&&mode==='chat'&&(computer||source==='auto')?
    webTask((live?.text??text).trim(),last):null
  // A bare follow-up like “总结一下” belongs to the preceding conversation.
  // It can select the desk only after a browser turn. The server separately
  // validates the exact conversation, workspace, page and result receipt.
  const readAgain=!!plan?.current&&!plan.summarize&&!plan.result&&!plan.scroll&&!plan.file&&last?.model==='本机浏览器'
  const stoppedSearch=['empty','login'].includes(last?.steps.at(-1)?.web?.state??'')
  const web=computer||plan?.intent||plan?.compare||last?.workspace&&(last.refs.length||readAgain||stoppedSearch)?plan:null
  const automatic=!computer&&!web&&!team&&!view.expired&&!unsaved&&mode==='chat'&&source==='auto'&&
    engine.provider==='codex'&&engine.state!=='missing'&&engine.state!=='error'&&!workspaceOffline&&
    (!mounted||workspace?.state==='idle'&&workspace.owner==='agent'&&!workspace.running&&!workspace.fileOnly)
  // The separate reviewer accepts one address, never a truncated command.
  // Keep it available if a rejected send already opened computer mode.
  const reviewAddress=!inspectDesktop&&!disabled&&!delegation&&mode==='chat'&&!meeting&&(computer||source==='auto')&&
    (engine.state==='missing'||!computer&&engine.provider!=='codex')&&!draftIssue(mode,text)?
      simpleReviewAddress(text):undefined
  const browserNeeded=!!web||!!reviewAddress||computer&&!!workspace?.fileOnly&&!!webTask(text.trim(),last)?.intent
  const blocked=plan?.compare&&!last?.workspace?'请先从同一批搜索结果中打开并读取两条网页。':
    (computer||browserNeeded)&&(workspace===null?'未连接工作区，请在面板点「启动工作区」。':
    workspace?.state==='closed'?'工作区已关闭，请在面板点「启动工作区」。':
    workspaceOffline?'工作区状态暂时无法确认，正在重连。恢复后请核对再发送。':
    !live&&mounted&&(!workspace||workspace.state==='starting')?'正在准备工作区，请等就绪后再发送。':
    workspace?.state==='error'?'工作区连接中断，请先核对现场，再关闭并重新启动。':
    workspace?.owner==='human'?workspace.mine?'你已接管。交还管家后，可继续执行任务。':'其他窗口正在接管，交还管家后可继续。':
    workspace?.running&&!live?'当前任务仍在进行。':
    browserNeeded&&workspace?.fileOnly?'浏览器暂不可用。文件和终端仍可用。请先核对现场，再关闭临时桌面并重新启动。':'')
  const focus=useCallback(()=>{
    // A new action or a user's click can claim focus before the next frame.
    // A late desktop-close callback must not pull it back to the composer.
    const source=document.activeElement
    requestAnimationFrame(()=>{
      const current=document.activeElement
      if(current!==source&&current!==document.body)return
      if(!current?.closest('.ws,dialog,[role=dialog]'))input.current?.focus({preventScroll:true})
    })
  },[])
  function toggleComputer(next:boolean,replace=true){
    if(next){setDesktopOpen(false);setMounted(true);setLanding(false)}
    setComputer(next)
    setPane(next&&wide())
    setMode('chat')
    setFind(false)
    if(replace)history.replaceState(history.state,'',(home?'#/home':'#/assistant')+(next?'?computer=1':''))
  }
  function openDesktop(){
    if(computer)toggleComputer(false)
    setPane(false);setDesktopOpen(true);setMode('chat');setFind(false)
    setDesktop(prev=>prev??{id:crypto.randomUUID(),action:'open',goal:''})
    focus()
  }
  function hideDesktop(){
    setDesktopOpen(false)
    setFeedActive(false)
    focus()
  }
  function revealWorkspace(showWeb=browserNeeded){
    // A page lookup can temporarily use the desktop's space. Leave the
    // original composer in chat mode and restore the desktop on close.
    if(desktopOpen){
      setMounted(true)
      if(showWeb)desk.current?.showWeb()
      setPane(wide())
      return
    }
    if(!computer)toggleComputer(true)
    if(showWeb)desk.current?.showWeb()
    setPane(true)
  }
  useEffect(()=>{
    const openDesktopLink=()=>{
      if(!canUseMac||!/^#\/(?:assistant|home)\?desktop=1$/.test(location.hash))return
      history.replaceState(history.state,'',location.hash.split('?')[0])
      openDesktop()
    }
    openDesktopLink()
    const route=()=>{
      if(!onChatPage())return
      toggleComputer(computerLink(),false)
      openDesktopLink()
    }
    const screen=matchMedia('(min-width: 1021px)')
    const resize=()=>{if(computer)setPane(screen.matches);else if(!screen.matches)setPane(false)}
    window.addEventListener('hashchange',route)
    screen.addEventListener('change',resize)
    return ()=>{window.removeEventListener('hashchange',route);screen.removeEventListener('change',resize)}
  },[computer,canUseMac])

  useEffect(()=>{
    const startup=new AbortController()
    let poll:number
    async function status(begin=false){
      try{
        const result=await call(begin?'start':'status',sessionRev,AbortSignal.any([startup.signal,AbortSignal.timeout(12000)]),begin?{}:undefined)
        const value:Engine=await result.json()
        if(startup.signal.aborted)return
        if(!isEngine(value))throw new TypeError('暂时读取不到模型状态。')
        setEngine(value)
        poll=window.setTimeout(()=>void status(),['starting','generating'].includes(value.state)?1300:11000)
      }catch{
        if(!startup.signal.aborted){
          setEngine(prev=>prev.state==='missing'?prev:{...prev,state:'error',detail:'暂时读取不到模型状态，稍后会自动重试。'})
          poll=window.setTimeout(()=>void status(),4500)
        }
      }finally{
        if(begin&&!startup.signal.aborted)setRetrying(false)
      }
    }
    void status(true)
    return ()=>{clearTimeout(poll);startup.abort()}
  },[sessionRev,retry])
  useEffect(()=>()=>{active.current?.abort();active.current=null},[])
  useEffect(()=>{if(override&&view===data)setOverride(undefined)},[override,view,data])
  useLayoutEffect(()=>{
    if(thread.current.id!==view.id||view.expired&&!thread.current.expired){
      setNotice(undefined);setText('');setMode('chat');setSource('auto');setMinutes(undefined)
      setEdits(new Map())
      setDesktopLines([]);setDesktop(undefined);setDesktopOpen(false);setFeedActive(false)
    }
    thread.current={id:view.id,expired:view.expired}
  },[view.id,view.expired])
  useEffect(()=>{
    if(live&&!pending&&(view.expired||live.id!==view.id)){
      const req=active.current
      active.current=null
      req?.abort()
      setLive(undefined);setOperation(undefined)
    }
  },[live,pending,view.expired,view.id])
  useEffect(()=>{
    setEdits(prev=>{
      const entries=[...prev].filter(([key])=>view.turns.some(t=>t.key===key&&!t.saved))
      return entries.length===prev.size?prev:new Map(entries)
    })
    if(view.expired||review&&(review.rev!==view.rev||review.id!==view.id))setReview(undefined)
    setTransfer(undefined)
    showPeer(false)
    setComparison(undefined)
    if(!view.turns.length)setFind(false)
  },[view.expired,view.id,view.rev])
  const edit=useCallback((key:string,value?:string)=>setEdits(prev=>{
    const next=new Map(prev)
    if(value===undefined)next.delete(key)
    else next.set(key,value)
    return next
  }),[])
  const save=useCallback((turn:Turn,content:string)=>setReview({turn,content,id:view.id,rev:view.rev}),[view.id,view.rev])
  // The composer remains mounted when the first answer starts. A suggestion
  // fills the current input only; it never sends or silently widens its scope.
  const draft=useRef({text,minutes,source,mode})
  useLayoutEffect(()=>{draft.current={text,minutes,source,mode}},[text,minutes,source,mode])
  const fill=useCallback((prompt:string)=>{
    const undo=draft.current.text&&draft.current.text!==prompt?draft.current:undefined
    // Reconciling a failed send clears 'check', not the original request.
    // Restoring it and undoing must still leave both drafts recoverable.
    setNotice(prev=>prev?.check||prev?.recover?{...prev,undo}:undo?{message:'已填入内容，尚未提交。',undo}:undefined)
    setText(prompt)
    setMinutes(undefined)
    focus()
  },[focus])
  const clearUndo=()=>setNotice(prev=>prev?.check||prev?.recover?{...prev,undo:undefined}:undefined)
  function restore(){
    if(!notice?.undo)return
    setText(notice.undo.text);setMinutes(notice.undo.minutes)
    setSource(notice.undo.source);setMode(notice.undo.mode);clearUndo();focus()
  }
  const stop=async()=>{
    const request=active.current
    try{
      if(live?.computer&&desk.current&&workspace?.running)await desk.current.stop()
    }finally{
      if(active.current===request)request?.abort()
    }
  }
  function report(e:unknown,previous?:string){
    // A lost response is not proof that the server rolled the action back.
    // Offer a revision-checked read, never a blind replay.
    const expired=e instanceof ChatIssue&&e.expired
    const check=e instanceof ChatIssue?e.uncertain:disconnected(e)
    if(previous&&expired&&engine.provider==='codex'&&pairingPrompt(e.message)){
      // A direct 403 did not start this task. The credential has to be
      // renewed by the launcher. Never repeat the send on reconnection.
      setEngine(current=>({...current,state:'missing',detail:e.message}))
      setNotice(draft.current.text&&draft.current.text!==previous?
        {message:'本次请求未执行。',recover:previous}:undefined)
    }else setNotice({message:errMsg(e),check,recover:previous})
    if(expired)reload()
  }
  async function send(q:string){
    if(engine.state==='missing'||blocked)return
    setLanding(false)
    const useComputer=computer||!!web
    // React applies the mode switch after this event. Send the correct
    // request now instead of resubmitting from an effect after mounting.
    if(web)revealWorkspace()
    const target={client,id:workspace?.id||undefined}
    let browsing=!!web
    const modified=doc&&!doc.saved?edits.get(doc.key)?.trim():undefined
    const allowedEdit=engine.provider!=='codex'||source!=='general'||doc?.desk==='general'
    const edited=!useComputer&&allowedEdit&&doc&&modified&&modified!==doc.output?{key:doc.key,content:modified}:undefined
    const req=new AbortController()
    active.current=req
    setOperation('send');setNotice(undefined);setText('');setFind(false)
    approveStyle(undefined)
    setLive({text:q,steps:[],refs:[],output:'',title:'',kind:'answer',computer:useComputer,stamp,id:view.id})
    try{
      const grant=planned&&engine.profile?{profile:engine.profile,
        presentationPin:styleKey&&styleKey===approvedStyle&&q===text.trim()?style?.pin:undefined,
        files:files.length?await encodeFiles(files,req.signal):undefined}:undefined
      req.signal.throwIfAborted()
      const complete=await converse(sessionRev,req.signal,view,q,source,e=>{
        if(req.signal.aborted||active.current!==req)return
        if(e.type==='browser'&&!browsing){
          browsing=true
          // Showing a read-only lookup must not enable computer tools on
          // the next message. Keep replies visible on narrow screens.
          setMounted(true)
          desk.current?.showWeb()
          setPane(wide())
        }
        setLive(prev=>{
          if(!prev)return prev
          switch(e.type){
            case 'browser':return {...prev,computer:true}
            case 'step':return {...prev,steps:[...prev.steps,e.step]}
            case 'refs':return {...prev,refs:e.refs}
            case 'start':return {...prev,title:e.title,kind:e.kind}
            case 'token':return {...prev,output:prev.output+e.text}
            default:return prev
          }
        })
      },edited,useComputer?target:undefined,automatic&&!edited?target:undefined,grant)
      if(!req.signal.aborted){setOverride(complete);setEngine(complete.engine)}
    }catch(e){
      if(active.current===req){
        if(browsing&&!wide())setPane(false)
        setText(t=>t||q)
        if(req.signal.aborted)setNotice({
          message:useComputer||browsing?browserOnly?'已停止电脑任务。已完成的操作会保留。':'已停止电脑任务。已完成的操作和文件会保留。':
            planned?'已停止本轮。已发送给模型的内容无法撤回。':
            engine.provider==='codex'?'已停止生成。已发给 Codex 的内容无法撤回，重发前请先核对记录。':'已停止生成。已启动的后台核查仍可能完成，未保存私稿。',
          recover:q,check:true,
        })
        else report(e,q)
      }
    }finally{
      if(active.current===req){
        active.current=null;setOperation(undefined);setLive(undefined)
        if(matchMedia('(pointer:fine)').matches&&document.activeElement===document.body)focus()
      }
    }
  }
  function openDraft(plan:Transfer){
    if(plan.stamp!==stamp||active.current||workspaceOwner()!==owner)return
    if(plan.mode==='meeting'){
      const entry=chatMeeting(plan.goal,source,computer)
      if(!entry)return
      meetingEntry.offer(entry)
      setText('')
      location.hash='#/meeting-desk'
      return
    }
    if(plan.mode==='review'){
      const address=simpleReviewAddress(plan.goal)
      if(!address)return
      reviewEntry.offer({address})
      location.hash='#/desk'
      return
    }
    if(plan.mode==='studio')return sendToStudio(plan.goal,actor,sessionRev)
    const watch=watchInput(plan.goal,plan.minutes)
    if(watch)offerWatch(watch,sessionRev,actor)
  }
  function leaveWithDraft(plan:Transfer){
    if(unsaved)setTransfer(plan)
    else openDraft(plan)
  }
  function afterMeeting(go:()=>void){
    if(meetingLeave.current)meetingLeave.current(go)
    else go()
  }
  function openWork(item:HomeWork,fromInput=false){
    const invitation=team&&item.kind==='meeting'&&!!item.record
    if((!home&&!invitation&&item.kind!=='desktop')||active.current||workspaceOwner()!==owner)return
    const next={...item,key:crypto.randomUUID(),anchor:last?.key,prompt:fromInput?item.goal:undefined}
    changeWork(next)
  }
  function changeWork(next:WorkItem|'home'|'close'){
    if(work&&editingWork.current){replaceWork(next);return}
    afterMeeting(()=>displayWork(next))
  }
  function displayWork(next:WorkItem|'home'|'close'){
    if(workspaceOwner()!==owner)return
    replaceWork(undefined)
    editingWork.current=false
    if(typeof next==='string'){
      setWork(undefined);overview.refresh()
      if(next==='home'){
        if(computer)toggleComputer(false)
        setDesktopOpen(false);setDesktopLines([]);setFeedActive(false)
        setLanding(true);setFind(false)
      }
      else focus()
      return
    }
    editingWork.current=!!next.prompt&&(next.kind==='watch'||next.kind==='studio')
    if(next.prompt&&draft.current.text.trim()===next.prompt){setText('');setMinutes(undefined);setMode('chat');clearUndo()}
    setFind(false);setWork(next);setLanding(false)
  }
  useEffect(()=>{
    if(!home||empty||disabled)return
    const back=()=>changeWork('home')
    window.addEventListener('nexus-return-home',back)
    return ()=>window.removeEventListener('nexus-return-home',back)
  })
  function closeWork(){
    changeWork('close')
  }
  function submit(next:ChatMode,value:string){
    const q=value.trim()
    if(!q||draftIssue(next,q,planned)||active.current)return
    if(next==='chat'&&remember&&text.trim()===q){
      setPreference(remember)
      return
    }
    if(next==='chat'&&progressQuery){
      if(owner===workspaceOwner()&&q===text.trim()){
        setTasksOpen(progressQuery);setText('');clearUndo()
      }
      return
    }
    setFeedActive(false)
    if(next==='chat'&&delegation){
      if(q===text.trim()&&owner===workspaceOwner())showPeer(true)
      return
    }
    if(next==='chat'&&inspectDesktop&&action?.kind==='desktop'&&action.goal===q){
      if(workspaceOwner()!==owner)return
      if(inspectDesktop==='status'||inspectDesktop==='files'&&!desktopOpen){
        openWork(action,true)
        return
      }
      const id=crypto.randomUUID()
      const reply=gesture?gestureProgress(gesture):{
        open:'已展开我的云电脑。接下来要做什么，直接在这里告诉我。',
        hide:'已收起云电脑，正在运行的任务会继续。',
        terminal:'已打开终端。',files:'已打开工作文件夹。',browser:'已打开云电脑浏览器。',
        plan:'正在准备操作，等你确认后再执行。'
      }[inspectDesktop]
      setDesktopLines(lines=>[...lines.slice(-15),{id,anchor:last?.key,question:q,reply}])
      setText('');setLanding(false);clearUndo()
      if(work?.kind==='desktop')setWork(undefined)
      if(gesture&&'view' in gesture&&!gesture.view){focus();return}
      if(inspectDesktop==='hide')hideDesktop()
      else{
        openDesktop()
        setDesktop({id,action:inspectDesktop,goal:q,gesture})
      }
      return
    }
    if(home&&!computer){
      if(next!=='chat')return openWork({kind:next,goal:q,minutes:next==='watch'?minutes:undefined},true)
      if(action&&action.goal===q)return openWork(action,true)
    }
    if(next==='chat'&&source==='auto'&&!computer){
      const period=briefIntent(q)
      if(period){
        if(workspaceOwner()===owner){showBriefing(period);setText('')}
        return
      }
    }
    const entry=next==='chat'&&chatMeeting(q,source,computer)
    if(entry)return leaveWithDraft({mode:'meeting',goal:q,stamp})
    if(next==='chat')return void send(q)
    if(computer)return
    leaveWithDraft({mode:next,goal:q,minutes:mode==='watch'?minutes:undefined,stamp})
  }
  async function change(type:'reset'|'save'|'check'){
    if(active.current)return
    const req=new AbortController()
    active.current=req
    setOperation(type);setReset(false);setReview(undefined)
    if(type!=='check')setNotice(undefined)
    try{
      const body=type==='check'?undefined:type==='save'&&review?
        {id:review.id,rev:review.rev,key:review.turn.key,content:review.content,confirmed:true}:
        {id:view.id,rev:view.rev}
      const result=await call(type==='check'?'':type,sessionRev,AbortSignal.any([req.signal,AbortSignal.timeout(15000)]),body)
      const changed=readChat(await result.json())
      if(!req.signal.aborted){
        setOverride(changed)
        if(type==='check'){
          if(changed.expired)reload()
          const match=notice?.recover&&changed.rev>view.rev&&notice.recover===changed.turns.at(-1)?.text
          const message=changed.expired?'资料或授权已更新，旧对话已隐藏。':
            match?'最新记录有相同提问，请先核对回复，避免重复提交。':
            changed.rev>view.rev?'已读取最新记录，请核对结果。':'暂时没有更新，请核对进度后再操作。'
          setNotice(!changed.expired&&changed.id===view.id?{message,recover:notice?.recover,undo:notice?.undo}:{message})
        }
        if(type==='reset'){setWork(undefined);replaceWork(undefined);setLanding(home);setText('');setSource('auto');setMode('chat');setMinutes(undefined);setFind(false)}
        focus()
      }
    }catch(e){
      if(!req.signal.aborted){
        if(type==='check'){
          if(e instanceof ChatIssue&&e.expired)reload()
          setNotice({...notice,message:'暂时无法核对记录，请检查工作台连接后重试。',check:true})
        }
        else report(e)
      }
    }finally{
      if(active.current===req){active.current=null;setOperation(undefined)}
    }
  }
  const task=work&&{key:work.key,anchor:work.anchor,content:<HomeActivity key={work.key} item={work} actor={actor}
    desktop={canUseMac&&work.kind==='desktop'&&<DesktopSnapshot revision={sessionRev} question={work.goal}
      open={openDesktop}/>}
    sessionRev={sessionRev} overview={overview} open={openWork} onClose={closeWork} leaveRef={meetingLeave} editing={editingWork}
    onAsk={value=>{setSource('auto');setMode('chat');fill(value)}}/>}
  const workspaceLabel=persistent?'本机独立工作区 · 持久文件':browserOnly?'本机临时浏览器':'临时 Linux 工作区'
  return <div className={'nx-split'+(computer?' nx-computer':'')+(pane?' nx-dual':'')+(desktopShown?' ld-shown':'')}>
  <section className={'nx-chat'+(home?' nx-home':'')+(empty?' nx-empty':'')} aria-label="Nexus 对话">
    <div className="nx-toolbar">
      <EngineStatus engine={engine} sending={!!live&&!web} browsing={!!live&&!!web&&!web.summarize}/>
      <div className="nx-actions">
        {notices.button}
        {canSeeTasks&&<button type="button" className="nx-task-progress" data-service={runtime} aria-label="任务进度" aria-description={runtime==='degraded'?'部分后台服务异常，展开查看':undefined} title={runtime==='degraded'?'部分后台服务异常，展开查看':'查看任务进度'} aria-haspopup="dialog" aria-expanded={!!tasksOpen}
          onClick={()=>setTasksOpen('tasks')}><Activity size={17}/><span>任务进度</span></button>}
        {home&&!computer&&!empty&&<button className="hm-back" aria-label="回到管家主页" title="回到管家主页" disabled={disabled}
          onClick={()=>changeWork('home')}><House size={17}/></button>}
        {home&&!computer&&<button className="hm-progress" aria-label="我的事项" disabled={disabled}
          onClick={()=>openWork({kind:'progress',goal:''})}><ListTodo size={17}/><span>我的事项</span>
          {overview.attention>0&&<b>{overview.attention}</b>}</button>}
        {view.turns.length>0&&!empty&&<button type="button" className="nx-find-button" ref={findButton} aria-label="查找当前对话" aria-pressed={find}
          title="查找当前对话" onClick={()=>setFind(!find)}><TextSearch size={17}/></button>}
        {canUseMac&&<button type="button" className="ld-entry" disabled={disabled} aria-label="云电脑" aria-pressed={desktopShown} title={desktopShown?'收起云电脑':'打开管家的云电脑'}
          onClick={desktopShown?hideDesktop:openDesktop}><MonitorCog size={16}/><span>云电脑</span></button>}
        <button type="button" className="nx-computer-toggle" disabled={!computer&&!pane&&disabled}
          aria-label={pane?'收起电脑':computer?'查看电脑':canUseMac?'网页工作区':'使用电脑'}
          title={pane?'收起面板，保留工作区和当前控制权':computer?'查看工作区':'在独立工作区里访问公开网页'}
          onClick={()=>pane||computer?setPane(!pane):toggleComputer(true)}>
          {pane?<PanelRightClose size={15}/>:<Monitor size={16}/>}
          <span>{pane?'收起电脑':computer?'查看电脑':canUseMac?'网页工作区':'使用电脑'}</span>
        </button>
        {view.turns.length>0&&!empty&&<button onClick={()=>setReset(true)} disabled={disabled} className="nx-reset" aria-label="新对话" title="新对话"><SquarePen size={15}/><span>新对话</span></button>}
      </div>
    </div>
    {!empty&&<ChatHistory work={task} desktopLines={desktopLines} desktopShown={desktopShown} livePage={desktopShown&&!!desktopView} feedHere={feedHere} turns={view.turns} pending={pending} edits={edits} edit={edit} save={save}
      watch={canWatch?setComparison:undefined}
      find={find} closeFind={()=>{setFind(false);findButton.current?.focus()}}
      webState={workspaceOffline?null:workspace} webReady={!team&&!workspace?.fileOnly&&engine.provider==='codex'&&engine.state!=='missing'&&mode==='chat'&&(computer||source==='auto')}
      computer={computer} browserOnly={browserOnly} chatting={mode==='chat'}
      fill={fill} useComputer={()=>toggleComputer(true)} disabled={disabled}/>}
    <div className={empty?'nx-welcome':'nx-dock'}><div className="nx-center">
      {empty&&home&&!computer?<HomeIntro open={openWork} attention={overview.attention}
        resume={view.turns.length?()=>setLanding(false):undefined}/>:empty&&<div className="nx-hello">{mark(39)}<h1>{computer?'想让我用电脑做什么？':headings[mode]}</h1></div>}
      {view.expired&&empty&&<p className="nx-expired">引用的资料或授权已更新，旧对话已隐藏。可以按最新资料重新提问。</p>}
      {!live&&!work&&!computer&&!desktopShown&&!disabled&&notices.message}
      {notice&&<div className="nx-alert" role={notice.undo?'status':'alert'}>
        <span>{notice.message}</span>
        {notice.undo&&<button type="button" onClick={restore}><Undo2 size={14}/>撤销替换</button>}
        {notice.recover&&notice.recover!==text&&<button type="button" onClick={()=>fill(notice.recover!)} disabled={disabled}><ArrowDownToLine size={14}/>恢复上条提问</button>}
        {notice.check&&<button type="button" disabled={disabled} onClick={()=>void change('check')}><RefreshCw size={14}/>{operation==='check'?'正在核对':'核对记录'}</button>}
        <button type="button" aria-label="关闭提示" onClick={()=>setNotice(undefined)}><X size={15}/></button>
      </div>}
      {blocked&&!meeting&&!inspectDesktop&&<div className="nx-alert" role="status"><span>{blocked}</span>
        {!pane&&<button type="button" onClick={()=>revealWorkspace()}>查看工作区</button>}
        {!computer&&web&&!disabled&&<button type="button" onClick={()=>setSource('general')}>仅对话</button>}
      </div>}
      {receipt?.scope===scope&&<div className="nx-alert nx-peer-receipt" role="status">
        <span>委托已送达中继，收件管家为 {receipt.to}。</span>
        {home?<button onClick={()=>openWork({kind:'peers',goal:''})}>查看小组回执</button>:<a href="#/handoff?peers=1">查看小组回执</a>}
        <button type="button" aria-label="关闭委托回执" onClick={()=>setReceipt(undefined)}><X size={14}/></button>
      </div>}
      {!(home&&planned)&&!remember&&!files.length&&!disabled&&!unsaved&&!computer&&!delegation&&!web&&!view.expired&&mode!=='studio'&&
        <AgencyChoose text={text} revision={sessionRev}/>}
      {style&&!disabled&&<label className="nx-chat-style"><input type="checkbox" checked={approvedStyle===styleKey}
        onChange={e=>approveStyle(e.target.checked?styleKey:undefined)}/>
        本轮普通对话使用偏好「{style.labels.join('、')}」
      </label>}
      <ChatComposer home={home} progressQuery={progressQuery} desktopShown={desktopShown} desktopAction={inspectDesktop} browserPreview={gesture&&gesturePreview(gesture)} action={action} openWork={openWork} delegation={!!delegation} period={briefPeriod} text={text} source={source} mode={mode} minutes={minutes} team={team} empty={empty} computer={computer} web={web}
        browserOnly={browserOnly} fileOnly={workspace?.fileOnly} disabled={disabled} sending={!!live} engine={engine} last={last} blocked={blocked} input={input}
        duty={home&&planned&&!remember&&!files.length&&!disabled&&!unsaved&&!delegation&&!view.expired&&mode==='chat'?
          <AgencyChoose text={text} revision={sessionRev}/>:undefined}
        remember={!!remember} files={files} chooseFiles={attachmentScope&&(!unsaved||files.length)?next=>{
          const issue=fileIssue(next)
          if(issue){setNotice({message:issue});return}
          setNotice(undefined)
          setSelection(next.length?{scope:attachmentScope,files:next}:undefined)
          if(next.length)setSource('general')
          approveStyle(undefined)
          focus()
        }:undefined}
        update={next=>{setText(next);if(!next.trim())setMinutes(undefined);if(notice?.undo)clearUndo()}} setSource={setSource}
        setMode={next=>{setMode(next);focus()}} setMinutes={setMinutes} toggleComputer={toggleComputer}
        retrying={retrying} retry={()=>{setRetrying(true);setRetry(n=>n+1)}} stop={()=>void stop()} submit={submit} fill={fill}
        reviewAddress={blocked?undefined:reviewAddress} reviewWeb={()=>leaveWithDraft({mode:'review',goal:text,stamp})}/>
      {home&&empty&&!computer&&<HomeStart overview={overview} open={openWork} fill={s=>{setSource('auto');setMode('chat');fill(s)}}
        showPeers={engine.provider==='codex'}/>}
    </div></div>
    {replacement&&<Confirm title={typeof replacement==='string'?'放弃当前草稿？':'切换到新事项？'} copy="未提交的内容会丢失。已开始的后台任务仍会继续。"
      ok={typeof replacement==='string'?'放弃草稿':'切换事项'} onConfirm={()=>displayWork(replacement)} close={()=>replaceWork(undefined)}/>}
    {briefing&&<BriefingDialog initial={briefing} actor={actor} revision={sessionRev} close={()=>showBriefing(undefined)}/>}
    {canSeeTasks&&tasksOpen&&<RuntimeTasks initial={tasksOpen} canUsePeers={canUsePeers} key={actor+'-'+sessionRev} revision={sessionRev} canUseMac={canUseMac} disabledNavigation={disabled}
      openDesktop={app=>{
        openDesktop()
        if(app)setDesktop({id:crypto.randomUUID(),action:app,goal:'',fromHistory:true})
      }} onClose={()=>setTasksOpen(undefined)} openWork={home&&!computer&&!disabled?item=>{
        const target=workFromLink(item.href,item.title)
        if(target)openWork(target)
      }:undefined}/>}
    {delegation&&<PeerChat onGroup={home?()=>{showPeer(false);openWork({kind:'peers',goal:''})}:undefined} key={JSON.stringify([scope,text])} open={previewPeer} intent={delegation} owner={owner}
      sessionRev={sessionRev} close={()=>showPeer(false)}
      normal={()=>{showPeer(false);setSource('general');focus()}}
      sent={to=>{window.dispatchEvent(new Event('nexus-peers-changed'));showPeer(false);setText('');setReceipt({to,scope});setNotice(undefined);focus()}}/>}
    {inspectDesktop?<p className="nx-foot"><ShieldCheck size={14}/><span id="nx-codex-scope">{gesture&&'view' in gesture&&!gesture.view?
      '当前没有实时画面。不会读取其他网页或把消息交给模型。':gesture?.op==='browse'?
      '仅在本站浏览。文字分析按步骤使用 Codex 额度，视觉选链仅调用本机视觉服务。登录和验证由你完成。':gesture?.op==='assist'?
      '发送后将问题和已过滤的当前网页信息交给 Codex，使用账户额度。请勿提交敏感信息。':gesture?.op==='observe'?
      (gesture.target?'只在当前页查找匹配链接。打开后网站会收到访问请求。':'只读取当前页的文字和链接，不会发送给模型。'):gesture?
      '使用管家的专属浏览器，网站可能使用已有登录状态。不会发送聊天内容。':inspectDesktop==='plan'?
      '仅将这条任务描述交给 Codex 生成方案。确认前不会运行。':'只查看当前管家的云电脑，不运行命令，不发送给模型。'}</span></p>:
    progressQuery?<p className="nx-foot"><ShieldCheck size={14}/><span id="nx-codex-scope">{progressQuery==='recall'?'只查看本人已确认的记忆，不发送给模型。':progressQuery==='cooperation'?'只查看协作状态，不发送消息或调用模型。':'只查看当前身份的任务进度，不发送给模型。'}</span></p>:
    action?<p className="nx-foot"><ShieldCheck size={14}/><span id="nx-codex-scope">本次在对话内办理。确认前不会启动任务或发送资料。</span></p>:
    delegation?<p className="nx-foot"><ShieldCheck size={14}/><span id="nx-codex-scope">先在本机核对收件人和正文，确认后才发给小组。</span></p>:
      briefPeriod?<p className="nx-foot"><ShieldCheck size={14}/><span id="nx-codex-scope">只读本岗跟进记录。不发送给模型，不保存为对话。</span></p>:
      meeting||hasMeetingAccess(text)?<p className="nx-foot"><ShieldCheck size={14}/><span id="nx-codex-scope">本次在会议管家处理，不会传给聊天模型或搜索引擎。</span></p>:
      reviewAddress&&!blocked&&!planned?<p className="nx-foot nx-cloud-foot"><ShieldCheck size={14}/><span id="nx-codex-scope">仅带入网址。点「开始核阅」后，目标网站才会收到访问请求。</span></p>:
      browserNeeded&&blocked&&!live?<p className="nx-foot nx-cloud-foot"><ShieldCheck size={14}/><span id="nx-codex-scope">恢复工作区后请自行确认，管家不会自动重试。</span></p>:
      web&&engine.state==='missing'&&!live?<p className="nx-foot nx-cloud-foot"><ShieldCheck size={14}/><span id="nx-codex-scope">检查连接不会发送消息或访问网站。</span></p>:
      remember?<p className="nx-foot"><ShieldCheck size={14}/><span id="nx-codex-scope">在本机确认偏好，不发送给模型。</span></p>:
      planned?<p className="nx-foot nx-cloud-foot"><ShieldCheck size={14}/><span id="nx-codex-scope">
        {mode!=='chat'?'确认设置后才会启动任务。':engine.state==='missing'?'请先配置个人助理模型。':
          (files.length?'消息、相关对话和读取的附件内容将发送至 ':'消息、相关对话和获准资料将发送至 ')+engine.detail+
          (actor==='director'&&(source==='auto'||source==='sales')?'。客户跟进可推进演示时钟，私稿不会自动外发。':'。仅在这里答复。')}</span></p>:
      engine.provider==='codex'?<CodexScope computer={computer} mode={mode} source={source} workspace={workspaceLabel} web={web} automatic={automatic}
        localReceipt={!live&&!pending&&!text.trim()&&mode==='chat'&&(computer||source==='auto')&&!!last?.workspace&&last.model==='本机浏览器'&&last.steps.some(s=>!!s.web)}/>:<p className="nx-foot"><ShieldCheck size={14}/>{computer?
      <span>{workspaceLabel} · 只读访问公网。外部网站会收到访问的网址或搜索词。{persistent?'文件仅在当前身份的工作区保留。':browserOnly?'请勿输入敏感信息。':'收起保留现场，销毁会清除文件。'}</span>:
      team?<span>本机对话 · 仅使用本岗位输入和获准的个人记忆</span>:<span>本机合成资料{actor==='director'?' · 跟进可推进演示时钟':''} · 确认才存私稿，不外发</span>}</p>}
    {preference&&preference===remember&&<ChatPreference text={preference} revision={sessionRev} close={()=>setPreference(undefined)}
      saved={recall=>{
        setPreference(undefined);setText('');approveStyle(undefined);setRetry(n=>n+1)
        setNotice({message:recall?'已在管家收件箱记住 30 天。发送时可选择可用的表达偏好。':'已记住 30 天。可在管家收件箱开启记忆引用。'})
      }}/>}
    {reset&&<Confirm title="开始新对话？" copy="将清空当前身份的对话记录和本页未提交的内容。已保存的客户私稿和各工作台进度会保留。" ok="清空并开始" onConfirm={()=>{setReset(false);afterMeeting(()=>void change('reset'))}} close={()=>setReset(false)}/>}
    {transfer?.stamp===stamp&&<Confirm title="要离开当前文稿吗？" copy="手动编辑的文稿还没有保存。离开会丢失这些修改。请先取消并复制或下载文稿，或确认放弃修改。"
      ok="放弃修改并继续" onConfirm={()=>openDraft(transfer)} close={()=>setTransfer(undefined)}/>}
    {candidate&&!disabled&&<WebComparisonWatch turn={candidate} thread={view} actor={actor} rev={sessionRev} owner={owner}
      unsaved={unsaved||!!text.trim()} close={()=>setComparison(undefined)}
      stale={()=>{setComparison(undefined);setNotice({message:'对话或授权已变化，未转入网址。请重新核对资料。'});reload()}}/>}
    {review&&!view.expired&&review.id===view.id&&review.rev===view.rev&&<Overlay title={review.turn.proposal?.replaces?'更新客户跟进里的私稿？':'保存到客户跟进？'} close={()=>setReview(undefined)} sub="远川设备 · 林岚的私有草稿箱">
      <p className="confirm-text">{review.turn.proposal?.replaces?'确认后将用以下内容更新现有私稿，并重新标记为待复核。':'确认后以下内容会成为待复核的私稿。'}不会发送给客户。</p>
      <div className="nx-preview">{review.content}</div>
      <div className="actions-row end"><button className="btn" onClick={()=>setReview(undefined)}>返回修改</button><button className="btn primary" onClick={()=>void change('save')}>确认保存私稿</button></div>
    </Overlay>}
  </section>
  {canUseMac&&desktop&&<LocalDesktop key={actor+'-'+sessionRev} owner={actor==='lin'?'林岚的管家':'Nexus 管家'} revision={sessionRev} request={desktop}
    shown={desktopShown} close={hideDesktop} report={updateDesktopReply} onFeed={setFeedActive} onView={setDesktopView} compose={value=>{setMode('chat');fill(value)}}/>}
  {mounted&&<Workspace ref={desk} openLocal={canUseMac?openDesktop:undefined} sessionRev={sessionRev} client={client} onChange={setWorkspace} onOffline={setWorkspaceOffline} onUnavailable={()=>setWorkspace(null)}
    onClose={()=>setPane(false)} onStop={()=>{if(live?.computer)active.current?.abort()}}/>}
  </div>
}
