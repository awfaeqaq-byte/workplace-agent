import { createRoot } from 'react-dom/client'
import { useEffect, useState, useRef, useCallback, type ComponentType } from 'react'
import { ArrowLeftRight, BookOpenText, Boxes, BriefcaseBusiness, Building2, ChevronRight, ClipboardCheck, Cpu, FileCheck2, LineChart, Menu, MessagesSquare, PanelsTopLeft, Radar, RotateCcw, Settings2, ShieldCheck, Truck, Video, X, type LucideIcon } from 'lucide-react'
import type { Actor, FlowProps } from '../shared/flows.ts'
import type { ChatView } from '../shared/chat.ts'
import './base.css'
import { Loading, Hidden, Identity, Guide, Confirm } from './ui.tsx'
import { Chat } from './Chat.tsx'
import Sales from './Sales.tsx'
import Memory from './Memory.tsx'
import Meeting from './flows/Meeting.tsx'
import Pricing from './flows/Pricing.tsx'
import Oa from './flows/Oa.tsx'
import Bid from './flows/Bid.tsx'
import Market from './flows/Market.tsx'
import Evaluation from './flows/Evaluation.tsx'
import Supply from './flows/Supply.tsx'
import Policy from './flows/Policy.tsx'
import Discovery from './flows/Discovery.tsx'

type Page={title:string;desk:string;icon:LucideIcon;screen:ComponentType<FlowProps<any>>;group:number}
const pages:Record<string,Page>={
  sales:{title:'客户跟进',desk:'销售管家',icon:BriefcaseBusiness,screen:Sales,group:0},
  pricing:{title:'运价核算',desk:'个人管家',icon:Truck,screen:Pricing,group:0},
  meeting:{title:'交期评审',desk:'销售与法务',icon:Video,screen:Meeting,group:0},
  oa:{title:'账期协作',desk:'销售与财务',icon:ArrowLeftRight,screen:Oa,group:0},
  bid:{title:'投标跟踪',desk:'个人管家',icon:FileCheck2,screen:Bid,group:0},
  supply:{title:'库存核验',desk:'采购管家',icon:Boxes,screen:Supply,group:0},
  policy:{title:'政策复核',desk:'法务管家',icon:ClipboardCheck,screen:Policy,group:0},
  discovery:{title:'商机发现',desk:'销售管家',icon:Radar,screen:Discovery,group:0},
  market:{title:'经营分析',desk:'星核',icon:LineChart,screen:Market,group:0},
  memory:{title:'委托与记忆',desk:'个人管家',icon:Settings2,screen:Memory,group:1},
  evaluation:{title:'模型评测',desk:'验证工具',icon:Cpu,screen:Evaluation,group:1},
}
const assistant={title:'和管家对话',desk:'个人管家',href:'#/assistant'}
const canChat=(actor?:Actor)=>actor==='director'||actor==='lin'
const current=()=>{const name=location.hash.replace(/^#\/?/,'').split('?')[0];return name==='assistant'||Object.hasOwn(pages,name)?name:'sales'}
type Session={rev:number;actor:Actor;workers:number}
const message=(e:unknown)=>e instanceof TypeError?'无法连接本地服务，请检查 Nexus 是否已启动。':(e as Error).message

async function api(path:string,body?:unknown,rev?:number){
  const response=await fetch('/v1/'+path,{method:body===undefined?'GET':'POST',cache:'no-store',
    headers:{...(rev?{'x-session-revision':String(rev)}:{}),...(body===undefined?{}:{'content-type':'application/json'})},
    body:body===undefined?undefined:JSON.stringify(body)})
  const data=await response.json()
  if(!response.ok)throw Object.assign(new Error(data.message??'当前身份无可见内容'),{code:response.status})
  return data
}
function Sidebar({page,open,close,guide,chatHref}:{page:string;open:boolean;close:()=>void;guide:()=>void;chatHref?:string}){
  return <>
    {open&&<button className="curtain" aria-label="关闭导航" onClick={close}/>}
    <aside className={'side'+(open?' open':'')}>
      <div className="wordmark">
        <a href="#/sales" onClick={close}><img src="/nexus.svg" width={32} height={32} alt=""/>Nexus</a>
        <button className="icon mobile" onClick={close} aria-label="关闭导航"><X size={18}/></button>
      </div>
      <div className="side-body">
        <nav>
          {chatHref&&<a href={chatHref} className="nav-link chat-nav" aria-current={page==='assistant'?'page':undefined} onClick={close}>
            <MessagesSquare size={18.5}/>{assistant.title}
          </a>}
          {['业务工作台','管理与验证'].map((label,g)=><div className="navset" key={label}>
            <div className="nav-label">{label}</div>
            {Object.entries(pages).filter(([,p])=>p.group===g).map(([key,{icon:Icon,title}])=>
              <a key={key} href={'#/'+key} className="nav-link" aria-current={page===key?'page':undefined} onClick={close}><Icon size={18.5}/>{title}</a>
            )}
          </div>)}
        </nav>
        <div className="side-footer">
          <button className="nav-link" onClick={()=>{close();guide()}}><BookOpenText size={18}/>演示指南</button>
          <div className="tenant"><div><Building2 size={17}/></div><span><strong>远帆科技</strong><small>演示工作区 · v0.14</small></span></div>
        </div>
      </div>
    </aside>
  </>
}
function App(){
  const [page,setPage]=useState(current)
  const [session,sessionSet]=useState<Session>()
  const [packet,setPacket]=useState<{name:string;sessionRev:number;rev:number;data:any}|null>(null)
  const [mobile,setMobile]=useState(false)
  const [guide,setGuide]=useState(false)
  const [confirm,setConfirm]=useState(false)
  const [resets,setResets]=useState<Record<string,number>>({})
  const [busy,busySet]=useState(false)
  const [online,setOnline]=useState(false)
  const [error,setError]=useState('')
  const [toast,setToast]=useState('')
  const generation=useRef(0),sessionCounter=useRef(0),mutating=useRef(false)
  const alive=useRef(true)
  const say=(msg:string)=>{setToast(msg)}
  const sync=useCallback(async()=>{
    const token=++sessionCounter.current
    try{
      const data=await api('session')
      if(token!==sessionCounter.current || !alive.current)return
      setOnline(true)
      sessionSet(prev=>prev && prev.rev===data.rev && prev.actor===data.actor && prev.workers===data.workers?prev:data)
      setError('')
    }catch(err){if(token===sessionCounter.current&&alive.current){setOnline(false);setError(message(err));setPacket(null)}}
  },[])
  useEffect(()=>{
    alive.current=true
    const route=()=>{
      setPage(current());setConfirm(false);setMobile(false);setGuide(false);setToast('');setError('')
      window.scrollTo(0,0)
    }
    window.addEventListener('hashchange',route)
    const refresh=()=>{if(document.visibilityState==='visible')void sync()}
    document.addEventListener('visibilitychange',refresh)
    void sync()
    return ()=>{alive.current=false;window.removeEventListener('hashchange',route);document.removeEventListener('visibilitychange',refresh)}
  },[sync])
  const load=useCallback(async()=>{
    if(!session||page!==current())return
    const token=++generation.current
    if(page==='assistant'&&!canChat(session.actor)){
      setPacket({name:page,sessionRev:session.rev,rev:0,data:null})
      setError('')
      return
    }
    try{
      const path=page==='assistant'?'chat':page==='sales'?'sales':'flows/'+page
      const d=await api(path,undefined,session.rev)
      if(token!==generation.current||!alive.current||page!==current())return
      setPacket({name:page,sessionRev:session.rev,rev:d.rev,data:page==='sales'||page==='assistant'?d:d.data})
      setError('')
    }catch(err){
      if(token!==generation.current)return
      const code=(err as any).code
      if(code===404){setPacket({name:page,sessionRev:session.rev,rev:0,data:null});setError('')}
      else if(code===401||code===409){setPacket(null);void sync()}
      else{setError(message(err));setPacket(null)}
    }
  },[page,session?.rev,session?.actor,sync])
  useEffect(()=>{setToast('');setConfirm(false)},[session?.rev])
  useEffect(()=>{
    if(!session)return
    void load()
    const stream=new EventSource('/v1/stream')
    stream.addEventListener('ready',()=>{setOnline(true);void load()})
    stream.addEventListener('identity',()=>{generation.current++;setPacket(null);void sync()})
    stream.addEventListener('refresh',()=>{if(!mutating.current)void load()})
    stream.onerror=()=>{setOnline(false)}
    const refresh=()=>{if(document.visibilityState==='visible'&&!mutating.current)void load()}
    document.addEventListener('visibilitychange',refresh)
    const interval=window.setInterval(()=>{if(document.visibilityState==='visible'){void sync();refresh()}},18000)
    return ()=>{generation.current++;stream.close();clearInterval(interval);document.removeEventListener('visibilitychange',refresh)}
  },[session?.actor,session?.rev,page])
  useEffect(()=>{if(toast){const id=setTimeout(()=>setToast(''),5200);return ()=>clearTimeout(id)}},[toast])
  const chatting=page==='assistant'
  const {title,desk}=chatting?assistant:pages[page]
  const chatHref=canChat(session?.actor)?assistant.href:undefined
  useEffect(()=>{document.title=title+' · Nexus 企业 AI 管家'},[title])
  const active=packet?.name===page && packet.sessionRev===session?.rev?packet:null
  useEffect(()=>{
    if(page==='sales' && (active?.data?.waitingWorker||active?.data?.playing)){
      const id=window.setInterval(()=>void load(),900)
      return ()=>clearInterval(id)
    }
  },[page,active?.data?.waitingWorker,active?.data?.playing,load])
  const change=async(actor:string)=>{
    if(!session||session.actor===actor||mutating.current)return
    busySet(true);mutating.current=true;generation.current++;setPacket(null)
    try{await api('demo/actor',{actor},session.rev);await sync()}
    catch(e){say(message(e));await sync();await load()}
    finally{mutating.current=false;busySet(false)}
  }
  const perform=useCallback(async(cmd:Record<string,unknown>,reset=false,afterSuccess?:()=>void)=>{
    if(!session||!active||page==='assistant'||mutating.current)return
    busySet(true);mutating.current=true
    try{
      const sales=page==='sales'
      const path=sales?'sales/commands':'flows/'+page+(reset?'/reset':'/command')
      await api(path,sales?{...cmd,generation:active.data.generation,revision:active.rev}:{rev:active.rev,cmd},session.rev)
      afterSuccess?.()
      if(reset){
        setResets(prev=>({...prev,[page]:(prev[page]??0)+1}))
        say('已重置本场景')
      }
      if(sales&&cmd.op==='save')say(cmd.reviewed?'已标记复核，邮件未发送。':'已保存至本人草稿箱。')
      await load()
    }catch(err){say(message(err));await load()}
    finally{mutating.current=false;busySet(false)}
  },[session,active,page,load])
  const Screen=pages[page]?.screen
  const ask=useCallback((desk:'sales'|'personal',text:string)=>api('progress',{desk,text},session?.rev),[session?.rev])
  const actor=session?.actor??'director'
  return <div className="app">
    <Sidebar page={page} open={mobile} close={()=>setMobile(false)} guide={()=>setGuide(true)} chatHref={chatHref}/>
    <div className="frame">
      <header className="top">
        <div className="crumb"><button className="icon mobile" onClick={()=>setMobile(true)} aria-label="展开导航"><Menu size={21}/></button><PanelsTopLeft size={17} className="desk-icon"/><span>{desk}</span><ChevronRight size={14}/><b>{title}</b></div>
        <div className="top-tools">
          <span className={'health'+(online&&session?.workers?'':' off')} title="服务状态"><i/>{!online?'连接中':session?.workers?'后台在线':'后台启动中'}</span>
          <button className="demo-tag" title="打开演示指南" onClick={()=>setGuide(true)}>本地演示</button>
          <Identity actor={actor} change={change}/>
        </div>
      </header>
      <main className={chatting?'main chat-main':'main'} key={page+'-'+session?.rev}>
        {!chatting&&page!=='sales'&&<div className="page-header"><h1>{title}</h1>{active?.data&&actor==='director'&&<button className="btn" onClick={()=>setConfirm(true)} disabled={busy}><RotateCcw size={15}/>重置场景</button>}</div>}
        {error?<div role="alert" className="panel no-access"><h2>暂时无法读取</h2><p>{error}</p><button className="btn primary" onClick={()=>{void sync();void load()}}>重新连接</button></div>:
          !active?<Loading/>:active.data===null?<Hidden change={change}/>:
            chatting?<Chat data={active.data as ChatView} actor={actor} sessionRev={active.sessionRev} reload={load}/>:
            <Screen key={resets[page]??0} data={active.data} actor={actor} busy={busy} ask={ask} chatHref={chatHref} send={(cmd,done)=>perform(cmd,false,done)} switchActor={change}/>}
        {!chatting&&<footer className="bottom"><ShieldCheck size={14}/>合成业务数据，未连接真实企业系统<span>·</span>所有操作只在本机演示</footer>}
      </main>
    </div>
    {guide&&<Guide close={()=>setGuide(false)}/>}
    {confirm&&<Confirm title={'重置'+title+'？'} copy="当前场景将恢复为初始样本，其他工作区不受影响。" ok="重置场景" onConfirm={()=>{setConfirm(false);void perform({},true)}} close={()=>setConfirm(false)}/>}
    {toast&&<div role="status" className="toast">{toast}<button onClick={()=>setToast('')} aria-label="关闭消息"><X size={14}/></button></div>}
  </div>
}
createRoot(document.getElementById('root')!).render(<App/>)
