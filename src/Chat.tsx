import {useCallback,useEffect,useLayoutEffect,useRef,useState} from 'react'
import {
  Activity,ArrowDownToLine,ArrowLeftRight,Cloud,House,Monitor,MonitorCog,PanelRightClose,RefreshCw,TextSearch,ShieldCheck,SquarePen,Undo2,X,
} from 'lucide-react'
import type {Actor} from '../shared/flows.ts'
import type {ChatView,Engine,Source,Turn} from '../shared/chat.ts'
import {draftContext} from '../shared/chat-edit.ts'
import type {ComputerState} from '../shared/computer.ts'
import {directReminder} from '../shared/companion.ts'
import {webTask,type WebTask} from '../shared/web-intent.ts'
import {Overlay,Confirm} from './ui.tsx'
import {mark,type Live} from './ChatTurn.tsx'
import {peerIntent,type PeerKind} from './peer-intent.ts'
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
import {draftIssue,keepDraft,readDraft,sameDraft,watchInput,type ChatMode,type ComposerDraft} from './chat-draft.ts'
import {desktopImageKey,workspaceOwner} from './workspace-intent.ts'
import {chatEntry,reviewEntry,simpleReviewAddress} from './workbench-intent.ts'
import {DesktopSnapshot,LocalDesktop,selectDesktopTool,useBrowseChoice,type DesktopRequest} from './LocalDesktop.tsx'
import {offerDesktop} from './desktop-tool.ts'
import {desktopPanel,desktopIntent,type DesktopDraft,type DesktopIntent,type DesktopTask} from '../shared/desktop.ts'
import {confirmBrowse,desktopGesture,gesturePreview,gestureProgress,type BrowserGesture,type BrowseChoice} from './desktop-navigation.ts'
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

const computerLink=()=>new URLSearchParams(location.hash.split('?')[1]).get('computer')==='1'
const onChatPage=()=>!location.hash||/^#\/?(?:assistant|home)(?:\?|$)/.test(location.hash)
const wide=()=>matchMedia('(min-width: 1021px)').matches
const disconnected=(e:unknown)=>e instanceof TypeError||e instanceof SyntaxError||e instanceof DOMException&&e.name==='TimeoutError'
const errMsg=(e:unknown)=>disconnected(e)?'工作台连接中断，请先核对结果。':e instanceof Error?e.message:'请稍后再试。'
type Props={home?:boolean;runtime?:RuntimeState;team?:boolean;localDesktop?:boolean;desktopAgent?:boolean;data:ChatView;sessionRev:number;actor:Actor;reload:()=>void}
type Review={turn:Turn;content:string;rev:number;id:string}
type Transfer={mode:Exclude<ChatMode,'chat'>|'review'|'meeting';goal:string;minutes?:number;stamp:string}
type Operation='save'|'reset'|'send'|'check'
type Notice={message:string;recover?:ComposerDraft;check?:boolean;undo?:ComposerDraft;inbox?:boolean}
const headings={
  chat:'今天想先办哪件事？',
  watch:'有什么需要我持续关注？',
  studio:'想把哪件事交给我做？',
}
const draftNotes={
  chat:'已保留另一条未发送的消息。',
  watch:'已保留跟进草稿和复查周期。',
  studio:'已保留执行任务草稿。',
}

function EngineStatus({engine,sending,browsing}:{engine:Engine;sending:boolean;browsing:boolean}){
  const codex=engine.provider==='codex'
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

function CodexScope({computer,mode,source,workspace,web,localReceipt,automatic,desktop,imageGranted,workspaceImages,revokeImage}:{
  computer:boolean;mode:ChatMode;source:Source;workspace:string;web:WebTask|null;localReceipt:boolean;automatic:boolean;desktop:boolean;imageGranted:boolean;workspaceImages:boolean;revokeImage:()=>void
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
        source==='general'?'本轮只发通用问答或文稿和已授权的记忆给 Codex，使用账户额度。':
        desktop?'Codex 按需使用云电脑'+(imageGranted?'和网页局部截图':'，看图前会询问')+'，使用账户额度。':
        '消息和获准引用的资料会发往 Codex，使用账户额度。'+
          (automatic?'按需浏览时网站会收到搜索词或网址。':'')}</span>
      <button type="button" onClick={()=>setOpen(true)} aria-haspopup="dialog">发送范围</button>
    </span></p>
    {open&&<Overlay title="哪些内容会发给 Codex？" sub={computer?workspace:'管家对话'} close={()=>setOpen(false)}>
      <div className="nx-scope-details">
        <p><strong>管家对话</strong>发送后，管家会按需选择资料。消息、相关对话和获准引用的资料会发往 Codex。点输入框的「＋」可以为下一条消息指定资料。</p>
        <p><strong>云电脑</strong>管家自行决定是否查网页。Codex 可收到当前站点、近期操作摘要、过滤后的页面内容和工具结果。网站会收到访问请求或搜索词。未指定站点时，公开搜索使用必应。登录与验证由你接管，文件查询和只读计算自动完成，普通脚本需先确认。</p>
        <p><strong>网页看图</strong>只在需要且获准后，才会将云电脑网页的局部截图发给 Codex。不会截取你的 Mac 桌面。「本次对话允许」仅限当前页面。「此工作区允许」在本浏览器当前身份下跨对话生效，切换身份后失效。</p>
        {imageGranted&&<div className="nx-image-setting">
          <p>{workspaceImages?'此工作区':'本次对话'}已获准看图。撤销后，后续消息需要重新授权。已开始的操作请在云电脑中停止。</p>
          <button className="btn" type="button" onClick={revokeImage}>撤销{workspaceImages?'此工作区':'本次对话'}看图授权</button>
        </div>}
        <p><strong>限制资料范围</strong>选择「不查网页和业务资料」后，本轮仅使用提问、当前会话最近十二轮相关通用问答或文稿、你编辑的通用文稿和获准使用的记忆。</p>
        <p><strong>个人记忆</strong>开启「允许 Codex 引用记忆」后，普通问答可用最多八条相关记忆，选择工具时也能参考职责和偏好。旧授权仍只用于普通问答，最多四条。操作规划不会把记忆写入搜索词或命令。<a className="text-button" href="#/companion?settings=1" onClick={()=>setOpen(false)}>管理记忆设置</a></p>
        <p><strong>网页工作区</strong>明确要求打开或搜索时，浏览器会在本机执行。若需总结，已核对的标题和可见文字会交给 Codex。请勿输入敏感信息。</p>
        <p><strong>额度与权限</strong>对话使用已登录的 Codex 账户额度。停止生成无法撤回已发出的内容。无人值守的定时巡查不会调用 Codex。执行中心须另选 Codex 并确认范围。单次委托可能调用多次，关闭页面后仍会继续。写入业务系统仍需批准。</p>
      </div>
    </Overlay>}
  </>
}

export function Chat({home=false,runtime,team,localDesktop,desktopAgent,data,sessionRev,actor,reload}:Props){
  const [desktop,setDesktop]=useState<DesktopRequest>()
  const [desktopOpen,setDesktopOpen]=useState(false)
  // Undefined until the browser has appeared, empty while its screen is
  // unavailable. A manually opened browser may have no desktop chat turn.
  const [desktopView,setDesktopView]=useState<string>()
  const [feedVisible,setFeedVisible]=useState(false)
  const trackView=useCallback((view:string,feed:boolean)=>{
    setDesktopView(view)
    setFeedVisible(feed)
  },[])
  const [imageGrant,grantImages]=useState<string>()
  const [textOnly,setTextOnly]=useState(false)
  const [feedActive,setFeedActive]=useState(false)
  const [desktopLines,setDesktopLines]=useState<DesktopLine[]>([])
  const updateDesktopReply=useCallback((id:string,reply:string,task?:DesktopTask,draft?:DesktopDraft,suggestedUrl?:string)=>{
    setDesktopLines(lines=>lines.map(l=>l.id===id?{...l,reply,task,draft,suggestedUrl}:l))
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
  const [engine,setEngine]=useState<Engine>(data.engine)
  const canUsePeers=!team&&engine.provider==='codex'&&!pairingPrompt(engine.detail)&&(actor==='director'||actor==='lin')
  useLayoutEffect(()=>{setEngine(data.engine)},[data.engine])
  const [retry,setRetry]=useState(0)
  const [retrying,setRetrying]=useState(false)
  const [text,setText]=useState(entry?.text||restored?.text||restored?.interrupted||'')
  const [source,setSource]=useState<Source>(entry?'auto':restored?.source??'auto')
  const [mode,setMode]=useState<ChatMode>(entry?'chat':restored?.mode??'chat')
  const [minutes,setMinutes]=useState<number|undefined>(restored?.minutes)
  const [held,setHeld]=useState<ComposerDraft|undefined>(restored?.held)
  const [live,setLive]=useState<Live&{stamp:string}>()
  const [previewPeer,showPeer]=useState(false)
  const [receipt,setReceipt]=useState<{scope:string;to:string;kind:PeerKind}>()
  const [briefing,showBriefing]=useState<BriefPeriod>()
  const [operation,setOperation]=useState<Operation>()
  const [review,setReview]=useState<Review>()
  const [transfer,setTransfer]=useState<Transfer>()
  const [comparison,setComparison]=useState<Turn>()
  const [reset,setReset]=useState(false)
  const [find,setFind]=useState(false)
  const [notice,setNotice]=useState<Notice|undefined>(()=>{
    // Controls are locked during a send. After failure the next draft may
    // already have a different source, task type or workspace.
    const prior=restored?.interrupted?
      {recover:{text:restored.interrupted,source:restored.source,mode:'chat' as const,computer},check:true}:restored?.failure
    if(prior)return {...prior,message:prior.check?'上次请求的结果尚未确认，请先核对记录。':'已保留上次提问，重发前请先查看记录。'}
  })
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
        const failure=notice?.recover?{recover:notice.recover,check:!!notice.check}:undefined
        keepDraft(owner,scope,{text,source,mode,minutes,edits,interrupted:pending?.text,held,failure})
      }
    }
  },[owner,scope,text,source,mode,minutes,edits,pending?.text,notice,held])
  useLayoutEffect(()=>{
    keepDraft(owner,scope)
    return ()=>backup.current()
  },[owner])
  const desktopShown=canUseMac&&desktopOpen&&!pane
  const empty=(!view.turns.length||landing&&!computer)&&!pending&&!work&&!desktopShown&&!desktopLines.length
  const last=view.turns.at(-1)
  const doc=view.turns.findLast(t=>t.kind!=='answer'&&(engine.provider!=='codex'||t.model===engine.model))
  const disabled=!!operation
  const notices=useChatNotices(sessionRev,canSeeTasks,{openWork:(home||team)&&!computer?openWork:undefined,invitationOnly:!home,disabledNavigation:disabled})
  const canWatch=!team&&!view.expired&&!!view.id
  const candidate=canWatch&&comparison&&view.turns.find(t=>sameComparison(t,comparison))
  const unsaved=view.turns.some(t=>!t.saved&&edits.has(t.key)&&edits.get(t.key)!==t.output)
  // Explicit navigation keeps its local preview. Optional browsing does not
  // create a workspace until the server confirms the model selected it.
  const reminderAt=!team&&!view.expired&&!computer&&mode==='chat'&&source==='auto'&&!hasMeetingAccess(text)&&
    (actor==='director'||actor==='lin')?directReminder(text.trim()):undefined
  const delegation=!reminderAt&&!team&&!view.expired&&!live&&!computer&&mode==='chat'&&source==='auto'&&
    (home||engine.provider==='codex'&&!pairingPrompt(engine.detail))&&(actor==='director'||actor==='lin')?
      peerIntent(text):undefined
  const briefPeriod=mode==='chat'&&!live&&!computer&&source==='auto'&&!delegation?briefIntent(text):undefined
  const meeting=mode==='chat'&&!live&&!delegation?chatMeeting(text.trim(),source,computer):null
  const progressQuery=canSeeTasks&&mode==='chat'&&source==='auto'&&!computer&&!live&&!meeting&&!delegation?runtimeView(text):undefined
  const desktopEligible=!reminderAt&&canUseMac&&!progressQuery&&mode==='chat'&&source==='auto'&&!delegation&&!live&&!meeting&&!hasMeetingAccess(text)
  const feedHere=desktopShown&&(!desktopAgent||feedVisible)&&feedActive&&desktopLines.at(-1)?.anchor===last?.key
  const desktopContext=!computer&&!pane&&!!desktop&&(desktop.action==='browser'||desktopView!==undefined)
  // Only explicit panel commands stay local. A capable desktop receives
  // the original turn, even when no browser or previous task is visible.
  const useAgent=!!desktopAgent&&canUseMac&&engine.provider==='codex'&&!computer&&!pane&&source==='auto'&&mode==='chat'
  const gesture=!useAgent&&desktopEligible?desktopGesture(text,desktopShown,feedHere,desktopView??'',desktopContext):undefined
  const choice=useBrowseChoice(gesture,scope,sessionRev,textOnly)
  // Persist only an explicit workspace grant, never an image or a one-off decision.
  const imageKey=canUseMac?desktopImageKey():undefined
  const [trustedKey,trustKey]=useState<string>()
  useLayoutEffect(()=>{
    const sync=()=>{
      try{trustKey(imageKey&&localStorage.getItem(imageKey)==='allowed'?imageKey:undefined)}
      catch{trustKey(undefined)}
    }
    sync()
    window.addEventListener('storage',sync)
    return ()=>window.removeEventListener('storage',sync)
  },[imageKey])
  const workspaceImages=!!imageKey&&trustedKey===imageKey
  const revokeImages=()=>{
    if(imageKey&&workspaceImages){
      try{localStorage.removeItem(imageKey)}
      catch{setNotice({message:'浏览器未能清除工作区授权，请检查网站存储设置。'});return}
      trustKey(undefined)
    }
    grantImages(undefined)
  }
  const imageScope=JSON.stringify([actor,sessionRev,view.id,engine.provider])
  const agentImage=(workspaceImages||imageGrant===imageScope)&&!view.expired
  const imageRequest=useRef<{id:string;scope:string}|undefined>(undefined)
  useLayoutEffect(()=>{
    grantImages(undefined)
    imageRequest.current=undefined
  },[imageScope,view.expired])
  const allowImages=useCallback((requestId:string,level:'conversation'|'workspace')=>{
    const pending=imageRequest.current
    if(pending?.id!==requestId||pending.scope!==imageScope||workspaceOwner()!==owner||view.expired)return
    if(level==='workspace'&&imageKey){
      try{
        localStorage.setItem(imageKey,'allowed')
        trustKey(imageKey)
        return
      }catch{setNotice({message:'浏览器无法保存授权，本次仅在当前对话内有效。'})}
    }
    grantImages(imageScope)
  },[imageScope,imageKey,owner,view.expired])
  useEffect(()=>{if(!text.trim())setTextOnly(false)},[text])
  const inspectDesktop=gesture?'browser':desktopEligible?(useAgent?desktopPanel:desktopIntent)(text,desktopOpen):undefined
  const action:HomeWork|undefined=progressQuery?{kind:'progress',goal:text.trim()}:inspectDesktop?{kind:'desktop',goal:text.trim()}:
    home&&!computer&&mode==='chat'&&source==='auto'&&!delegation&&!live?homeAction(text,useAgent):undefined
  const plan=!reminderAt&&!useAgent&&!action&&!delegation&&!meeting&&!hasMeetingAccess(text)&&!team&&engine.provider==='codex'&&mode==='chat'&&(computer||source==='auto')?
    webTask((live?.text??text).trim(),last):null
  // A bare follow-up like “总结一下” belongs to the preceding conversation.
  // It can select the desk only after a browser turn. The server separately
  // validates the exact conversation, workspace, page and result receipt.
  const readAgain=!!plan?.current&&!plan.summarize&&!plan.result&&!plan.scroll&&!plan.file&&last?.model==='本机浏览器'
  const stoppedSearch=['empty','login'].includes(last?.steps.at(-1)?.web?.state??'')
  const web=computer||plan?.intent||plan?.compare||last?.workspace&&(last.refs.length||readAgain||stoppedSearch)?plan:null
  const automatic=!useAgent&&!computer&&!web&&!team&&!view.expired&&mode==='chat'&&source==='auto'&&
    engine.provider==='codex'&&engine.state!=='missing'&&engine.state!=='error'&&!workspaceOffline&&
    (!mounted||workspace?.state==='idle'&&workspace.owner==='agent'&&!workspace.running&&!workspace.fileOnly)
  const offer=!reminderAt&&useAgent&&desktopEligible&&!action&&!briefPeriod&&!view.expired&&
    engine.state!=='missing'&&engine.state!=='error'?offerDesktop(text.trim(),desktopShown?desktopView??'':'',view.id,agentImage?true:'prompt'):undefined
  const selectionEpoch=useRef(0)
  useLayoutEffect(()=>{
    selectionEpoch.current++
    return ()=>{selectionEpoch.current++}
  },[scope,canUseMac,desktopShown,desktopView,pane,source,engine.provider,agentImage])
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
      // A late reconciliation can otherwise restore an old recovery action
      // even after the new view has hidden the unauthorized conversation.
      const req=active.current
      active.current=null
      req?.abort()
      setLive(undefined);setOperation(undefined)
      setNotice(undefined);setHeld(undefined);setText('');setMode('chat');setSource('auto');setMinutes(undefined)
      setEdits(new Map())
      setDesktopLines([]);setDesktop(undefined);setDesktopOpen(false);setFeedActive(false)
    }
    thread.current={id:view.id,expired:view.expired}
  },[view.id,view.expired])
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
  const current={text,minutes,source,mode,computer}
  const draft=useRef<ComposerDraft>(current)
  useLayoutEffect(()=>{draft.current={text,minutes,source,mode,computer}},[text,minutes,source,mode,computer])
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
  const recover=notice?.recover
  const recovered=recover&&sameDraft(recover,current)
  const other=notice?.undo??held
  const swapping=!notice?.undo&&!recovered&&!!text.trim()
  function restoreLabel(next:ComposerDraft,action:string){
    if(next.computer===computer)return action
    return (next.computer?'切回网页工作区':'切回对话')+(next===recover?'并恢复提问':'并恢复草稿')
  }
  function restore(target:'undo'|'held'|'recover'){
    const next=target==='held'?held:notice?.[target]
    if(!next||active.current||workspaceOwner()!==owner)return
    // A retry may be edited and sent repeatedly. Keep the displaced message
    // apart from both the send lifecycle and ordinary suggestion undo.
    const displaced=text.trim()&&!recovered?current:undefined
    if(target==='recover'&&held){
      setNotice(prev=>prev&&{...prev,undo:displaced})
    }else{
      if(target!=='undo')setHeld(displaced)
      clearUndo()
    }
    if(next.computer!==computer)toggleComputer(next.computer)
    setText(next.text);setMinutes(next.minutes)
    setSource(next.source);setMode(next.mode);focus()
  }
  const stop=async()=>{
    const request=active.current
    try{
      if(live?.computer&&desk.current&&workspace?.running)await desk.current.stop()
    }finally{
      if(active.current===request)request?.abort()
    }
  }
  function report(e:unknown,previous?:ComposerDraft){
    // A lost response is not proof that the server rolled the action back.
    // Offer a revision-checked read, never a blind replay.
    const expired=e instanceof ChatIssue&&e.expired
    const check=e instanceof ChatIssue?e.uncertain:disconnected(e)
    if(previous&&expired&&engine.provider==='codex'&&pairingPrompt(e.message)){
      // A direct 403 did not start this task. The credential has to be
      // renewed by the launcher. Never repeat the send on reconnection.
      setEngine(current=>({...current,state:'missing',detail:e.message}))
      setNotice(draft.current.text&&draft.current.text!==previous.text?
        {message:'本次请求未执行。',recover:previous}:undefined)
    }else setNotice({message:errMsg(e),check,recover:previous})
    if(expired)reload()
  }
  function dispatchDesktop(q:string,inspectDesktop:Exclude<DesktopIntent,'status'>,confirmed?:BrowserGesture,tool?:string){
    const id=crypto.randomUUID()
    if(confirmed?.op==='agent')imageRequest.current={id,scope:imageScope}
    const reply=confirmed?gestureProgress(confirmed):{
      open:'已展开我的云电脑。接下来要做什么，直接在这里告诉我。',
      hide:'已收起云电脑，正在运行的任务会继续。',
      terminal:'已打开终端。',files:'已打开工作文件夹。',browser:'已打开云电脑浏览器。',
      plan:'正在检查工作文件和可用操作。'
    }[inspectDesktop]
    setDesktopLines(lines=>[...lines.slice(-15),{id,anchor:last?.key,question:q,reply,tool}])
    // The user may already have typed the next draft while Codex selected a tool.
    if(!tool)setText('')
    setLanding(false);clearUndo()
    if(work?.kind==='desktop')setWork(undefined)
    if(confirmed&&'view' in confirmed&&!confirmed.view){focus();return}
    if(inspectDesktop==='hide')hideDesktop()
    else{
      openDesktop()
      setDesktop({id,action:inspectDesktop,goal:q,gesture:confirmed})
    }
  }
  async function send(q:string){
    if(!reminderAt&&(engine.state==='missing'||blocked))return
    setLanding(false)
    const useComputer=computer||!!web
    // React applies the mode switch after this event. Send the correct
    // request now instead of resubmitting from an effect after mounting.
    if(web)revealWorkspace()
    const target={client,id:workspace?.id||undefined}
    let browsing=!!web
    const req=new AbortController()
    active.current=req
    setOperation('send');setNotice(undefined);setText('');setFind(false)
    const selection=offer&&q===offer.goal?offer:undefined
    const epoch=selectionEpoch.current
    const steps=selection?[{title:'正在理解你的请求',detail:'根据当前对话判断需要哪些资料和工具'}]:[]
    const request:ComposerDraft={text:q,mode:'chat',source,computer:computer||!!web&&!desktopOpen}
    setLive({text:q,steps,refs:[],output:'',title:'',kind:'answer',computer:useComputer,stamp})
    try{
      if(reminderAt&&q===text.trim()){
        const r=await call('remind',sessionRev,req.signal,{id:view.id,rev:view.rev,text:q,due:reminderAt})
        const updated=readChat(await r.json())
        if(updated.id!==view.id||updated.rev<=view.rev||!updated.turns.at(-1)?.reminder)throw Error('请在管家收件箱核对提醒。')
        if(!req.signal.aborted&&workspaceOwner()===owner){
          setOverride(updated)
          window.dispatchEvent(new Event('companion:changed'))
        }
        return
      }
      if(selection){
        const picked=await selectDesktopTool(sessionRev,selection,req.signal)
        // Only a browser proposal may depend on the frame visible when
        // the request started. Background chat and jobs have no such target.
        const stale=picked?.op==='agent'&&(epoch!==selectionEpoch.current||picked.view&&document.hidden)
        if(active.current!==req||workspaceOwner()!==owner||!onChatPage()||stale)
          throw Error('对话或云电脑画面已变化，未执行。请核对后重新发送。')
        if(picked){
          if(picked.op==='agent'){
            const {view,proposal}=picked
            dispatchDesktop(q,'browser',{op:'agent',proposal,...(view?{view}:{})},'云电脑')
          }else if(picked.op==='watch'||picked.op==='studio'){
            const issue=draftIssue(picked.op,q)
            if(issue)throw Error(issue)
            changeWork({kind:picked.op,goal:q,prompt:q,key:crypto.randomUUID(),anchor:last?.key,
              ...(picked.op==='watch'&&epoch===selectionEpoch.current?{suggestedUrl:picked.suggestedUrl}:{})})
          }else if(picked.op==='ask'){
            const line={id:crypto.randomUUID(),anchor:last?.key,question:q,reply:picked.reply}
            setDesktopLines(lines=>[...lines.slice(-15),line])
          }else dispatchDesktop(q,picked.op,undefined,picked.op==='files'?'工作文件':'生成方案')
          return
        }
      }
      // An unsaved edit belongs to its document, never to the tool chooser,
      // computer, or an unrelated message. Keep the local copy for later.
      const modified=!useComputer&&doc&&!doc.saved&&(source==='auto'||source===doc.desk)&&draftContext(q)?
        edits.get(doc.key)?.trim():undefined
      const edited=doc&&modified&&modified!==doc.output?{key:doc.key,content:modified}:undefined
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
      },edited,useComputer?target:undefined,automatic&&!edited&&!selection?target:undefined)
      if(!req.signal.aborted){
        setOverride(complete);setEngine(complete.engine)
        if(complete.memoryIssue)setNotice({inbox:true,message:complete.memoryIssue==='full'?
          '管家收件箱已满，本条未收录。腾出空间后可点「整理近期记录」。':
          '对话已保存，暂时无法确认本条是否已收录。稍后可在收件箱整理近期记录。'})
        // Keep restrictions on a draft typed while the previous answer streamed.
        if(!draft.current.text.trim())setSource('auto')
      }
    }catch(e){
      if(active.current===req){
        if(browsing&&!wide())setPane(false)
        setText(t=>t||q)
        if(req.signal.aborted)setNotice({
          message:reminderAt?'已停止等待，请到管家收件箱核对是否已安排。':useComputer||browsing?browserOnly?'已停止电脑任务。已完成的操作会保留。':'已停止电脑任务。已完成的操作和文件会保留。':
            engine.provider==='codex'?'已停止生成。已发给 Codex 的内容无法撤回，重发前请先核对记录。':'已停止生成。已启动的后台核查仍可能完成，未保存私稿。',
          recover:request,check:true,
        })
        else report(e,request)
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
  function openDesktopDraft(line:DesktopLine){
    if(!line.draft||active.current||!canUseMac||view.expired||workspaceOwner()!==owner)return
    const issue=draftIssue(line.draft,line.question)
    if(issue){setNotice({message:issue,recover:{text:line.question,source:'auto',mode:'chat',computer:false}});return}
    // Keep the original question. Only a checked page URL from this receipt
    // may accompany it, without clearing the draft of the next message.
    changeWork({kind:line.draft,goal:line.question,key:crypto.randomUUID(),anchor:line.anchor,afterDesktop:line.id,suggestedUrl:line.suggestedUrl})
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
    editingWork.current=!!(next.prompt||next.afterDesktop)&&(next.kind==='watch'||next.kind==='studio')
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
  function submit(next:ChatMode,value:string,previewed?:BrowseChoice['mode']){
    const q=value.trim()
    if(!q||draftIssue(next,q)||active.current)return
    if(next==='chat'&&reminderAt&&q===text.trim())return void send(q)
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
      const confirmed=gesture?.op==='browse'?confirmBrowse(gesture,choice,previewed):gesture
      if(gesture&&!confirmed)return
      if(inspectDesktop==='status'||inspectDesktop==='files'&&!desktopOpen){
        openWork(action,true)
        return
      }
      dispatchDesktop(q,inspectDesktop,confirmed)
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
          const match=notice?.recover&&changed.rev>view.rev&&notice.recover.text===changed.turns.at(-1)?.text
          const message=changed.expired?'资料或授权已更新，旧对话已隐藏。':
            match?'最新记录有相同提问，请先核对回复，避免重复提交。':
            changed.rev>view.rev?'已读取最新记录，请核对结果。':'暂时没有更新，请核对进度后再操作。'
          setNotice(!changed.expired&&changed.id===view.id?{message,recover:notice?.recover,undo:notice?.undo}:{message})
        }
        if(type==='reset'){setWork(undefined);replaceWork(undefined);setLanding(home);setHeld(undefined);setText('');setSource('auto');setMode('chat');setMinutes(undefined);setFind(false)}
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
  const task=work&&{key:work.key,anchor:work.anchor,afterDesktop:work.afterDesktop,content:<HomeActivity key={work.key} item={work} actor={actor}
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
        {view.turns.length>0&&!empty&&<button type="button" className="nx-find-button" ref={findButton} aria-label="查找当前对话" aria-pressed={find}
          title="查找当前对话" onClick={()=>setFind(!find)}><TextSearch size={17}/></button>}
        {canUseMac&&<button type="button" className="ld-entry" disabled={disabled} aria-label="云电脑" aria-pressed={desktopShown} title={desktopShown?'收起云电脑':'打开管家的云电脑'}
          onClick={desktopShown?hideDesktop:openDesktop}><MonitorCog size={16}/><span>云电脑</span></button>}
        {(!canUseMac||computer||pane)&&<button type="button" className="nx-computer-toggle" disabled={!computer&&!pane&&disabled}
          aria-label={pane?'收起电脑':computer?'查看电脑':canUseMac?'网页工作区':'使用电脑'}
          title={pane?'收起面板，保留工作区和当前控制权':computer?'查看工作区':'在独立工作区里访问公开网页'}
          onClick={()=>pane||computer?setPane(!pane):toggleComputer(true)}>
          {pane?<PanelRightClose size={15}/>:<Monitor size={16}/>}
          <span>{pane?'收起电脑':computer?'查看电脑':canUseMac?'网页工作区':'使用电脑'}</span>
        </button>}
        {(view.turns.length>0||desktopLines.length>0)&&!empty&&<button onClick={()=>setReset(true)} disabled={disabled} className="nx-reset" aria-label="新对话" title="新对话"><SquarePen size={15}/><span>新对话</span></button>}
      </div>
    </div>
    {!empty&&<ChatHistory openDesktop={canUseMac?openDesktop:undefined} work={task} desktopLines={desktopLines} desktopShown={desktopShown} livePage={desktopShown&&!!desktopView} feedHere={feedHere} turns={view.turns} pending={pending} edits={edits} edit={edit} save={save}
      watch={canWatch?setComparison:undefined} openDesktopDraft={canUseMac&&!view.expired?openDesktopDraft:undefined}
      find={find} closeFind={()=>{setFind(false);findButton.current?.focus()}}
      webState={workspaceOffline?null:workspace} webReady={!team&&!workspace?.fileOnly&&engine.provider==='codex'&&engine.state!=='missing'&&mode==='chat'&&(computer||source==='auto')}
      computer={computer} browserOnly={browserOnly} chatting={mode==='chat'}
      fill={fill} useComputer={()=>toggleComputer(true)} disabled={disabled}/>}
    <div className={empty?'nx-welcome':'nx-dock'}><div className="nx-center">
      {empty&&home&&!computer?<HomeIntro open={openWork} attention={overview.attention}
        resume={view.turns.length?()=>setLanding(false):undefined}/>:empty&&<div className="nx-hello">{mark(39)}<h1>{computer?'想让我用电脑做什么？':headings[mode]}</h1></div>}
      {view.expired&&empty&&<p className="nx-expired">引用的资料或授权已更新，旧对话已隐藏。可以按最新资料重新提问。</p>}
      {!live&&!work&&!computer&&!desktopShown&&!disabled&&notices.message}
      {(notice||held&&!disabled)&&<div className="nx-alert nx-draft-alert" role={!notice||notice.undo||notice.inbox?'status':'alert'}>
        <span>{notice?.message??(held&&draftNotes[held.mode])}</span>
        {notice?.inbox&&<a className="nx-saved" href="#/companion">管理收件箱</a>}
        {notice?.check&&<button type="button" disabled={disabled} onClick={()=>void change('check')}><RefreshCw size={14}/>{operation==='check'?'正在核对':'核对记录'}</button>}
        {recover&&!recovered&&<button type="button" onClick={()=>restore('recover')} disabled={disabled}>
          <ArrowDownToLine size={14}/>{restoreLabel(recover,'恢复上条提问')}</button>}
        {other&&<button type="button" disabled={disabled} onClick={()=>restore(notice?.undo?'undo':'held')}>
          {swapping?<ArrowLeftRight size={14}/>:<Undo2 size={14}/>}
          {restoreLabel(other,notice?.undo||recovered?'撤销替换':swapping?'交换草稿':'继续编辑草稿')}</button>}
        {notice?<button type="button" disabled={disabled} aria-label="关闭提示" onClick={()=>setNotice(undefined)}><X size={15}/></button>:
          <button type="button" className="nx-drop-draft" aria-label="放弃保留的草稿" onClick={()=>setHeld(undefined)}>放弃草稿</button>}
      </div>}
      {blocked&&!meeting&&!inspectDesktop&&<div className="nx-alert" role="status"><span>{blocked}</span>
        {!pane&&<button type="button" onClick={()=>revealWorkspace()}>查看工作区</button>}
      </div>}
      {receipt?.scope===scope&&<div className="nx-alert nx-peer-receipt" role="status">
        <span>{receipt.kind==='task'?'委托':'问题'}已送达中继，收件管家为 {receipt.to}。</span>
        {home?<button onClick={()=>openWork({kind:'peers',goal:''})}>查看小组回执</button>:<a href="#/handoff?peers=1">查看小组回执</a>}
        <button type="button" aria-label={receipt.kind==='task'?'关闭委托回执':'关闭提问回执'} onClick={()=>setReceipt(undefined)}><X size={14}/></button>
      </div>}
      <ChatComposer reminder={!!reminderAt} conversation={imageScope} webWorkspace={canUseMac&&!pane}
        agency={!disabled&&!unsaved&&!computer&&!pane&&!delegation&&!meeting&&!web&&!action&&!briefPeriod&&!view.expired&&mode==='chat'&&
          <AgencyChoose text={text} revision={sessionRev}/>}
        home={home} progressQuery={progressQuery} desktopShown={desktopShown} desktopAction={inspectDesktop} browserPreview={gesture&&gesturePreview(gesture,choice)} action={action} openWork={openWork} delegation={delegation?.kind} period={briefPeriod} text={text} source={source} mode={mode} minutes={minutes} team={team} empty={empty} computer={computer} web={web}
        browse={choice} toggleVision={()=>{setTextOnly(value=>!value);focus()}}
        browserOnly={browserOnly} fileOnly={workspace?.fileOnly} disabled={disabled} sending={!!live} engine={engine} last={last} blocked={blocked} input={input}
        update={next=>{setText(next);if(!next.trim())setMinutes(undefined);if(notice?.undo)clearUndo()}} setSource={setSource}
        setMode={next=>{setMode(next);focus()}} setMinutes={setMinutes} toggleComputer={toggleComputer}
        retrying={retrying} retry={()=>{setRetrying(true);setRetry(n=>n+1)}} stop={()=>void stop()} submit={submit} fill={fill}
        reviewAddress={blocked?undefined:reviewAddress} reviewWeb={()=>leaveWithDraft({mode:'review',goal:text,stamp})}/>
      {home&&empty&&!computer&&<HomeStart overview={overview} open={openWork} fill={s=>{setMode('chat');fill(s)}}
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
      sent={(to,kind)=>{window.dispatchEvent(new Event('nexus-peers-changed'));showPeer(false);setText('');setReceipt({to,scope,kind});setNotice(undefined);focus()}}/>}
    {reminderAt?<p className="nx-foot"><ShieldCheck size={14}/><span id="nx-codex-scope">发送后直接在本机安排提醒，可随时改期或取消。不会调用模型。</span></p>:
    inspectDesktop?<p className="nx-foot"><ShieldCheck size={14}/><span id="nx-codex-scope">{gesture&&'view' in gesture&&!gesture.view?
      '当前没有实时画面。不会读取其他网页或把消息交给模型。':gesture?.op==='browse'?
      (choice?.mode==='local'?'截图仅在本机处理。登录和验证由你完成。':
        '仅在本站浏览，按步骤使用 Codex 额度。请避开敏感内容，登录和验证由你完成。'):gesture?.op==='assist'?
      '发送后将问题和已过滤的当前网页信息交给 Codex，使用账户额度。请勿提交敏感信息。':gesture?.op==='observe'?
      (gesture.target?'只在当前页查找匹配链接。打开后网站会收到访问请求。':'只读取当前页的文字和链接，不会发送给模型。'):gesture?
      '使用管家的专属浏览器，网站可能使用已有登录状态。不会发送聊天内容。':inspectDesktop==='plan'?
      '将任务描述交给 Codex，文件查询和只读计算自动完成，普通脚本需先确认。':'只查看当前管家的云电脑，不运行命令，不发送给模型。'}</span></p>:
    progressQuery?<p className="nx-foot"><ShieldCheck size={14}/><span id="nx-codex-scope">{progressQuery==='recall'?'只查看本地保存的记忆，不发送给模型。':progressQuery==='cooperation'?'只查看协作状态，不发送消息或调用模型。':'只查看当前身份的任务进度，不发送给模型。'}</span></p>:
    action?<p className="nx-foot"><ShieldCheck size={14}/><span id="nx-codex-scope">本次在对话内办理。确认前不会启动任务或发送资料。</span></p>:
    delegation?<p className="nx-foot"><ShieldCheck size={14}/><span id="nx-codex-scope">先在本机核对收件人和正文，确认后才发给小组。</span></p>:
      briefPeriod?<p className="nx-foot"><ShieldCheck size={14}/><span id="nx-codex-scope">只读本岗跟进记录。不发送给模型，不保存为对话。</span></p>:
      meeting||hasMeetingAccess(text)?<p className="nx-foot"><ShieldCheck size={14}/><span id="nx-codex-scope">本次在会议管家处理，不会传给聊天模型或搜索引擎。</span></p>:
      reviewAddress&&!blocked?<p className="nx-foot nx-cloud-foot"><ShieldCheck size={14}/><span id="nx-codex-scope">仅带入网址。点「开始核阅」后，目标网站才会收到访问请求。</span></p>:
      browserNeeded&&blocked&&!live?<p className="nx-foot nx-cloud-foot"><ShieldCheck size={14}/><span id="nx-codex-scope">恢复工作区后请自行确认，管家不会自动重试。</span></p>:
      web&&engine.state==='missing'&&!live?<p className="nx-foot nx-cloud-foot"><ShieldCheck size={14}/><span id="nx-codex-scope">检查连接不会发送消息或访问网站。</span></p>:
      engine.provider==='codex'?<CodexScope computer={computer} mode={mode} source={source} workspace={workspaceLabel} web={web} automatic={automatic}
        desktop={useAgent&&!view.expired} imageGranted={agentImage} workspaceImages={workspaceImages} revokeImage={revokeImages}
        localReceipt={!live&&!pending&&!text.trim()&&mode==='chat'&&(computer||source==='auto')&&!!last?.workspace&&last.model==='本机浏览器'&&last.steps.some(s=>!!s.web)}/>:<p className="nx-foot"><ShieldCheck size={14}/>{computer?
      <span>{workspaceLabel} · 只读访问公网。外部网站会收到访问的网址或搜索词。{persistent?'文件仅在当前身份的工作区保留。':browserOnly?'请勿输入敏感信息。':'收起保留现场，销毁会清除文件。'}</span>:
      team?<span>本机对话 · 仅使用本岗位输入和获准的个人记忆</span>:<span>本机合成资料{actor==='director'?' · 跟进可推进演示时钟':''} · 确认才存私稿，不外发</span>}</p>}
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
    shown={desktopShown} close={hideDesktop} report={updateDesktopReply} onAllowImages={allowImages} onFeed={setFeedActive} onView={trackView} compose={value=>{setMode('chat');fill(value)}}/>}
  {mounted&&<Workspace ref={desk} openLocal={canUseMac?openDesktop:undefined} sessionRev={sessionRev} client={client} onChange={setWorkspace} onOffline={setWorkspaceOffline} onUnavailable={()=>setWorkspace(null)}
    onClose={()=>setPane(false)} onStop={()=>{if(live?.computer)active.current?.abort()}}/>}
  </div>
}
