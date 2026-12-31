import {useEffect,useRef,useState} from 'react'
import {ArrowLeftRight,Inbox,Network,RefreshCw,Send} from 'lucide-react'
import type {Actor} from '../shared/flows.ts'
import {correspondents,type HandoffCommand,type HandoffState,type Ticket} from '../shared/handoff.ts'
import {HandoffCompose} from './HandoffCompose.tsx'
import {HandoffItem} from './HandoffItem.tsx'
import {HandoffRelay} from './HandoffRelay.tsx'
import {PeerPanel} from './PeerPanel.tsx'
import {GettingStarted,role} from './HandoffScope.tsx'
import {workspaceFetch} from './workspace-intent.ts'
import './live.css'
import './handoff.css'

type Props={ticket?:string;actor:Actor;sessionRev:number;onDraft?:(goal:string,notes:string)=>void}
const linked=(field:'job'|'ticket')=>new URLSearchParams(location.hash.split('?')[1]).get(field)||''
const edition=(t:Ticket)=>t.id+'-'+t.rev

export function Handoff(props:Props&{peers?:boolean}){
  if(props.peers)return <div className="live-page ho-page peer-page">
    <div className="page-header"><h1 className="live-with-icon"><Network size={22}/>小组管家</h1></div>
    {props.actor==='lin'||props.actor==='director'?
      <PeerPanel actor={props.actor} sessionRev={props.sessionRev} ticket={props.ticket} dedicated/>:
      <section className="panel"><p>切换回个人管家身份后，可在这里加入小组和收发委托。</p></section>}
  </div>
  if(!correspondents.some(a=>a===props.actor))return <section className="panel ho-unavailable">
    <h1>岗位协作</h1><p>当前身份没有跨岗位收发正文的权限。请切换到有授权的业务岗位。</p>
  </section>
  return <Board key={props.actor+'-'+props.sessionRev} {...props}/>
}

function Board({actor,sessionRev,onDraft,ticket}:Props){
  const [state,setState]=useState<HandoffState>()
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const [job,setJob]=useState(()=>linked('job'))
  // One in-memory text slot per accepted ticket revision. A failed read must
  // hide the ticket, but a brief disconnect need not destroy an unsent reply.
  // Neither the disclosure preview nor a private source selection is restored.
  const [replies,setReplies]=useState<Record<string,string>>({})
  const [folder,setFolder]=useState<'in'|'out'>()
  const [target,setTarget]=useState(()=>ticket||linked('ticket'))
  const [highlight,setHighlight]=useState('')
  const [writeFirst,setWriteFirst]=useState<boolean>()
  const active=useRef(false)
  const reading=useRef(false)
  const generation=useRef(0)
  const problem=useRef<HTMLDivElement>(null)

  async function load(cmd?:HandoffCommand){
    if(active.current)return
    if(cmd){active.current=true;setBusy(true);setError('')}
    else reading.current=true
    const n=++generation.current
    try{
      const res=await workspaceFetch('/v1/live/handoffs',{method:cmd?'POST':'GET',cache:'no-store',
        headers:{'x-session-revision':String(sessionRev),...(cmd?{'content-type':'application/json'}:{})},
        body:cmd?JSON.stringify(cmd):undefined,signal:AbortSignal.timeout(12000)})
      const data=await res.json()
      if(generation.current!==n)return
      if(!res.ok){
        const denied=[401,403,404,409].includes(res.status)
        if(denied)setReplies({})
        if(!cmd||denied)setState(undefined)
        setError(data.message||'已无权查看或记录已过期，请刷新。')
        return
      }
      const result=data as HandoffState
      const valid=new Set(result.tickets.filter(t=>t.status==='accepted'&&t.recipient===actor&&
        Date.parse(t.expires)>Date.now()).map(edition))
      setReplies(prev=>Object.keys(prev).every(k=>valid.has(k))?prev:
        Object.fromEntries(Object.entries(prev).filter(([key])=>valid.has(key))))
      setState({jobs:result.jobs,tickets:result.tickets,recipients:result.recipients,team:result.team,
        offers:result.offers,progressJobs:result.progressJobs})
      setWriteFirst(old=>old??(!ticket&&!linked('ticket')&&(!!linked('job')||!result.tickets.length)))
      // Choose once, so an automatic refresh cannot switch folders while typing.
      setFolder(old=>old??(result.tickets.length&&!result.tickets.some(t=>t.recipient===actor)?'out':'in'))
      if(cmd&&cmd.op!=='preview'&&cmd.op!=='draft'&&cmd.op!=='offer'&&cmd.op!=='unlist'){
        if(cmd.op==='send')setFolder('out')
        // A later poll may bring an answer while a second question is being
        // written. Focus only the revision reached by this explicit action.
        const affected=result.tickets.find(t=>t.id===cmd.id)
        setWriteFirst(false);setHighlight(affected?edition(affected):'');setTarget('')
      }
      if(!cmd)setError(old=>old.startsWith('暂时')?'':old)
      return result
    }catch{
      if(generation.current===n){
        setState(undefined)
        setError('暂时无法核验访问权限，已隐藏协作内容。请刷新后查看当前状态。')
      }
    }finally{
      if(n===generation.current)reading.current=false
      if(cmd){active.current=false;setBusy(false)}
    }
  }
  useEffect(()=>{
    const refresh=()=>{if(!document.hidden&&!reading.current)void load()}
    const changing=()=>{
      if(ticket)return
      setTarget(linked('ticket'))
      setJob(linked('job'))
      setHighlight('')
      setWriteFirst(!!linked('job')&&!linked('ticket'))
    }
    void load()
    const timer=setInterval(refresh,4000)
    document.addEventListener('visibilitychange',refresh)
    window.addEventListener('hashchange',changing)
    return ()=>{generation.current++;clearInterval(timer);document.removeEventListener('visibilitychange',refresh);window.removeEventListener('hashchange',changing)}
  },[])
  useEffect(()=>{if(error)problem.current?.focus()},[error])
  // Resolve the hash against the existing authorized list only. Do not look
  // up a ticket by ID, or steal focus again every time polling completes.
  useEffect(()=>{
    if(!target)return
    const t=state?.tickets.find(x=>x.id===target&&Date.parse(x.expires)>Date.now())
    if(!t)return
    setFolder(t.recipient===actor?'in':'out')
    setHighlight(edition(t))
    setTarget('')
  },[target,state?.tickets,actor])
  useEffect(()=>{
    const expires=state&&[...state.tickets,...state.offers??[]].map(t=>Date.parse(t.expires))
    if(!expires?.length)return
    const timer=setTimeout(()=>setState(old=>old&&({...old,
      tickets:old.tickets.filter(t=>Date.parse(t.expires)>Date.now()),
      offers:old.offers?.filter(t=>Date.parse(t.expires)>Date.now())})),
      Math.max(0,Math.min(...expires)-Date.now()+20))
    return ()=>clearTimeout(timer)
  },[state?.tickets,state?.offers])

  const header=<div className="page-header"><h1 className="live-with-icon"><ArrowLeftRight size={22}/>岗位协作</h1>
    <div className="ho-tools">{state&&<span className="live-fine">{role(actor,state.team)}</span>}
      <button className="btn" disabled={busy} onClick={()=>{setError('');void load()}}><RefreshCw size={14}/>刷新</button>
    </div>
  </div>
  const warning=error&&<div ref={problem} tabIndex={-1} role="alert" className="ho-error">{error}</div>
  if(!state)return <div className="live-page ho-page">{header}{warning||<p role="status">正在核对岗位权限…</p>}</div>
  const tickets=state.tickets.filter(t=>Date.parse(t.expires)>Date.now())
  const visible=tickets.filter(t=>folder==='in'?t.recipient===actor:t.sender===actor)
  const incoming=tickets.filter(t=>t.recipient===actor).length
  const fresh=!state.jobs.length&&!tickets.length
  const invite=state.team&&!state.recipients.length
  const choose=(to:'in'|'out')=>{setFolder(to);setTarget('');setHighlight('')}
  const compose=state.jobs.length
    ?<HandoffCompose key={'compose-'+job} state={state} initialJob={job} busy={busy} send={load}/>
    :<section key="start" className="panel ho-start"><GettingStarted compact invite={invite}/></section>
  const inbox=<section key="inbox" className={fresh?'ho-inbox':'panel ho-inbox'} aria-label="核查工单">
    <div className="ho-tools ho-tabs nx-segmented" role="group" aria-label="查看核查工单" data-segment-count={2} data-segment-index={folder==='in'?0:1}>
      <button aria-pressed={folder==='in'} aria-description={incoming+' 项'} onClick={()=>choose('in')}><Inbox size={17}/>收到的核查<span aria-hidden="true">{incoming}</span></button>
      <button aria-pressed={folder==='out'} aria-description={tickets.length-incoming+' 项'} onClick={()=>choose('out')}><Send size={16}/>我发起的<span aria-hidden="true">{tickets.length-incoming}</span></button>
    </div>
    {!visible.length?<div className="ho-empty">
      <strong>{folder==='in'?'暂无待查阅的工单':'暂无有效委托'}</strong>
      <p>{folder==='in'?'收到邀请后，可在这里受理并答复。':'发送后，可在这里跟踪进度、查看答复。'}</p>
    </div>:visible.map(t=><HandoffItem key={edition(t)} item={t} actor={actor} state={state} send={load} busy={busy} selected={highlight===edition(t)}
      reply={replies[edition(t)]??''} setReply={value=>setReplies(prev=>({...prev,[edition(t)]:value}))} onDraft={onDraft}/>)}
    {!!tickets.length&&<small className="ho-retention">工单到期、原职责撤权或删除后，协作内容会隐藏。</small>}
  </section>
  return <div className="live-page ho-page">
    {header}
    {warning}
    {!state.team&&(actor==='lin'||actor==='director')&&<PeerPanel actor={actor} sessionRev={sessionRev}/>}
    <HandoffRelay state={state} actor={actor} busy={busy} send={load}/>
    {target&&!tickets.some(t=>t.id===target)&&<p className="ho-hint" role="status">当前列表中没有可查看的对应工单。请核对岗位和链接。</p>}
    {fresh?<div className="panel ho-start"><GettingStarted compact invite={invite}/>{inbox}</div>:
      <div className={'ho-columns'+(writeFirst?' ho-writing':'')}>{writeFirst?[compose,inbox]:[inbox,compose]}</div>}
  </div>
}
