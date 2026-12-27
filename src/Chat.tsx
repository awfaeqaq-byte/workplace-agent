import {useCallback,useEffect,useLayoutEffect,useRef,useState} from 'react'
import {
  ArrowDownToLine,Cloud,Monitor,PanelRightClose,RefreshCw,TextSearch,ShieldCheck,SquarePen,Undo2,X,
} from 'lucide-react'
import type {Actor} from '../shared/flows.ts'
import type {ChatView,Engine,Source,Turn} from '../shared/chat.ts'
import type {ComputerState} from '../shared/computer.ts'
import {webTask,type WebTask} from '../shared/web-intent.ts'
import {Overlay,Confirm} from './ui.tsx'
import {mark,type Live} from './ChatTurn.tsx'
import {peerIntent} from './peer-intent.ts'
import {PeerChat} from './PeerChat.tsx'
import {ChatHistory} from './ChatHistory.tsx'
import {WebComparisonWatch} from './WebComparisonWatch.tsx'
import {sameComparison} from './WebComparisonSources.ts'
import {ChatComposer,pairingPrompt} from './ChatComposer.tsx'
import {call,ChatIssue,converse,isEngine,readChat} from './chat-client.ts'
import {draftIssue,keepDraft,readDraft,watchInput,type ChatMode} from './chat-draft.ts'
import {workspaceOwner} from './workspace-intent.ts'
import {chatEntry,reviewEntry,simpleReviewAddress} from './workbench-intent.ts'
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

const computerLink=()=>new URLSearchParams(location.hash.split('?')[1]).get('computer')==='1'
const onChatPage=()=>/^#\/?assistant(?:\?|$)/.test(location.hash)
const wide=()=>matchMedia('(min-width: 1021px)').matches
const disconnected=(e:unknown)=>e instanceof TypeError||e instanceof SyntaxError||e instanceof DOMException&&e.name==='TimeoutError'
const errMsg=(e:unknown)=>disconnected(e)?'工作台连接中断，请先核对结果。':e instanceof Error?e.message:'请稍后再试。'
type Props={team?:boolean;data:ChatView;sessionRev:number;actor:Actor;reload:()=>void}
type Review={turn:Turn;content:string;rev:number;id:string}
type Transfer={mode:Exclude<ChatMode,'chat'>|'review'|'meeting';goal:string;minutes?:number;stamp:string}
type Operation='save'|'reset'|'send'|'check'
type Notice={message:string;recover?:string;check?:boolean;undo?:{text:string;minutes?:number}}
const headings={
  chat:'今天想先办哪件事？',
  watch:'有什么需要我持续关注？',
  studio:'想把哪件事交给我做？',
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

export function Chat({team,data,sessionRev,actor,reload}:Props){
  const [override,setOverride]=useState<ChatView>()
  // A source permission can expire without advancing the thread's revision.
  const view=override&&(override.rev>data.rev||override.rev===data.rev&&override.expired&&!data.expired)?override:data
  const stamp=view.id+'/'+view.rev+'/'+!!view.expired
  const [owner]=useState(workspaceOwner)
  const thread=useRef({id:view.id,expired:view.expired})
  const [computer,setComputer]=useState(computerLink)
  const scope=[actor,sessionRev,stamp,computer].join('/')
  const restored=readDraft(owner,scope)
  const entry=useOpeningDraft(chatEntry)
  const [engine,setEngine]=useState<Engine>(data.engine)
  useLayoutEffect(()=>{setEngine(data.engine)},[data.engine])
  const [retry,setRetry]=useState(0)
  const [retrying,setRetrying]=useState(false)
  const [text,setText]=useState(entry?.text||restored?.text||restored?.interrupted||'')
  const [source,setSource]=useState<Source>(entry?'auto':restored?.source??'auto')
  const [mode,setMode]=useState<ChatMode>(entry?'chat':restored?.mode??'chat')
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
  const empty=!view.turns.length&&!pending
  const last=view.turns.at(-1)
  const doc=view.turns.findLast(t=>t.kind!=='answer'&&(engine.provider!=='codex'||t.model===engine.model))
  const disabled=!!operation
  const canWatch=!team&&!view.expired&&!!view.id
  const candidate=canWatch&&comparison&&view.turns.find(t=>sameComparison(t,comparison))
  const unsaved=view.turns.some(t=>!t.saved&&edits.has(t.key)&&edits.get(t.key)!==t.output)
  // Explicit navigation keeps its local preview. Optional browsing does not
  // create a workspace until the server confirms the model selected it.
  const delegation=!team&&!view.expired&&!live&&!computer&&mode==='chat'&&source==='auto'&&
    engine.provider==='codex'&&!pairingPrompt(engine.detail)&&(actor==='director'||actor==='lin')?
      peerIntent(text):undefined
  const briefPeriod=mode==='chat'&&!live&&!computer&&source==='auto'&&!delegation?briefIntent(text):undefined
  const meeting=mode==='chat'&&!live&&!delegation?chatMeeting(text.trim(),source,computer):null
  const plan=!delegation&&!meeting&&!hasMeetingAccess(text)&&!team&&engine.provider==='codex'&&mode==='chat'&&(computer||source==='auto')?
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
  const reviewAddress=!disabled&&!delegation&&mode==='chat'&&!meeting&&(computer||source==='auto')&&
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
    requestAnimationFrame(()=>{if(!document.activeElement?.closest('.ws,dialog,[role=dialog]'))input.current?.focus({preventScroll:true})})
  },[])
  function toggleComputer(next:boolean,replace=true){
    if(next)setMounted(true)
    setComputer(next)
    setPane(next&&wide())
    setMode('chat')
    setFind(false)
    if(replace)history.replaceState(history.state,'',next?'#/assistant?computer=1':'#/assistant')
  }
  function revealWorkspace(showWeb=browserNeeded){
    if(!computer)toggleComputer(true)
    if(showWeb)desk.current?.showWeb()
    setPane(true)
  }
  useEffect(()=>{
    const route=()=>{if(onChatPage())toggleComputer(computerLink(),false)}
    const screen=matchMedia('(min-width: 1021px)')
    const resize=()=>{if(computer)setPane(screen.matches);else if(!screen.matches)setPane(false)}
    window.addEventListener('hashchange',route)
    screen.addEventListener('change',resize)
    return ()=>{window.removeEventListener('hashchange',route);screen.removeEventListener('change',resize)}
  },[computer])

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
  const draft=useRef({text,minutes})
  useLayoutEffect(()=>{draft.current={text,minutes}},[text,minutes])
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
    setText(notice.undo.text);setMinutes(notice.undo.minutes);clearUndo();focus()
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
    setLive({text:q,steps:[],refs:[],output:'',title:'',kind:'answer',computer:useComputer,stamp,id:view.id})
    try{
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
      },edited,useComputer?target:undefined,automatic&&!edited?target:undefined)
      if(!req.signal.aborted){setOverride(complete);setEngine(complete.engine)}
    }catch(e){
      if(active.current===req){
        if(browsing&&!wide())setPane(false)
        setText(t=>t||q)
        if(req.signal.aborted)setNotice({
          message:useComputer||browsing?browserOnly?'已停止电脑任务。已完成的操作会保留。':'已停止电脑任务。已完成的操作和文件会保留。':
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
  function submit(next:ChatMode,value:string){
    const q=value.trim()
    if(!q||draftIssue(next,q)||active.current)return
    if(next==='chat'&&delegation){
      if(q===text.trim()&&owner===workspaceOwner())showPeer(true)
      return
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
        if(type==='reset'){setText('');setSource('auto');setMode('chat');setMinutes(undefined);setFind(false)}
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
  const workspaceLabel=persistent?'本机独立工作区 · 持久文件':browserOnly?'本机临时浏览器':'临时 Linux 工作区'
  return <div className={'nx-split'+(computer?' nx-computer':'')+(pane?' nx-dual':'')}>
  <section className={'nx-chat'+(empty?' nx-empty':'')} aria-label="Nexus 对话">
    <div className="nx-toolbar">
      <EngineStatus engine={engine} sending={!!live&&!web} browsing={!!live&&!!web&&!web.summarize}/>
      <div className="nx-actions">
        {view.turns.length>0&&<button type="button" className="nx-find-button" ref={findButton} aria-label="查找当前对话" aria-pressed={find}
          title="查找当前对话" onClick={()=>setFind(!find)}><TextSearch size={17}/></button>}
        <button type="button" className="nx-computer-toggle" disabled={!computer&&!pane&&disabled}
          aria-label={pane?'收起电脑':computer?'查看电脑':'使用电脑'}
          title={pane?'收起面板，保留工作区和当前控制权':computer?'查看工作区':'在独立工作区里访问公开网页'}
          onClick={()=>pane||computer?setPane(!pane):toggleComputer(true)}>
          {pane?<PanelRightClose size={15}/>:<Monitor size={16}/>}
          <span>{pane?'收起电脑':computer?'查看电脑':'使用电脑'}</span>
        </button>
        {view.turns.length>0&&<button onClick={()=>setReset(true)} disabled={disabled} className="nx-reset" aria-label="新对话" title="新对话"><SquarePen size={15}/><span>新对话</span></button>}
      </div>
    </div>
    {!empty&&<ChatHistory turns={view.turns} pending={pending} edits={edits} edit={edit} save={save}
      watch={canWatch?setComparison:undefined}
      find={find} closeFind={()=>{setFind(false);findButton.current?.focus()}}
      webState={workspaceOffline?null:workspace} webReady={!team&&!workspace?.fileOnly&&engine.provider==='codex'&&engine.state!=='missing'&&mode==='chat'&&(computer||source==='auto')}
      computer={computer} browserOnly={browserOnly} chatting={mode==='chat'}
      fill={fill} useComputer={()=>toggleComputer(true)} disabled={disabled}/>}
    <div className={empty?'nx-welcome':'nx-dock'}><div className="nx-center">
      {empty&&<div className="nx-hello">{mark(39)}<h1>{computer?'想让我用电脑做什么？':headings[mode]}</h1></div>}
      {view.expired&&empty&&<p className="nx-expired">引用的资料或授权已更新，旧对话已隐藏。可以按最新资料重新提问。</p>}
      {notice&&<div className="nx-alert" role={notice.undo?'status':'alert'}>
        <span>{notice.message}</span>
        {notice.undo&&<button type="button" onClick={restore}><Undo2 size={14}/>撤销替换</button>}
        {notice.recover&&notice.recover!==text&&<button type="button" onClick={()=>fill(notice.recover!)} disabled={disabled}><ArrowDownToLine size={14}/>恢复上条提问</button>}
        {notice.check&&<button type="button" disabled={disabled} onClick={()=>void change('check')}><RefreshCw size={14}/>{operation==='check'?'正在核对':'核对记录'}</button>}
        <button type="button" aria-label="关闭提示" onClick={()=>setNotice(undefined)}><X size={15}/></button>
      </div>}
      {blocked&&!meeting&&<div className="nx-alert" role="status"><span>{blocked}</span>
        {!pane&&<button type="button" onClick={()=>revealWorkspace()}>查看工作区</button>}
        {!computer&&web&&!disabled&&<button type="button" onClick={()=>setSource('general')}>仅对话</button>}
      </div>}
      {receipt?.scope===scope&&<div className="nx-alert nx-peer-receipt" role="status">
        <span>委托已送达中继，收件管家为 {receipt.to}。</span>
        <a href="#/handoff?peers=1">查看小组回执</a>
        <button type="button" aria-label="关闭委托回执" onClick={()=>setReceipt(undefined)}><X size={14}/></button>
      </div>}
      <ChatComposer delegation={!!delegation} period={briefPeriod} text={text} source={source} mode={mode} minutes={minutes} team={team} empty={empty} computer={computer} web={web}
        browserOnly={browserOnly} fileOnly={workspace?.fileOnly} disabled={disabled} sending={!!live} engine={engine} last={last} blocked={blocked} input={input}
        update={next=>{setText(next);if(!next.trim())setMinutes(undefined);if(notice?.undo)clearUndo()}} setSource={setSource}
        setMode={next=>{setMode(next);focus()}} setMinutes={setMinutes} toggleComputer={toggleComputer}
        retrying={retrying} retry={()=>{setRetrying(true);setRetry(n=>n+1)}} stop={()=>void stop()} submit={submit} fill={fill}
        reviewAddress={blocked?undefined:reviewAddress} reviewWeb={()=>leaveWithDraft({mode:'review',goal:text,stamp})}/>
    </div></div>
    {briefing&&<BriefingDialog initial={briefing} actor={actor} revision={sessionRev} close={()=>showBriefing(undefined)}/>}
    {delegation&&<PeerChat key={JSON.stringify([scope,text])} open={previewPeer} intent={delegation} owner={owner}
      sessionRev={sessionRev} close={()=>showPeer(false)}
      normal={()=>{showPeer(false);setSource('general');focus()}}
      sent={to=>{showPeer(false);setText('');setReceipt({to,scope});setNotice(undefined);focus()}}/>}
    {delegation?<p className="nx-foot"><ShieldCheck size={14}/><span id="nx-codex-scope">先在本机核对收件人和正文，确认后才发给小组。</span></p>:
      briefPeriod?<p className="nx-foot"><ShieldCheck size={14}/><span id="nx-codex-scope">只读本岗跟进记录。不发送给模型，不保存为对话。</span></p>:
      meeting||hasMeetingAccess(text)?<p className="nx-foot"><ShieldCheck size={14}/><span id="nx-codex-scope">本次在会议管家处理，不会传给聊天模型或搜索引擎。</span></p>:
      reviewAddress&&!blocked?<p className="nx-foot nx-cloud-foot"><ShieldCheck size={14}/><span id="nx-codex-scope">仅带入网址。点「开始核阅」后，目标网站才会收到访问请求。</span></p>:
      browserNeeded&&blocked&&!live?<p className="nx-foot nx-cloud-foot"><ShieldCheck size={14}/><span id="nx-codex-scope">恢复工作区后请自行确认，管家不会自动重试。</span></p>:
      web&&engine.state==='missing'&&!live?<p className="nx-foot nx-cloud-foot"><ShieldCheck size={14}/><span id="nx-codex-scope">检查连接不会发送消息或访问网站。</span></p>:
      engine.provider==='codex'?<CodexScope computer={computer} mode={mode} source={source} workspace={workspaceLabel} web={web} automatic={automatic}
        localReceipt={!live&&!pending&&!text.trim()&&mode==='chat'&&(computer||source==='auto')&&!!last?.workspace&&last.model==='本机浏览器'&&last.steps.some(s=>!!s.web)}/>:<p className="nx-foot"><ShieldCheck size={14}/>{computer?
      <span>{workspaceLabel} · 只读访问公网。外部网站会收到访问的网址或搜索词。{persistent?'文件仅在当前身份的工作区保留。':browserOnly?'请勿输入敏感信息。':'收起保留现场，销毁会清除文件。'}</span>:
      team?<span>本机对话 · 仅使用本岗位输入和获准的个人记忆</span>:<span>本机合成资料{actor==='director'?' · 跟进可推进演示时钟':''} · 确认才存私稿，不外发</span>}</p>}
    {reset&&<Confirm title="开始新对话？" copy="将清空当前身份的对话记录和本页未提交的内容。已保存的客户私稿和各工作台进度会保留。" ok="清空并开始" onConfirm={()=>void change('reset')} close={()=>setReset(false)}/>}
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
  {mounted&&<Workspace ref={desk} sessionRev={sessionRev} client={client} onChange={setWorkspace} onOffline={setWorkspaceOffline} onUnavailable={()=>setWorkspace(null)}
    onClose={()=>setPane(false)} onStop={()=>{if(live?.computer)active.current?.abort()}}/>}
  </div>
}
