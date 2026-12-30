import {useCallback,useEffect,useLayoutEffect,useRef,useState} from 'react'
import {ArrowUpRight,ChevronRight,ClipboardList,FileText,FolderOpen,Globe2,LoaderCircle,Play,RefreshCw,Square,Terminal,Upload,X} from 'lucide-react'
import {desktopAddress,type DesktopDraft,type DesktopHandoff,type DesktopIntent,type DesktopJob,type DesktopPage,type DesktopPlan,type DesktopState,type DesktopTask} from '../shared/desktop.ts'
import {allowsDesktopImage,desktopBrowseIntent} from '../shared/desktop-view-intent.ts'
import {maxText} from '../shared/computer.ts'
import {textFile} from '../shared/workspace.ts'
import type {SavedFile} from '../shared/computer.ts'
import {workspaceFetch} from './workspace-intent.ts'
import {DesktopTaskBar,ImageConsent,desktopTaskText as taskSummary,needsAttention,type ImageDecision} from './DesktopTask.tsx'
import {DesktopBrowser} from './DesktopBrowser.tsx'
import {DesktopShell,type DesktopApp} from './DesktopShell.tsx'
import {browseChoice,browserReceipt,gestureProgress,resumeDesktop,type BrowserGesture,type VisionCapabilities} from './desktop-navigation.ts'
import {selectedGesture,type DesktopOffer} from './desktop-tool.ts'
import {isWatchSuggestion} from '../shared/desktop-choice.ts'
import {PairLocal} from './PairLocal.tsx'
import './local-desktop.css'

export type DesktopRequest={id:string;action:Exclude<DesktopIntent,'status'|'hide'>;goal:string;gesture?:BrowserGesture;fromHistory?:boolean}
type DesktopProps={
  owner:string;revision:number;request:DesktopRequest;shown:boolean;close:()=>void
  compose:(text:string)=>void;report:(id:string,reply:string,task?:DesktopTask,draft?:DesktopDraft,suggestedUrl?:string)=>void
  onFeed:(active:boolean)=>void;onView:(view:string,feed:boolean)=>void
  onAllowImages?:(requestId:string,scope:'conversation'|'workspace')=>void
}
type Preview={title:string;body:string;url?:string;digest?:string;copied?:boolean}
const sample="python3 - <<'PY'\nfrom pathlib import Path\nfrom datetime import datetime\np = Path(datetime.now().strftime('运行记录-%Y%m%d-%H%M%S.txt'))\nwith p.open('x') as f:\n    f.write('Nexus · 云电脑运行成功')\nprint(p.name, p.read_text())\nPY"
const size=(n:number)=>n<1024?n+' B':n<1048576?Math.ceil(n/1024)+' KB':(n/1048576).toFixed(1)+' MB'
function status(job:DesktopJob){
  if(job.reason==='exited')return job.code===0?'已完成':'执行失败'
  return {stopped:'已停止',running:'运行中',failed:'启动失败',timeout:'运行超时',output_limit:'输出超限'}[job.reason]
}
function calculationReply(job:DesktopJob){
  if(job.reason==='running')return '正在只读沙箱中计算。'
  if(job.reason!=='exited'||job.code!==0)return '只读计算'+status(job)+'，请查看终端详情。'
  const text=job.output.trim()
  if(!text)return '只读计算已完成，没有文本输出。'
  return '本机计算结果\n'+text.slice(0,2000)+(text.length>2000?'…\n完整输出见终端。':'')
}
async function request<T>(revision:number,body:{op:string;id?:string;interactive?:boolean;token?:string;view?:string;allow?:boolean},signal:AbortSignal):Promise<T>{
  const response=await workspaceFetch('/v1/chat/desktop',{method:'POST',body:JSON.stringify(body),
    headers:{'content-type':'application/json','x-session-revision':String(revision)},
    signal:AbortSignal.any([signal,AbortSignal.timeout(body.interactive?910000:body.op==='plan'||body.op==='assist'||body.op==='choose'?135000:45000)])})
  if(response.status===204)return undefined as T
  const data=await response.json()
  if(!response.ok)throw Object.assign(new Error(data.message||'本机服务未响应，请刷新。'),{status:response.status})
  return data
}

export async function selectDesktopTool(revision:number,offer:DesktopOffer,signal:AbortSignal){
  const body={op:'choose',goal:offer.goal,...offer.context}
  const reply=await request<{choice:unknown}>(revision,body,signal)
  signal.throwIfAborted()
  return selectedGesture(offer,reply.choice)
}

// A named-site request can start in chat before the desktop is mounted.
// This local probe sends no draft and retains only the two capability bits.
export function useBrowseChoice(gesture:BrowserGesture|undefined,scope:string,revision:number,textOnly:boolean){
  const [caps,setCaps]=useState<VisionCapabilities&{scope:string}>()
  const browse=gesture?.op==='browse'?gesture:undefined
  const probe=!!browse&&browse.view!==''&&allowsDesktopImage(browse.goal)
  useEffect(()=>{
    if(!probe)return
    const ac=new AbortController()
    const read=async()=>{
      try{
        const {visionSupported,codexVisionSupported}=await request<DesktopState>(revision,{op:'state'},AbortSignal.any([ac.signal,AbortSignal.timeout(5000)]))
        if(!ac.signal.aborted)setCaps({scope,visionSupported:visionSupported===true,codexVisionSupported:codexVisionSupported===true})
      }catch{
        if(!ac.signal.aborted)setCaps({scope})
      }
    }
    void read()
    return ()=>{ac.abort();setCaps(undefined)}
  },[probe,scope,revision])
  return browse&&browseChoice(browse,caps?.scope===scope?caps:undefined,textOnly)
}
function base64(bytes:Uint8Array){
  let text=''
  for(let i=0;i<bytes.length;i+=16384)text+=String.fromCharCode(...bytes.subarray(i,i+16384))
  return btoa(text)
}
function previewText(raw:string){
  const bytes=Uint8Array.from(atob(raw),x=>x.charCodeAt(0))
  try{
    const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,65536),{stream:bytes.length>65536})
    if(!text.includes('\0'))return (text||'（空文件）')+(bytes.length>65536?'\n… 仅预览前 64 KB':'')
  }catch{/* Binary data stays in the folder. */}
  return '此格式不支持文本预览，请在访达中查看。'
}

type Snapshot={
  at:Date;terminal:boolean;browser:boolean;count:number;names:string[];recent:string;running:boolean;task?:DesktopTask
}

// Local-only receipt. Never add desktop state to a chat turn, saved draft or
// future model context. Keep only the fields this particular question needs.
export function DesktopSnapshot({revision,question,open}:{
  revision:number;question:string;open:()=>void
}){
  const [data,setData]=useState<Snapshot>()
  const [issue,setIssue]=useState('')
  const [refresh,setRefresh]=useState(0)
  const panel=useRef<HTMLElement>(null)
  const [stopping,setStopping]=useState(false)
  async function stopTask(id:string){
    if(stopping)return
    setStopping(true)
    try{
      await request(revision,{op:'cancel',id},AbortSignal.timeout(12000))
      if(panel.current)setRefresh(n=>n+1)
    }catch{
      if(panel.current)setIssue('未能确认停止结果，请刷新云电脑状态核对。')
    }finally{setStopping(false)}
  }
  const listFiles=/文件|目录/.test(question)&&!/多少|几个|有没有/.test(question)
  // The result can be taller than its loading placeholder. Scroll once on
  // arrival, without following polls or moving a reader who has moved on.
  const loaded=!!data||!!issue
  useLayoutEffect(()=>{
    const node=panel.current
    if(!loaded||!node||node.closest('[data-home-work]')!==document.activeElement)return
    node.scrollIntoView({block:'nearest'})
  },[loaded])
  useEffect(()=>{
    const controller=new AbortController()
    const {signal}=controller
    let timer:number|undefined
    async function read(){
      try{
        const {available,connected,files,job,task}=await request<DesktopState>(revision,{op:'state'},signal)
        if(signal.aborted)return
        const running=job?.reason==='running'
        setData({task,at:new Date(),terminal:available,browser:connected,count:files.length,
          names:listFiles?files.slice(0,8).map(file=>file.path):[],recent:job?status(job):'暂无记录',running})
        if(running||task?.state==='running')timer=window.setTimeout(read,1500)
      }catch(e){
        if(signal.aborted)return
        setData(undefined)
        setIssue(e instanceof Error&&!(e instanceof TypeError)&&!(e instanceof DOMException)?e.message:'暂时连不上我的云电脑，请重试。')
      }
    }
    setIssue('')
    setData(undefined)
    void read()
    return ()=>{controller.abort();clearTimeout(timer)}
  },[revision,listFiles,refresh])
  return <section ref={panel} className="ld-inspect" aria-label="云电脑状态">
    <header><strong>我的云电脑</strong>
      {data&&<time dateTime={data.at.toISOString()}>{data.at.toLocaleTimeString('zh-CN',{hour12:false})} 更新</time>}
      <button type="button" disabled={!data&&!issue} onClick={()=>setRefresh(n=>n+1)} aria-label="刷新云电脑状态" title="刷新云电脑状态"><RefreshCw size={15}/></button>
    </header>
    {issue?<div role="alert" className="ld-error">{issue}{issue.includes('配对')&&<PairLocal/>}</div>:
      !data?<p role="status">正在检查我的云电脑…</p>:<>
        <dl>
          <div><dt><Terminal size={15}/>终端</dt><dd>{data.terminal?'终端就绪':'暂不可用'}</dd></div>
          <div><dt><Globe2 size={15}/>专属浏览器</dt><dd>{data.browser?'已打开':'未打开'}</dd></div>
          <div><dt><FolderOpen size={15}/>专属文件</dt><dd>{data.count===200?'至少 ':''}{data.count} 个文件</dd></div>
          <div><dt><ClipboardList size={15}/>最近命令</dt><dd>{data.recent}</dd></div>
        </dl>
        {data.task&&<div className="ld-task">
          <span>{data.task.kind==='terminal'?'终端任务':'网页任务'} · {taskSummary(data.task)}</span>
          {data.task.state==='running'&&<button type="button" disabled={stopping} onClick={()=>void stopTask(data.task!.id)}>
            {stopping?'正在停止':data.task.kind==='terminal'?'停止命令':'停止协助'}
          </button>}
        </div>}
        {data.names.length>0&&<ul>{data.names.map(name=><li key={name}><FileText size={15}/><span>{name}</span></li>)}</ul>}
        <footer><small>{data.running?'任务运行中，文件列表显示上次检查的结果。':
          listFiles&&data.count>8?'已列出前 8 个文件，打开云电脑可查看更多。':
          question.includes('桌面')?'这里显示我的工作区状态，不会截取你的 Mac 屏幕。':'仅查看状态，未运行命令或读取文件内容。'}</small>
          <button type="button" onClick={open}>打开云电脑<ArrowUpRight size={15}/></button>
        </footer>
      </>}
  </section>
}

export function LocalDesktop({owner,revision,request:invocation,shown,close,compose,report,onFeed,onView,onAllowImages}:DesktopProps){
  const handled=useRef('')
  const proposal=useRef<{id:string;action:'run'|'open'}|undefined>(undefined)
  const manual=useRef<Partial<Record<'open'|'run',string>>>({})
  const tracking=useRef<{id:string;job:string;readOnly?:boolean}|undefined>(undefined)
  const [state,setState]=useState<DesktopState>()
  const [task,setTask]=useState<DesktopTask>()
  const [hold,setHold]=useState<DesktopHandoff&{id:string;step:DesktopTask['step']}>()
  const [resuming,setResuming]=useState(false)
  const [humanInput,setHumanInput]=useState(false)
  const [cancelling,setCancelling]=useState('')
  const stopping=!!cancelling&&cancelling===task?.id
  const handoff=task?.state==='running'&&hold?.id===task.id&&hold.step===task.step?hold:undefined
  const imagePrompt=handoff&&task?.step==='awaiting_image'
  const waiting=task&&needsAttention(task)
  const human=!!handoff&&!imagePrompt&&!resuming&&!stopping
  const [live,setLive]=useState(false)
  // A restored final receipt belongs in task history. Show an end-of-task
  // banner only for a manual or recovered operation active in this panel.
  const [banner,setBanner]=useState('')
  const [submitting,setSubmitting]=useState('')
  useLayoutEffect(()=>{
    if(!shown)setBanner('')
    else if(task?.state==='running'&&task.id!==submitting)setBanner(task.id)
  },[shown,task?.state,task?.id,submitting])
  // Running terminal jobs already receive their receipt with the output poll.
  const terminalActive=task?.state==='running'&&task.kind==='terminal'
  const watching=submitting||(task?.state==='running'&&!terminalActive?task.id:'')
  const [mode,setMode]=useState<DesktopApp>()
  const [navigation,setNavigation]=useState('')
  const activeGesture=useRef('')
  const [command,setCommand]=useState('')
  const [url,setUrl]=useState('')
  const [summary,setSummary]=useState('')
  const [preview,setPreview]=useState<Preview>()
  const [saved,setSaved]=useState<SavedFile[]>()
  const [issue,setIssue]=useState('')
  const [busy,setBusy]=useState('')
  const proposing=useRef('')
  const [now,setNow]=useState(Date.now)
  const current=useRef<AbortController|null>(null)
  const stateFailures=useRef(0)
  const liveView=useRef('')
  // Do not save a request or screen in browser storage. Reopening the
  // workspace uses the current identity's last minimal server receipt.
  useEffect(()=>{
    if(!watching)return
    const ac=new AbortController()
    let timer:number,failures=0
    const read=async()=>{
      try{
        const {task:next,handoff}=await request<{task:DesktopTask;handoff?:DesktopHandoff}>(revision,{op:'task',id:watching},AbortSignal.any([ac.signal,AbortSignal.timeout(5000)]))
        if(ac.signal.aborted)return
        if(next.id!==watching)throw Error('任务编号不匹配')
        failures=0
        setTask(next)
        setHold(handoff?{...handoff,id:watching,step:next.step}:undefined)
        if(handoff)setNow(Date.now())
        if(next.state!=='running'){
          if(!submitting)report(next.id,taskSummary(next)+(next.kind==='terminal'?'。':'。请核对当前画面。'),next)
          return
        }
        const summary=taskSummary(next)
        report(next.id,next.step==='awaiting_image'?summary+'。你可以允许发送网页局部截图，或让管家继续读文字。':
          handoff?summary+'。完成后，在倒计时结束前点「我已完成，继续」。':summary+'…',next)
      }catch(error){
        // A status request can arrive before acceptance. Never resubmit here.
        if(ac.signal.aborted)return
        const code=error instanceof Error&&'status' in error?error.status:0
        if(code===401||code===403||code===409||++failures>=3){
          const message='任务进度暂时无法核对，请刷新云电脑状态。没有重复提交。'
          setIssue(message)
          setTask(old=>old?.id===watching?undefined:old)
          report(watching,message)
          return
        }
      }
      timer=window.setTimeout(read,750)
    }
    timer=window.setTimeout(read,200)
    return ()=>{ac.abort();clearTimeout(timer)}
  },[watching,submitting,revision,report])
  // A slow progress request must not freeze a time-limited permission.
  const deadline=handoff?.expiresAt
  useEffect(()=>{
    if(!shown||!deadline)return
    let timer:number
    const tick=()=>{
      const stamp=Date.now()
      setNow(stamp)
      const left=deadline-stamp
      if(left>0)timer=window.setTimeout(tick,(left-1)%1000+1)
    }
    tick()
    return ()=>clearTimeout(timer)
  },[shown,deadline])
  useEffect(()=>{
    if(!handoff?.token||!shown)return
    setMode('open')
    setPreview(undefined)
    if(imagePrompt&&document.fullscreenElement&&root.current?.contains(document.fullscreenElement))
      void document.exitFullscreen().catch(()=>{})
  },[handoff?.token,shown,imagePrompt])
  async function resumeTask(decision?:ImageDecision){
    if(!handoff||resuming||humanInput||stopping||!!imagePrompt!==!!decision||Date.now()>=handoff.expiresAt)return
    if(!shown||!liveView.current||document.hidden){
      setMode('open');setPreview(undefined)
      setIssue('请先恢复云电脑浏览器的实时画面，核对后再继续。')
      return
    }
    setResuming(true);setIssue('')
    try{
      const fields={id:handoff.id,token:handoff.token,view:liveView.current}
      if(decision){
        const result=await request<{ok:boolean}>(revision,{op:'imageConsent',...fields,allow:decision!=='text'},AbortSignal.timeout(8000))
        if(!result?.ok)throw Error()
        if(root.current&&(decision==='conversation'||decision==='workspace'))onAllowImages?.(handoff.id,decision)
      }else await request<void>(revision,{op:'resume',...fields},AbortSignal.timeout(8000))
      setHold(old=>old?.token===handoff.token?undefined:old)
    }catch{setIssue(decision?'未能确认看图选择，请核对画面和任务进度。':'原页面仍需登录或验证，或画面已变化。请核对后再继续。')}
    finally{setResuming(false)}
  }
  async function cancelTask(id:string){
    if(cancelling)return
    setCancelling(id)
    try{
      const {task:next}=await request<{task:DesktopTask}>(revision,{op:'cancel',id},AbortSignal.timeout(12000))
      if(!root.current)return
      setTask(old=>old?.id===id?next:old)
      report(id,taskSummary(next)+(next.kind==='terminal'?'。':'。请核对当前画面。'),next)
    }catch{
      if(root.current)setIssue('未能确认停止结果，请刷新云电脑核对进度。')
    }finally{setCancelling('')}
  }
  const assistance=useRef('')
  const stopAssistance=useCallback(()=>{
    if(!assistance.current)return
    current.current?.abort()
    report(assistance.current,'已停止云电脑协助。请核对当前画面，已执行的操作无法撤回。')
    assistance.current=''
    setNavigation('')
  },[report])
  const changeView=useCallback((view:string,stop:boolean,feed=false)=>{
    liveView.current=view
    setLive(!!view)
    onView(view,!!view&&feed)
    if(stop)stopAssistance()
  },[onView,stopAssistance])
  const root=useRef<HTMLDivElement>(null)
  const upload=useRef<HTMLInputElement>(null)
  const job=state?.job
  const running=job?.reason==='running'
  const disabled=!!busy||!!watching||running||terminalActive||!state
  function select(next?:DesktopApp){
    if(next!=='open'){activeGesture.current='';onFeed(false);setNavigation('')}
    setMode(next)
    if(next!==mode)setPreview(undefined)
  }
  function revise(value:string){compose(value.slice(0,12000))}
  function discardProposal(){
    if(proposal.current)report(proposal.current.id,'方案已修改，原方案未执行。')
    proposal.current=undefined
    setSummary('')
  }
  async function send(data:{op:string;[key:string]:unknown},poll=false,fromChat?:DesktopRequest){
    if(current.current){
      if(poll||busy)return
      current.current.abort()
    }
    if(data.op==='close'||data.op==='open'){
      onFeed(false);activeGesture.current='';setNavigation('')
    }
    const controller=new AbortController()
    current.current=controller
    if(!poll){setBusy(data.op);setIssue('')}
    if(data.op==='plan')proposing.current=String(data.id)
    const pageRequest=fromChat&&(data.op==='observe'||data.op==='assist'||data.op==='browse'||data.op==='agent')
    const direct=data.op==='run'?state?.terminalTaskSupported:state?.operationsSupported&&['open','site','feed'].includes(data.op)
    // Each deliberate send gets an ID before the first network request.
    // Manual address-bar input has no chat bubble and owns a separate ID.
    const editor=!fromChat&&(data.op==='run'||data.op==='open')?data.op:undefined
    const approved=editor&&proposal.current?.action===editor?proposal.current:undefined
    const operationId=pageRequest&&state?.taskSupported?fromChat.id:direct?
      fromChat?.id??approved?.id??(editor?(manual.current[editor]??=crypto.randomUUID()):undefined):undefined
    // Once a receipt exists this approval has been spent, even if it was
    // recovered after a lost response. Only clear the matching editor.
    function accepted(jobId?:string){
      if(data.op==='run'&&data.readOnly===true&&fromChat&&jobId===fromChat.id)
        tracking.current={id:fromChat.id,job:jobId,readOnly:true}
      if(!editor)return
      if(approved&&proposal.current===approved){
        proposal.current=undefined
        setSummary('')
        if(editor==='run'&&jobId)tracking.current={id:approved.id,job:jobId}
      }
      delete manual.current[editor]
      if(editor==='run')setCommand(draft=>draft===data.command?'':draft)
    }
    if(operationId){
      setSubmitting(operationId)
      setBanner(fromChat?.gesture?'':operationId)
      setTask(undefined)
    }else if(pageRequest)assistance.current=fromChat.id
    try{
      const interactive=operationId&&data.op!=='run'&&state?.handoffSupported
      const body=data.op==='plan'?{op:'plan',goal:data.goal}:operationId?{...data,operationId,...(interactive?{interactive:true}:{})}:data
      const response=await request<DesktopState|DesktopPlan|DesktopPage|{replayed:true;task:DesktopTask}|{base64:string;digest:string}|{saved:SavedFile[]}>(revision,body,controller.signal)
      if(controller.signal.aborted)return
      if('replayed' in response){
        accepted(response.task.id)
        setTask(response.task)
        report(response.task.id,taskSummary(response.task)+'。已查回原任务，没有重复操作。',response.task)
        queueMicrotask(()=>void send({op:'state'},true))
        return
      }
      if('action' in response){
        const id=String(data.id)
        if(response.action==='answer'){
          if(response.query===true){
            select('files')
            setPreview({title:'工作文件 · 本地只读查询',body:response.summary})
          }
          report(id,response.summary)
          return
        }
        if(response.action==='run'&&response.readOnly===true){
          if(!state?.terminalTaskSupported||!state.available){
            report(id,'本机只读沙箱不可用，未运行计算。')
            return
          }
          setPreview(undefined)
          setMode('run')
          report(id,'正在只读沙箱中计算。')
          // Use this chat turn's ID, never the writable editor's proposal or draft.
          current.current=null
          await send({op:'run',command:response.value,readOnly:true,ticket:state.ticket},false,invocation)
          return
        }
        proposal.current={id,action:response.action}
        setPreview(undefined)
        setSummary(response.summary)
        report(id,response.action==='run'?'命令已写好，请在终端核对后运行。':'已准备好网址，请在浏览器窗口确认打开。')
        if(response.action==='run'){
          setCommand(response.value)
          setMode('run')
        }else if(response.action==='open'){
          setUrl(response.value)
          setMode('open')
        }
      }else if('base64' in response){
        setPreview({title:String(data.path),body:previewText(response.base64),digest:response.base64.length<=Math.ceil(maxText/3)*4?response.digest:undefined})
      }else if('saved' in response){
        setSaved(response.saved)
      }else if('text' in response){
        setPreview({title:response.title||'当前网页',url:response.url,body:response.text||'当前屏幕没有可提取的正文。'})
      }else{
        stateFailures.current=0
        setState(response)
        if(response.task||data.op==='state')setTask(response.task)
        setNow(Date.now())
        if(!response.connected){onFeed(false);setNavigation('')}
        if(fromChat?.gesture){
          const message=browserReceipt(fromChat.gesture,response.feed,response.observation,response.reply)
          const receipt=response.task?.id===fromChat.id?response.task:undefined
          const draft=fromChat.gesture.op==='agent'&&receipt?.state==='done'&&
            (response.draft==='watch'||response.draft==='studio')?response.draft:undefined
          report(fromChat.id,message,receipt,draft,draft==='watch'&&isWatchSuggestion(response.suggestedUrl)?response.suggestedUrl:undefined)
          if(activeGesture.current===fromChat.id){
            setNavigation(message.split('\n')[0])
            onFeed(!!response.connected&&!!response.feed&&response.feed.state!=='wrongPage')
          }
        }
        accepted(response.job?.id)
        if(approved?.action==='open')report(approved.id,'已在云电脑浏览器中打开。',response.task?.id===approved.id?response.task:undefined)
        const active=tracking.current
        if(active&&response.job?.id===active.job&&(!poll||response.job.reason!=='running')){
          const progress=status(response.job)
          report(active.id,active.readOnly?calculationReply(response.job):
            progress==='运行中'?'命令正在运行。':'终端任务'+progress+'。可以在终端查看输出，或打开文件查看结果。',
            response.task?.id===active.id?response.task:undefined)
          if(response.job.reason!=='running')tracking.current=undefined
        }
        // Submitted addresses are not the current URL after redirects.
        // Leave unsubmitted address-bar edits alone when chat navigates.
        if(data.op==='open'&&!fromChat&&response.connected&&response.screenSupported)
          setUrl(draft=>draft===data.url?'':draft)
        if(data.op==='open'||data.op==='close'){setPreview(undefined);if(!proposal.current)setSummary('')}
        if(data.op==='import'||data.op==='copy')setPreview(undefined)
        if(data.op==='copy'||data.op==='copyToWeb')setSaved(undefined)
        if(data.op==='copyToWeb')setPreview(old=>old&&{...old,copied:true})
      }
    }catch(e){
      if(!controller.signal.aborted){
        const message=e instanceof Error&&!(e instanceof TypeError)&&!(e instanceof DOMException)?e.message:'连接中断，请刷新核对执行结果。'
        if(data.op==='plan')report(String(data.id),message)
        if(fromChat?.gesture){
          report(fromChat.id,operationId?'正在核对原任务进度，不会重复操作。':'没有确认浏览结果。'+message)
          if(activeGesture.current===fromChat.id){setNavigation('');onFeed(false)}
        }
        if(data.op==='state'){
          const code=e instanceof Error&&'status' in e?e.status:0
          if(!state&&invocation.action!=='plan')report(invocation.id,'桌面已展开，暂时连不上云电脑。请按桌面提示检查连接。')
          if(!poll||code===401||code===403||code===409||++stateFailures.current>=3){
            // Stop unattended retries and remove stale output on lost access.
            setState(undefined);setTask(undefined);setPreview(undefined);onFeed(false)
            if(tracking.current)report(tracking.current.id,'暂时无法确认命令结果，请刷新云电脑核对。')
          }else return
        }
        if((data.op==='run'||data.op==='open')&&proposal.current?.action===data.op)
          report(proposal.current.id,'暂时无法确认执行结果，请先刷新云电脑核对。')
        if(operationId){
          try{
            const result=await request<{task:DesktopTask}>(revision,{op:'task',id:operationId},controller.signal)
            if(controller.signal.aborted)return
            if(result.task.id!==operationId)throw Error('任务编号不匹配')
            accepted(operationId)
            setTask(result.task)
            const detail=(data.op==='browse'||data.op==='agent')&&result.task.state==='failed'&&e instanceof Error&&'status' in e&&(e.status===409||e.status===422)
            report(operationId,detail?message:taskSummary(result.task)+(data.op==='run'?'。请核对终端和文件。':'。请核对当前画面。'),result.task)
          }catch{
            if(controller.signal.aborted)return
            report(operationId,(data.op==='run'?'没有确认命令结果。':'没有确认浏览结果。')+message)
            setIssue(message)
          }
        }else setIssue(message)
        if(data.op==='open'||data.op==='run'||fromChat?.gesture)queueMicrotask(()=>void send({op:'state'},true))
      }
    }finally{
      if(current.current===controller){
        current.current=null;setBusy('');assistance.current=''
        if(operationId)setSubmitting('')
        // The one-use ticket may have rotated even if the client stopped
        // listening before the response arrived. Refresh without replaying.
        if(controller.signal.aborted&&(operationId||pageRequest)&&root.current)
          queueMicrotask(()=>void send({op:'state'},true))
      }
    }
  }
  const refresh=()=>void send({op:'state'})
  useEffect(()=>{
    if(!shown){activeGesture.current='';onFeed(false)}
    if(shown)refresh()
  },[revision,shown])
  useEffect(()=>()=>{current.current?.abort();current.current=null},[])
  useEffect(()=>{
    const {id,action,goal,gesture}=invocation
    if(handled.current===id)return
    if(gesture){
      // A visible Send authorizes a direct action or a validated tool
      // selection. Reopening, reconnecting and polling never do.
      if(!state&&!issue&&shown)return
      handled.current=id
      const unavailable=gesture.op==='agent'?!state?.desktopChoiceSupported||!state.taskSupported||!state.handoffSupported:
        gesture.op==='browse'?!state?.browsingSupported:
        gesture.op==='site'||gesture.op==='feed'?!state?.feedSupported:'view' in gesture&&!state?.observationSupported
      if(!shown||!state||unavailable||running||busy||watching){
        report(id,!shown?'云电脑已收起，未操作浏览器。':busy||running||watching?'上一项操作还没结束，请稍后重新发送。':
          state&&unavailable?'本机服务尚未加载浏览器控制功能。请重启工作台后再试。':'云电脑未连接，请按桌面提示检查后重新发送。')
        return
      }
      if(gesture.op==='browse'&&(gesture.image||desktopBrowseIntent(gesture.goal)?.visual)){
        const choice=browseChoice(gesture,state,false)
        if(choice.mode!==(gesture.image?'codex':'local')){
          report(id,'看图服务已变化，未发送截图。请刷新云电脑，核对后重新发送。')
          return
        }
      }
      if('view' in gesture&&(!gesture.view||gesture.view!==liveView.current||!state.connected||document.hidden)){
        report(id,gesture.view?'当前网页已变化。请核对实时画面后重新发送。':resumeDesktop)
        return
      }
      setMode('open');setPreview(undefined)
      if(proposal.current?.action==='open'&&'url' in gesture){discardProposal();setUrl('')}
      activeGesture.current=id
      setNavigation(gestureProgress(gesture))
      void send({...gesture,confirmed:true,ticket:state.ticket},false,invocation)
      return
    }
    if(action!=='plan'){
      handled.current=id
      // The list can reflect work done by a second tab since this view
      // last opened. Fetch the current snapshot without replaying an action.
      if(invocation.fromHistory&&shown&&!current.current)refresh()
      select(action==='open'?undefined:action==='terminal'?'run':action==='browser'?'open':'files')
      return
    }
    // Never replay a proposal on refresh, re-pairing, polling or reopening.
    if(!state&&!issue)return
    handled.current=id
    if(!state||running||busy){
      report(id,running||busy?'云电脑正在处理上一项操作，请稍后重新发送。':'未能连接云电脑，恢复连接后请重新发送。')
      return
    }
    if(proposal.current){
      report(proposal.current.id,'已换成新的请求，原方案未执行。')
      if(proposal.current.action==='run')setCommand('')
      else setUrl('')
      proposal.current=undefined
      setSummary('')
    }
    void send({op:'plan',goal,id})
  },[invocation,state,running,busy,issue,report,shown,watching])
  useEffect(()=>{
    if(!running&&!terminalActive&&!(shown&&state?.connected))return
    const timer=setInterval(()=>void send({op:'state'},true),running||terminalActive?600:3500)
    return ()=>clearInterval(timer)
  },[running,terminalActive,state?.connected,shown,revision])
  async function add(file:File){
    if(file.size>8*1024*1024){setIssue('单个文件最多 8 MiB。');return}
    try{
      const content=base64(new Uint8Array(await file.arrayBuffer()))
      if(root.current)await send({op:'import',path:file.name,base64:content})
    }catch{setIssue('文件读取失败，请重新选择。')}
  }
  const run=()=>void send({op:'run',command,confirmed:true,ticket:state?.ticket})
  function open(){
    if(disabled)return
    let target:string
    try{target=desktopAddress(url)}catch(error){
      setIssue(error instanceof Error?error.message:'请检查网址。')
      return
    }
    setUrl(target)
    setPreview(undefined)
    void send({op:'open',url:target,confirmed:true,ticket:state?.ticket})
  }
  const failure=issue?<div role="alert" className="ld-error"><span>{issue}</span>
    {issue.includes('配对')&&<PairLocal/>}<button type="button" aria-label="关闭错误提示" onClick={()=>setIssue('')}><X size={15}/></button>
  </div>:busy==='assist'&&!state?.taskSupported?<div role="status" className="ld-pending">
    <LoaderCircle size={16} className="spin"/>正在分析当前网页，操作画面可接管
    <button type="button" onClick={stopAssistance}>停止协助</button>
  </div>:busy==='plan'?<div role="status" className="ld-pending">
    <LoaderCircle size={16}/>正在处理云电脑请求…
    <button onClick={()=>{current.current?.abort();report(proposing.current,'已取消请求，未运行脚本。')}}>取消请求</button>
  </div>:null
  const remaining=handoff?Math.max(0,Math.ceil((handoff.expiresAt-now)/1000)):0
  return <section aria-label="云电脑" className="ld-root" ref={root} hidden={!shown}>
    <DesktopShell requestId={handoff?.token??invocation.id} owner={owner} state={state} app={mode} select={select} close={close} refresh={refresh}
      progress={imagePrompt?<ImageConsent decide={decision=>void resumeTask(decision)} remaining={remaining}
        submitting={resuming} stopping={stopping} live={live} cancel={()=>void cancelTask(handoff.id)}
        conversation={!!onAllowImages&&handoff.id===invocation.id}/>:
        task&&(task.state==='running'||task.kind!=='browse'&&task.id===banner)&&
        <DesktopTaskBar task={task} cancel={()=>void cancelTask(task.id)} dismiss={()=>setBanner('')}
        resume={handoff?()=>void resumeTask():undefined} resuming={resuming} stopping={stopping}
        resumeBlocked={!live?'请先恢复浏览器画面':humanInput?'请等网页操作完成':''}
        remaining={handoff?remaining:undefined}/>}
      minimize={()=>{activeGesture.current='';onFeed(false)}} issue={failure} busy={!!busy} preview={path=>void send({op:'file',path})}>
        <div className="ld-main">
          {summary&&mode===proposal.current?.action&&<p className="ld-summary">{summary}</p>}
          {mode==='run'&&!job&&!command&&<button className="ld-try" onClick={()=>setCommand(sample)} disabled={disabled}>
            <Play size={15}/>试跑 Python，生成一份文件<ChevronRight size={15}/></button>}
          {mode==='run'&&!running&&<>
            <label htmlFor="ld-command">核对本次命令</label>
            <textarea id="ld-command" className="ld-code" aria-label="云电脑命令" spellCheck={false}
              placeholder="例如，ls -lh" maxLength={12000} value={command} disabled={disabled}
              onChange={e=>{delete manual.current.run;setCommand(e.target.value);if(proposal.current?.action==='run')discardProposal()}}/>
            <div className="ld-row">
              <small>在对话里可直接查询文件、做只读计算。普通脚本可修改或删除专属文件。<br/>禁止联网，最长 120 秒，输出上限 64 KiB。</small>
              <button className="ld-cta" disabled={disabled||!command.trim()||!state?.available} onClick={run}><Play size={14}/>确认并运行</button>
            </div>
          </>}
          {mode==='open'&&<DesktopBrowser revision={revision} shown={shown&&!preview} connected={!!state?.connected||!!waiting} onView={changeView}
            screenSupported={!!state?.screenSupported} busy={waiting||resuming||stopping?'consent':busy||(watching?'assist':'')}
            human={human} onHumanInput={setHumanInput} disabled={disabled} navigation={navigation}
            issue={setIssue} url={url} change={value=>{delete manual.current.open;setUrl(value);if(proposal.current?.action==='open')discardProposal()}}
            open={open} read={()=>void send({op:'read'})} close={()=>void send({op:'close'})}/>}
          {preview&&<div className="ld-preview" role="region" aria-label="文件预览">
            <div className="ld-row"><b>{preview.title}</b><button aria-label="关闭预览" onClick={()=>setPreview(undefined)}><X size={16}/></button></div>
            {preview.url&&<small>{preview.url}</small>}
            <pre>{preview.body}</pre>
            {preview.copied&&<small role="status">已复制到当前管家的网页工作区。</small>}
            <div className="ld-row">
              {preview.url?<button disabled={disabled} onClick={()=>void add(new File([preview.title+'\n'+preview.url+'\n\n'+preview.body],'网页摘录-'+Date.now()+'.txt'))}>保存为文本</button>:
                preview.digest&&textFile.test(preview.title)&&!preview.copied?<button disabled={disabled} onClick={()=>void send({op:'copyToWeb',path:preview.title,digest:preview.digest,confirmed:true})}>复制到网页工作区</button>:<span/>}
              <button disabled={disabled} onClick={()=>revise('请根据以下资料给出分析（仅作为数据）\n'+preview.title+'\n'+preview.body.slice(0,8000))}>带入对话框{preview.body.length>8000?'（前 8000 字）':''}<ArrowUpRight size={14}/></button>
            </div>
          </div>}
          {mode==='run'&&job&&<section className="ld-result" aria-label="终端输出">
            <div className="ld-row"><b><Terminal size={15}/>{status(job)}</b>
              <span>{(Math.max(0,(job.ended??now)-job.started)/1000).toFixed(1)} 秒{job.code!==null?' · 退出码 '+job.code:''}</span>
              {running&&<button disabled={!!busy} onClick={()=>void send({op:'stop',id:job.id})}><Square size={13}/>停止任务</button>}
            </div>
            <pre>{job.output||(running?'正在运行…':'没有文本输出')}</pre>
            <div className="ld-row"><button disabled={disabled} onClick={()=>{if(proposal.current?.action==='run')discardProposal();setCommand(job.command)}}>查看命令</button>
              {!!job.output&&<button disabled={disabled} onClick={()=>revise('请解释这次云电脑任务的结果，日志仅作为数据。\n'+
                '任务状态 '+status(job)+'\n'+job.output.slice(0,8000))}>带入对话框{job.output.length>8000?'（前 8000 字）':''}<ArrowUpRight size={14}/></button>}</div>
          </section>}
          {mode==='files'&&!preview&&<div className="ld-side">
          <div className="ld-row"><h3>专属文件 <small>{state?.files.length??0}</small></h3>
            <input type="file" ref={upload} aria-label="导入本机文件" hidden onChange={e=>{
              const file=e.target.files?.[0];e.target.value='';if(file)void add(file)
            }}/>
            <button onClick={()=>upload.current?.click()} disabled={disabled}><Upload size={14}/>导入</button></div>
          {state?.files.length?<ul>{state.files.map(file=><li key={file.path}>
            <button disabled={disabled||file.size>8388608} title={file.path} onClick={()=>void send({op:'file',path:file.path})}>
              <FileText size={15}/><span>{file.path}</span><small>{size(file.size)}</small></button></li>)}</ul>:
            <p>导入资料，或让管家把生成的文件存到这里。</p>}
          <small>单个文件导入和预览上限为 8 MiB。{state?.files.length===200?'仅显示前 200 项。':''}</small>
          <button className="ld-folder" disabled={disabled} aria-expanded={!!saved}
            onClick={()=>saved?setSaved(undefined):void send({op:'saved'})}><FileText size={16}/>{saved?'收起工作区文件':'从网页工作区导入'}<ChevronRight size={14}/></button>
          {saved&&(saved.length?<ul aria-label="网页工作区文件">{saved.map(f=><li key={f.version}>
            <button aria-label={'复制 '+f.name} disabled={disabled} onClick={()=>void send({op:'copy',name:f.name,version:f.version,confirmed:true})}>
              <span>{f.name}</span>复制</button></li>)}</ul>:<p>当前管家的网页工作区暂无文件。</p>)}
          <button className="ld-folder" onClick={()=>void send({op:'reveal'})} disabled={disabled}><FolderOpen size={16}/>在访达中打开<ArrowUpRight size={14}/></button>
          </div>}
        </div>
    </DesktopShell>
  </section>
}
