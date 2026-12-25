import {useEffect,useLayoutEffect,useRef,useState} from 'react'
import {ArrowUp,ArrowUpRight,ChevronDown,Database,FileCheck2,Globe2,Mail,MessagesSquare,Monitor,PanelRightClose,RefreshCw,Search,ShieldCheck,Square,SquarePen,Terminal,TrendingUp,X} from 'lucide-react'
import type {Actor} from '../shared/flows.ts'
import {sources,type ChatView,type Engine,type Source,type Turn} from '../shared/chat.ts'
import {Overlay,Confirm} from './ui.tsx'
import {ChatTurn,mark,type Live} from './ChatTurn.tsx'
import {call,converse} from './chat-client.ts'
import {Workspace,workspaceClient as client,type WorkspaceHandle} from './Workspace.tsx'
import type {WorkspaceState} from '../shared/workspace.ts'
import {sendToStudio} from './studio-client.ts'
import {offerWatch,watchDraft} from './watch-intent.ts'
import './chat.css'

const suggestions=[
  {icon:Mail,title:'跟进老客户',label:'核对历史询价，起草回访邮件',prompt:'查一下远川设备二号线的历史询价，帮我写一封简短的回访邮件。'},
  {icon:FileCheck2,title:'整理会议待办',label:'按负责人梳理任务和截止时间',prompt:'把交期评审整理成一份按人分工的待办清单，标出最后确认的时间。'},
  {icon:TrendingUp,title:'核对一笔毛利',label:'查运价和成本，解释计算过程',prompt:'乙线毛利为什么只有 800 元？帮我核对一下计算过程。'},
]
const tasks=[
  {icon:Globe2,title:'打开网页并保存',label:'把 example.com 的标题和正文存成文件',prompt:'打开 https://example.com，读取网页标题和正文，保存为 example.txt'},
  {icon:Search,title:'搜索公开资料',label:'搜索 Playwright 并概括结果',prompt:'搜索 Playwright，告诉我看到了什么'},
  {icon:Terminal,title:'运行终端命令',label:'查看当前目录，计算 125 × 8',prompt:'在终端执行 pwd，再运行 calc 125*8'},
]
const browserTasks=[
  {icon:Globe2,title:'核对网页内容',label:'读取 example.com 的标题和正文',prompt:'打开 https://example.com，读取网页标题和正文。'},
  tasks[1],
  {icon:FileCheck2,title:'查看版本信息',label:'核对 Python 官方下载页的版本信息',prompt:'打开 https://www.python.org/downloads/，核对页面列出的版本和发布日期。'},
]
const computerLink=()=>new URLSearchParams(location.hash.split('?')[1]).get('computer')==='1'
const wide=()=>matchMedia('(min-width: 1021px)').matches
const mayNeedComputer=(text:string)=>/打开(?:网址|浏览器|网页|\s*https?:\/\/)|使用电脑|用浏览器|浏览器搜索|(?:在|用)(?:工作区)?终端|搜索(?:网页|公开资料)/i.test(text)
  &&!/[?？「」“”"‘’]|不要|不用|不必|禁止|别|怎么|能否|可以吗|请问|如何|解释/.test(text)
function followUps(last?:Turn){
  if(!last)return []
  if(last.kind==='mail')return ['口语一点，缩成三句','改成一条微信，不用落款','有哪些依据？']
  if(last.kind==='document')return ['再短一点，保留关键信息','改成适合发在工作群里的一段话']
  if(last.desk==='sales')return ['查一下历史询价，帮我起草回访邮件','还缺哪些信息？']
  if(last.desk==='meeting')return ['按人整理待办清单','谁改过期限？']
  if(last.desk==='pricing')return ['整理成简短的内部说明','核对一下计算过程']
  return ['再具体一点','用一句话总结']
}
const errMsg=(e:unknown)=>e instanceof TypeError?'本机服务连接中断，请稍后重试。':e instanceof Error?e.message:'请稍后再试。'
type Props={team?:boolean;data:ChatView;sessionRev:number;actor:Actor;reload:()=>void}
type Review={turn:Turn;content:string;rev:number;id:string}
export function Chat({team,data,sessionRev,actor,reload}:Props){
  const [override,setOverride]=useState<ChatView>()
  const view=override&&override.rev>data.rev?override:data
  const [engine,setEngine]=useState<Engine>(data.engine)
  const [retry,setRetry]=useState(0)
  const [text,setText]=useState('')
  const [source,setSource]=useState<Source>('auto')
  const [live,setLive]=useState<Live>()
  const [operation,setOperation]=useState<'save'|'reset'|'send'>()
  const [sendRev,setSendRev]=useState<number>()
  const [review,setReview]=useState<Review>()
  const [reset,setReset]=useState(false)
  const [notice,setNotice]=useState('')
  const [computer,setComputer]=useState(computerLink)
  const [mounted,setMounted]=useState(computerLink)
  const [pane,setPane]=useState(()=>computerLink()&&wide())
  // No id is required on first use. Once an id expires we need an explicit restart.
  const [workspace,setWorkspace]=useState<WorkspaceState|null>()
  // Only offer file and shell operations after a capable environment is ready.
  const persistent=workspace?.isolation?.includes('持久文件')
  const browserOnly=!workspace?.isolation||workspace.isolation.startsWith('本机临时浏览器')
  const examples=computer?browserOnly?browserTasks:tasks:team?[
    {icon:FileCheck2,title:'整理我的记录',label:'从原文提取行动、时点与待核问题',prompt:'请从下面的记录中提取行动、时间和缺口。'},
    {icon:Mail,title:'准备内部回复',label:'把已有信息整理成一份草稿',prompt:'整理成简短的内部回复，不直接发送。'},
    {icon:Search,title:'核查依据',label:'列出已有依据和仍需补充的信息',prompt:'请逐条核查以下说法的依据。'},
  ]:suggestions
  const computerPrompts=browserOnly?['概括当前网页','向下滚动网页并读取正文']:['列出工作区里的文件','概括当前网页']
  const desk=useRef<WorkspaceHandle>(null)
  const active=useRef<AbortController|null>(null)
  const input=useRef<HTMLTextAreaElement>(null)
  const list=useRef<HTMLDivElement>(null)
  const pinned=useRef(true)
  const composing=useRef(false)
  const edits=useRef(new Map<string,string>())
  const empty=!view.turns.length&&!live
  const last=view.turns.at(-1)
  const watch=!computer?watchDraft(text||last?.text||''):undefined
  const latestMail=view.turns.findLast(t=>t.kind==='mail'&&t.desk==='sales')
  const pending=live&&sendRev===view.rev?live:undefined
  const doc=view.turns.findLast(t=>t.kind!=='answer')
  const disabled=!!operation
  const modelMissing=engine.state==='missing'
  const hasIssue=modelMissing||engine.state==='error'
  const warming=engine.state==='starting'||engine.state==='cold'
  const max=2000
  const blocked=computer&&(workspace===null?'工作区不可用，请先重新启动。':
    workspace?.state==='closed'?'工作区已销毁，请先重新启动。':
    workspace?.state==='error'?'工作区不可用，请查看工作区状态。':
    workspace?.owner==='human'?workspace.mine?'你已接管。交还管家后，可继续执行任务。':'其他窗口正在接管，交还管家后可继续。':
    workspace?.running&&!live?'当前任务仍在进行。':'')
  const focus=()=>{requestAnimationFrame(()=>{if(!document.activeElement?.closest('.ws'))input.current?.focus({preventScroll:true})})}
  function mode(next:boolean,replace=true){
    if(next)setMounted(true)
    setComputer(next)
    setPane(next&&wide())
    if(replace)history.replaceState(history.state,'',next?'#/assistant?computer=1':'#/assistant')
  }
  useEffect(()=>{
    const route=()=>{if(/^#\/?assistant(?:\?|$)/.test(location.hash))mode(computerLink(),false)}
    const screen=matchMedia('(min-width: 1021px)')
    const resize=()=>{if(computer)setPane(screen.matches)}
    window.addEventListener('hashchange',route)
    screen.addEventListener('change',resize)
    return ()=>{window.removeEventListener('hashchange',route);screen.removeEventListener('change',resize)}
  },[computer])

  useEffect(()=>{
    const startup=new AbortController()
    let poll:number
    async function status(begin=false){
      try{
        const result=await call(begin?'start':'status',sessionRev,startup.signal,begin?{}:undefined)
        const value:Engine=await result.json()
        if(startup.signal.aborted)return
        setEngine(value)
        poll=window.setTimeout(()=>void status(),['starting','generating'].includes(value.state)?1300:11000)
      }catch{
        if(!startup.signal.aborted)poll=window.setTimeout(()=>void status(),4500)
      }
    }
    void status(true)
    return ()=>{clearTimeout(poll);startup.abort()}
  },[sessionRev,retry])
  useEffect(()=>()=>{active.current?.abort();active.current=null},[])
  useEffect(()=>{if(data.rev>=view.rev)setOverride(undefined)},[data.rev])
  useEffect(()=>{
    for(const id of edits.current.keys())if(!view.turns.some(t=>t.key===id&&!t.saved))edits.current.delete(id)
  },[view.id,view.rev,view.expired])
  useEffect(()=>{
    if(view.expired||review&&(review.rev!==view.rev||review.id!==view.id))setReview(undefined)
  },[view.expired,view.id,view.rev])
  useLayoutEffect(()=>{
    const el=input.current
    if(el){el.style.height='auto';el.style.height=Math.min(184,el.scrollHeight+1)+'px'}
  },[text,empty,computer,pane])
  useLayoutEffect(()=>{
    const el=list.current
    if(pinned.current&&el)el.scrollTop=el.scrollHeight
  },[live,view.rev,empty,notice,computer,pane])
  const fill=(prompt:string,auto=false)=>{
    if(auto)setSource('auto')
    setText(prompt)
    setNotice('')
    focus()
  }
  const stop=async()=>{
    const request=active.current
    if(live?.computer&&desk.current&&workspace?.running)await desk.current.stop()
    if(active.current===request)request?.abort()
  }
  async function send(prompt:string){
    const q=prompt.trim()
    if(!q||q.length>max||active.current||modelMissing||blocked)return
    const target=computer?{client,id:workspace?.id||undefined}:undefined
    const modified=doc&&!doc.saved?edits.current.get(doc.key)?.trim():undefined
    const edited=!computer&&doc&&modified&&modified!==doc.output?{key:doc.key,content:modified}:undefined
    const req=new AbortController()
    active.current=req;pinned.current=true
    setOperation('send');setSendRev(view.rev);setNotice('');setText('')
    setLive({text:q,steps:[],refs:[],output:'',title:'',kind:'answer',computer})
    try{
      const complete=await converse(sessionRev,req.signal,view,q,source,e=>{
        if(req.signal.aborted)return
        setLive(prev=>{
          if(!prev)return prev
          switch(e.type){
            case 'step':return {...prev,steps:[...prev.steps,e.step]}
            case 'refs':return {...prev,refs:e.refs}
            case 'start':return {...prev,title:e.title,kind:e.kind}
            case 'token':return {...prev,output:prev.output+e.text}
            default:return prev
          }
        })
      },edited,target)
      if(!req.signal.aborted){setOverride(complete);setEngine(complete.engine)}
    }catch(e){
      if(active.current===req){
        setText(t=>t||q)
        setNotice(req.signal.aborted?(computer?browserOnly?'已停止电脑任务。已完成的操作会保留。':'已停止电脑任务。已完成的操作和文件会保留。':'已停止生成。已启动的后台核查仍可能完成，未保存私稿。'):errMsg(e))
        reload()
      }
    }finally{
      if(active.current===req){active.current=null;setOperation(undefined);setLive(undefined);if(matchMedia('(pointer:fine)').matches)focus()}
    }
  }
  async function change(type:'reset'|'save'){
    if(active.current)return
    const req=new AbortController()
    active.current=req
    setOperation(type);setNotice('');setReset(false);setReview(undefined)
    try{
      const body=type==='save'&&review?
        {id:review.id,rev:review.rev,key:review.turn.key,content:review.content,confirmed:true}:
        {id:view.id,rev:view.rev}
      const result=await call(type,sessionRev,req.signal,body)
      const changed=await result.json() as ChatView
      if(!req.signal.aborted){
        setOverride(changed)
        if(type==='reset'){setText('');setSource('auto');pinned.current=true}
        focus()
      }
    }catch(e){
      if(!req.signal.aborted){setNotice(errMsg(e));reload()}
    }finally{
      if(active.current===req){active.current=null;setOperation(undefined)}
    }
  }
  const composer=<div className="nx-editor">
    {notice&&<div role="alert" className="nx-alert">{notice}<button aria-label="关闭提示" onClick={()=>setNotice('')}><X size={15}/></button></div>}
    {hasIssue&&<div className="nx-alert" role="status">{engine.detail}<button onClick={()=>setRetry(n=>n+1)}><RefreshCw size={14}/>重试</button></div>}
    {modelMissing&&<div className="nx-switch-tip"><span>没有本机模型也可查看网页原文。</span>
      <a href="#/desk" className="text-button">网页核阅<ArrowUpRight size={14}/></a>
    </div>}
    {blocked&&<div className="nx-alert" role="status">{blocked}
      {!pane&&<button type="button" onClick={()=>setPane(true)}>查看工作区</button>}
    </div>}
    {watch&&!disabled&&<div className="nx-switch-tip">
      <span>要定期跟进这件事吗？核对资料和周期后再开始。</span>
      <button type="button" onClick={()=>offerWatch(watch,sessionRev,actor)}>转为长期职责<ArrowUpRight size={14}/></button>
    </div>}
    {!watch&&!computer&&!disabled&&mayNeedComputer(text)&&<div className="nx-switch-tip">
      <span>普通对话不会操作电脑。</span><button type="button" onClick={()=>mode(true)}>切换到电脑模式<ArrowUpRight size={14}/></button>
    </div>}
    <form className="nx-box" onSubmit={e=>{e.preventDefault();void send(text)}}>
      <textarea aria-label="给管家发消息" placeholder={computer?browserOnly?'告诉我公开网址或要查的内容…':'告诉我想访问的网页、要查的内容或要处理的文件…':empty?'交代一件事，或粘贴一段文字让我帮你改…':'继续追问，或告诉我要改哪里…'}
        ref={input} rows={1} value={text} maxLength={max} onChange={e=>setText(e.target.value)}
        onCompositionStart={()=>{composing.current=true}} onCompositionEnd={()=>{composing.current=false}}
        onKeyDown={e=>{
          if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing&&!composing.current&&e.nativeEvent.keyCode!==229&&!matchMedia('(pointer:coarse)').matches){
            e.preventDefault();void send(text)
          }
        }}/>
      <div className="nx-controls">
        {computer?<button type="button" className="nx-mode" disabled={disabled} onClick={()=>mode(false)} title="切回普通对话，保留工作区" aria-label="切回普通对话">
          <Monitor size={15}/>电脑模式<X size={14}/>
        </button>:team?<span className="nx-source"><MessagesSquare size={15}/>仅当前对话</span>:<label className="nx-source" title="限制本轮使用的资料范围">
          {source==='general'?<MessagesSquare size={15}/>:<Database size={15}/>} {sources[source]} <ChevronDown size={13}/>
          <select aria-label="选择资料来源" value={source} onChange={e=>setSource(e.target.value as Source)} disabled={disabled}>
            {Object.entries(sources).map(([id,name])=><option key={id} value={id}>{name}</option>)}
          </select>
        </label>}
        <div className="nx-right">
          {!computer&&text.trim().length>=2&&text.trim().length<=600?<button className="nx-studio-open" type="button" disabled={disabled} onClick={()=>sendToStudio(text.trim(),actor,sessionRev)}>转到执行中心<ArrowUpRight size={14}/></button>:text.length>max-300?<small>{text.length} / {max}</small>:<small className="nx-shortcut">Shift + Enter 换行</small>}
          {live?<button type="button" onClick={e=>{e.preventDefault();stop()}} className="nx-send nx-stop" aria-label="停止生成" title="停止生成"><Square size={14} fill="currentColor"/></button>:
            <button type="submit" className="nx-send" disabled={disabled||!text.trim()||modelMissing||!!blocked} aria-label="发送消息" title="发送消息"><ArrowUp size={21}/></button>}
        </div>
      </div>
    </form>
  </div>
  return <div className={'nx-split'+(computer?' nx-computer':'')+(computer&&pane?' nx-dual':'')}>
  <section className={'nx-chat'+(empty?' nx-empty':'')} aria-label="Nexus 对话">
    <div className="nx-toolbar">
      <div className={'nx-engine '+engine.state} title={engine.model+' · '+engine.detail}>
        <i/><b>{engine.model.replace(/-Q\d[\w_]*$/,'')}</b><span>{warming?engine.state==='cold'?'按需加载':engine.detail:hasIssue?'暂不可用':live?'本机处理中':'本机就绪'}</span>
      </div>
      <div className="nx-actions">
        <button type="button" className="nx-computer-toggle" disabled={!computer&&disabled}
          title={computer?pane?'收起面板，保留工作区和当前控制权':'查看工作区':'在临时工作区里访问公开网页'}
          onClick={()=>computer?setPane(!pane):mode(true)}>
          {computer&&pane?<PanelRightClose size={15}/>:<Monitor size={16}/>}
          {computer?pane?'收起电脑':'查看电脑':'使用电脑'}
        </button>
        {view.turns.length>0&&<button onClick={()=>setReset(true)} disabled={disabled} className="nx-reset" aria-label="新对话" title="新对话"><SquarePen size={15}/><span>新对话</span></button>}
      </div>
    </div>
    {empty?<div className="nx-welcome">
      <div className="nx-center">
        <div className="nx-hello">{mark(41)}<h1>{computer?'想让我用电脑做什么？':'今天想让我帮你做什么？'}</h1></div>
        {view.expired&&<p className="nx-expired">引用的资料或授权已更新，旧对话已隐藏。可以按最新资料重新提问。</p>}
        {composer}
        <div className="nx-examples">{examples.map(({icon:Icon,prompt,label,title})=>
          <button key={title} onClick={()=>fill(prompt,true)} title="填入输入框，可编辑后发送">
            <span><Icon size={18}/><b>{title}</b><ArrowUpRight size={15}/></span><small>{label}</small>
          </button>)}
        </div>
      </div>
    </div>:<>
      <div className="nx-thread" ref={list} onScroll={e=>{const el=e.currentTarget;pinned.current=el.scrollHeight-el.scrollTop-el.clientHeight<115}}>
        <div className="nx-center">
          {view.turns.map(t=><ChatTurn key={t.key} turn={t} disabled={disabled} canSave={latestMail?.key===t.key}
            onEdit={s=>edits.current.set(t.key,s)} latest={doc?.key===t.key}
            save={(turn,content)=>setReview({turn,content,id:view.id,rev:view.rev})}/>)}
          {pending&&<ChatTurn turn={pending} key="active" disabled canSave={false} save={()=>{}}/>}
          {!live&&last&&<div className="nx-prompts">
            {computer?computerPrompts.map(q=><button key={q} disabled={disabled} onClick={()=>fill(q)}>{q}</button>):
              last.workspace?<button disabled={disabled} onClick={()=>mode(true)}>继续使用电脑</button>:
                followUps(last).map(q=><button key={q} disabled={disabled} onClick={()=>fill(q)}>{q}</button>)}
          </div>}
        </div>
      </div>
      <div className="nx-dock"><div className="nx-center">{composer}</div></div>
    </>}
    <p className="nx-foot"><ShieldCheck size={14}/>{computer?
      <span>{persistent?'本机独立工作区 · 持久文件':browserOnly?'本机临时浏览器':'临时 Linux 工作区'} · 只读访问公网。外部网站会收到访问的网址或搜索词。{persistent?'文件仅在当前身份的工作区保留。':browserOnly?'请勿输入敏感信息。':'收起保留现场，销毁会清除文件。'}</span>:
      team?<span>本机对话 · 仅使用本岗位输入和获准的个人记忆</span>:<span>本机合成资料{actor==='director'?' · 跟进可推进演示时钟':''} · 确认才存私稿，不外发</span>}</p>
    {reset&&<Confirm title="开始新对话？" copy="将清空当前身份的对话记录。已保存的客户私稿和各工作台进度会保留。" ok="清空并开始" onConfirm={()=>void change('reset')} close={()=>setReset(false)}/>}
    {review&&!view.expired&&review.id===view.id&&review.rev===view.rev&&<Overlay title={review.turn.proposal?.replaces?'更新客户跟进里的私稿？':'保存到客户跟进？'} close={()=>setReview(undefined)} sub="远川设备 · 林岚的私有草稿箱">
      <p className="confirm-text">{review.turn.proposal?.replaces?'确认后将用以下内容更新现有私稿，并重新标记为待复核。':'确认后以下内容会成为待复核的私稿。'}不会发送给客户。</p>
      <div className="nx-preview">{review.content}</div>
      <div className="actions-row end"><button className="btn" onClick={()=>setReview(undefined)}>返回修改</button><button className="btn primary" onClick={()=>void change('save')}>确认保存私稿</button></div>
    </Overlay>}
  </section>
  {mounted&&<Workspace ref={desk} sessionRev={sessionRev} client={client} onChange={setWorkspace} onUnavailable={()=>setWorkspace(null)}
    onClose={()=>setPane(false)} onStop={()=>{if(live?.computer)active.current?.abort()}}/>}
  </div>
}
