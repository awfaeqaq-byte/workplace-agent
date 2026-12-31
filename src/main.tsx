import {notifyTaskChange} from './runtime-changes.ts'
import { createRoot } from 'react-dom/client'
import { Suspense, lazy, useEffect, useLayoutEffect, useState, useRef, useCallback, type ComponentType, type MouseEvent as ReactMouseEvent } from 'react'
import { Network, PanelLeftClose, PanelLeftOpen, Search, ChevronDown, House, Workflow, Users, PlugZap, Inbox, ArrowLeftRight, BookOpenText, Boxes, BriefcaseBusiness, Building2, ChevronRight, ClipboardCheck, Cpu, FileCheck2, LineChart, Menu, MessagesSquare, PanelsTopLeft, Radar, RotateCcw, Settings2, ShieldCheck, Truck, Video, X, type LucideIcon } from 'lucide-react'
import type {RuntimeState} from '../shared/runtime-health.ts'
import type {TeamIdentity} from '../shared/team.ts'
const previewBuild=import.meta.env.NEXUS_PREVIEW_BUILD as string|undefined
const Today=lazy(async()=>({default:(await import('./Today.tsx')).Today}))
const Studio=lazy(async()=>({default:(await import('./Studio.tsx')).Studio}))
const Team=lazy(async()=>({default:(await import('./Team.tsx')).Team}))
const Bridge=lazy(async()=>({default:(await import('./Bridge.tsx')).Bridge}))
import type { Actor, FlowProps } from '../shared/flows.ts'
import type { ChatView } from '../shared/chat.ts'
import {readChat} from './chat-client.ts'
import './base.css'
import './shell.css'
import {PeerContacts,type PeerDirectory,type PeerTarget} from './PeerContacts.tsx'
import {usePressFeedback} from './usePressFeedback.ts'
const PeerConversation=lazy(async()=>({default:(await import('./PeerConversation.tsx')).PeerConversation}))
const refreshContacts=()=>window.dispatchEvent(new Event('nexus-peers-changed'))
import { QuickFind } from './QuickFind.tsx'
import { VersionNotice } from './VersionNotice.tsx'
import {bindWorkspace,invalidateWorkspace,workspaceFetch} from './workspace-intent.ts'
import {workspaceStamp} from '../shared/workspace-stamp.ts'
import { pageJump, type Jump } from './overview.ts'
import {people} from '../shared/flows.ts'
import { Loading, Hidden, Identity, Guide, Confirm } from './ui.tsx'
const Chat=lazy(async()=>({default:(await import('./Chat.tsx')).Chat}))
import './chat.css'
import { offerWatch } from './watch-intent.ts'
import {Companion,CompanionBadge} from './Companion.tsx'
import { HandoffBadge, StudioBadge } from './HandoffBadge.tsx'
import { useBadges } from './live-badges.ts'
const MeetingDesk=lazy(async()=>({default:(await import('./MeetingDesk.tsx')).MeetingDesk}))
const Handoff=lazy(async()=>({default:(await import('./Handoff.tsx')).Handoff}))
const Live=lazy(async()=>({default:(await import('./Live.tsx')).Live}))
import { LiveDesk } from './LiveDesk.tsx'
const Sales=lazy(()=>import('./Sales.tsx'))
const Memory=lazy(()=>import('./Memory.tsx'))
const Meeting=lazy(()=>import('./flows/Meeting.tsx'))
const Pricing=lazy(()=>import('./flows/Pricing.tsx'))
const Oa=lazy(()=>import('./flows/Oa.tsx'))
const Bid=lazy(()=>import('./flows/Bid.tsx'))
const Market=lazy(()=>import('./flows/Market.tsx'))
const Evaluation=lazy(()=>import('./flows/Evaluation.tsx'))
const Supply=lazy(()=>import('./flows/Supply.tsx'))
const Policy=lazy(()=>import('./flows/Policy.tsx'))
const Discovery=lazy(()=>import('./flows/Discovery.tsx'))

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
const personal:Record<string,{title:string;desk:string;icon:LucideIcon}>={today:{title:'管家主页',desk:'我的工作台',icon:House},companion:{title:'管家收件箱',desk:'个人管家',icon:Inbox},live:{title:'主动调查',desk:'个人管家',icon:Radar},
  studio:{title:'执行中心',desk:'个人管家',icon:Workflow},
  'meeting-desk':{title:'会议管家',desk:'个人管家',icon:Video},
  handoff:{title:'岗位协作',desk:'我的协作',icon:ArrowLeftRight},
  peers:{title:'小组管家',desk:'跨电脑协作',icon:Network},
  bridge:{title:'企业连接',desk:'接入与办理',icon:PlugZap},
  team:{title:'成员与设备',desk:'工作区',icon:Users},
  desk:{title:'浏览器工作区',desk:'个人管家',icon:PanelsTopLeft}}
const canChat=(actor?:Actor)=>actor==='director'||actor==='lin'
const peerHref='#/handoff?peers=1'
const isChat=(name:string)=>name==='home'||name==='assistant'
const current=()=>{
  const [name,query]=location.hash.replace(/^#\/?/,'').split('?')
  if(name==='handoff'&&new URLSearchParams(query).get('peers')==='1')return 'peers'
  if(!name||name==='home')return 'home'
  return name==='assistant'||Object.hasOwn(personal,name)||Object.hasOwn(pages,name)?name:'today'
}
let pageTransition:ViewTransition|undefined
type Session={rev:number;actor:Actor;workers:number;runtime?:RuntimeState;team?:TeamIdentity|null;localScope?:string;uiBuild?:string;peerContacts?:boolean;localDesktop?:boolean;desktopAgent?:boolean}
function sessionKey(s?:Session){
  return JSON.stringify([s?.team?.device,s?.localScope,s?.actor,s?.rev])
}
// Keep forms and their original operation IDs in React memory during outages.
// A native modal also shields dialogs rendered through a portal. Reauthentication
// or a different session key discards the entire previously mounted workspace.
function Reconnect({retry}:{retry:()=>Promise<void>}){
  const ref=useRef<HTMLDialogElement>(null)
  const [busy,setBusy]=useState(false)
  useLayoutEffect(()=>{
    const entry=ref.current!
    entry.showModal()
    return ()=>entry.close()
  },[])
  return <dialog ref={ref} className="session-reconnect" aria-labelledby="connection-title" onCancel={e=>e.preventDefault()}>
    <h2 id="connection-title">与工作台的连接已中断</h2>
    <p>请保留这个页面。重新连接并核实身份后，可以继续编辑。切换身份或刷新页面会清除未保存的内容。</p>
    <p>已提交的操作可能正在办理，请先核对结果。恢复连接不会自动重复提交。</p>
    <button className="btn primary" disabled={busy} onClick={()=>{setBusy(true);void retry().finally(()=>setBusy(false))}}>{busy?'正在核实身份…':'重新连接'}</button>
  </dialog>
}
const message=(e:unknown)=>e instanceof TypeError?'无法连接本地服务，请检查 Nexus 是否已启动。':(e as Error).message

async function api(path:string,body?:unknown,rev?:number){
  const response=await workspaceFetch('/v1/'+path,{method:body===undefined?'GET':'POST',cache:'no-store',
    headers:{...(rev?{'x-session-revision':String(rev)}:{}),...(body===undefined?{}:{'content-type':'application/json'})},
    body:body===undefined?undefined:JSON.stringify(body),
    signal:path==='session'?AbortSignal.timeout(12000):undefined})
  const data=await response.json().catch(e=>{
    if(!response.ok)throw Object.assign(new Error('暂时无法确认身份，请重新连接。'),{code:response.status})
    throw e
  })
  if(!response.ok)throw Object.assign(new Error(data.message??'当前身份无可见内容'),{code:response.status})
  return data
}
const sections = [
  {label:'常用', routes:['today','assistant','companion','peers']},
  {label:'工作', routes:['live','studio','meeting-desk','handoff','desk']},
  {label:'管理', routes:['bridge','team']}
]
const destinations = {...personal, assistant:{...assistant,icon:MessagesSquare}} as Record<string,{title:string;desk:string;icon:LucideIcon}>
const visibleRoute = (name:string,chat:boolean,team:boolean) => name==='peers'?chat&&!team:name!=='assistant'||chat
const mac = navigator.platform.toLowerCase().includes('mac')
const railPreference = 'nexus.compactNavigation'
type FindTrigger={
  element:HTMLElement
  hash:string
  range?:[number,number,'forward'|'backward'|'none']
}
const isTextField=(el:HTMLElement)=>el instanceof HTMLTextAreaElement||el instanceof HTMLInputElement

type SideProps = {
  team?:TeamIdentity|null
  revision?:number
  page:string
  open:boolean
  close:()=>void
  guide:()=>void
  chatHref?:string
  find:()=>void
  compact:boolean
  toggle:()=>void
  contacts?:boolean
  onDirectory?:(directory?:PeerDirectory)=>void
  contact?:PeerTarget
  chooseContact:(target:PeerTarget)=>void
  closeContact:()=>void
  changeIdentity:()=>void
}
function Sidebar({page,open,close,guide,chatHref,revision,team,find,compact,toggle,contacts,onDirectory,contact,chooseContact,closeContact,changeIdentity}:SideProps){
  const homeHref=chatHref&&!team?'#/home':'#/today'
  function goHome(event:ReactMouseEvent<HTMLAnchorElement>){
    if(page==='home'&&!event.metaKey&&!event.ctrlKey&&!event.shiftKey&&!event.altKey){
      event.preventDefault()
      if(contact)closeContact()
      else window.dispatchEvent(new Event('nexus-return-home'))
    }
    close()
  }
  const badges=useBadges(revision)
  const aside=useRef<HTMLElement>(null)
  const first=useRef<HTMLButtonElement>(null)
  useLayoutEffect(()=>{
    if(!open)return
    const trigger=document.getElementById('navigation-button')
    const old=document.body.style.overflow
    document.body.style.overflow='hidden'
    first.current?.focus()
    const onKey=(e:KeyboardEvent)=>{
      if(e.key==='Escape'){e.preventDefault();close()}
    }
    const resize=()=>{if(first.current&&!first.current.offsetWidth)close()}
    document.addEventListener('keydown',onKey)
    window.addEventListener('resize',resize)
    return ()=>{
      document.removeEventListener('keydown',onKey)
      window.removeEventListener('resize',resize)
      document.body.style.overflow=old
      // React removes inert after layout cleanups, so wait for that commit.
      requestAnimationFrame(()=>{
        if(trigger?.isConnected&&!document.querySelector('dialog[open],[aria-modal="true"]'))trigger.focus({preventScroll:true})
      })
    }
  },[open,close])
  return <>
    {open&&<button className="curtain" tabIndex={-1} aria-label="收起菜单" onClick={close}/>}
    <aside className={'side'+(open?' open':'')} id="primary-navigation" ref={aside}
      role={open?'dialog':undefined} aria-modal={open||undefined} aria-label="工作台导航">
      <div className="wordmark">
        <a href={homeHref} onClick={goHome} aria-label="Nexus 主页"><img src="/nexus.svg" width={31} height={31} alt=""/><span>Nexus</span></a>
        <button className="icon mobile" ref={first} onClick={close} aria-label="关闭导航"><X size={18}/></button>
        <button className="icon rail-toggle" onClick={toggle} aria-label={compact?'展开侧栏':'收起侧栏'} title={compact?'展开侧栏':'收起侧栏'}>
          {compact?<PanelLeftOpen size={17}/>:<PanelLeftClose size={17}/>}
        </button>
      </div>
      <div className="side-body">
        <div>
          <button className="find-trigger" onClick={find} title="搜索功能与近期事项" aria-label="搜索功能与近期事项" aria-keyshortcuts="Control+k Meta+k">
            <Search size={17}/><span>搜索</span><kbd>{mac?'⌘ K':'Ctrl K'}</kbd>
          </button>
          <nav aria-label="主要功能">
            {sections.map(({label,routes},index)=><div key={label} className="navset">
              {index>0&&<div className="nav-label">{label}</div>}
              {routes.map(key=>{
                if(!visibleRoute(key,!!chatHref,!!team))return null
                const {icon:Icon,title}=destinations[key]
                return <a key={key} href={key==='peers'?peerHref:key==='today'?homeHref:'#/'+key} className={'nav-link'+(key==='assistant'?' chat-nav':'')}
                  aria-current={!contact&&(page===key||key==='today'&&page==='home')?'page':undefined} title={title}
                  onClick={key==='today'?goHome:()=>{if(contact&&page===key)closeContact();close()}}>
                  <Icon size={18}/><span>{title}</span>
                  {key==='studio'&&revision&&<StudioBadge sessionRev={revision}/>}
                  {key==='companion'&&revision&&<CompanionBadge sessionRev={revision}/>}
                  {key==='handoff'&&revision&&<HandoffBadge sessionRev={revision}/>}
                  {key==='live'&&badges>0&&<b className="live-badge" aria-label={badges+' 条新提醒'}>{badges}</b>}
                </a>
              })}
              {index===0&&contacts&&revision&&chatHref&&!team&&<PeerContacts revision={revision} compact={compact&&!open} active={contact} choose={chooseContact}
                close={()=>{if(contact)closeContact();close()}} changeIdentity={changeIdentity} onDirectory={onDirectory}/>}
            </div>)}
            {!team&&<details className="demo-fold" open={Object.hasOwn(pages,page)?true:undefined}>
              <summary title="场景演练"><BriefcaseBusiness size={17}/><span>场景演练</span><ChevronDown size={15}/></summary>
              {['业务工作台','管理与验证'].map((label,g)=><div className="navset" key={label}>
                <div className="nav-label">{label}</div>
                {Object.entries(pages).filter(([,p])=>p.group===g).map(([key,{icon:Icon,title}])=>
                  <a key={key} href={'#/'+key} className="nav-link" title={title} aria-current={page===key?'page':undefined} onClick={close}>
                    <Icon size={17}/><span>{title}</span>
                  </a>)}
              </div>)}
            </details>}
          </nav>
        </div>
        <div className="side-footer">
          {!team&&<button className="nav-link" title="演示指南" onClick={()=>{close();guide()}}><BookOpenText size={18}/><span>演示指南</span></button>}
          <a className="tenant" href="#/team" title={team?.name||'远帆科技 · 管理工作区'} onClick={close}>
            <div><Building2 size={17}/></div><span><strong>{team?.name||'远帆科技'}</strong>
              <small>{team?'团队工作区':Object.hasOwn(personal,page)||isChat(page)?'本机工作区':'演示工作区'}</small>
            </span><ChevronRight size={14}/>
          </a>
        </div>
      </div>
    </aside>
  </>
}
function App(){
  usePressFeedback()
  const [page,setPage]=useState(current)
  const [session,sessionSet]=useState<Session>()
  const [selected,selectContact]=useState<PeerTarget&{scope:string}>()
  const contact=selected?.scope===sessionKey(session)?selected:undefined
  const identity=useRef<HTMLButtonElement>(null)
  const closeContact=()=>selectContact(undefined)
  function chooseContact(target:PeerTarget){
    if(!session?.peerContacts||session.team||!canChat(session.actor))return
    setMobile(false)
    const scope=sessionKey(session)
    const enter=()=>{
      selectContact({...target,scope})
      window.scrollTo(0,0)
    }
    const event=new CustomEvent('nexus-before-contact',{cancelable:true,detail:enter})
    if(window.dispatchEvent(event))enter()
  }
  const [packet,setPacket]=useState<{name:string;owner:string;sessionRev:number;rev:number;data:any}|null>(null)
  const [mobile,setMobile]=useState(false)
  const [finding,setFinding]=useState(false)
  const [directory,setDirectory]=useState<PeerDirectory>()
  const [compact,setCompact]=useState(()=>{
    try{return localStorage.getItem(railPreference)==='1'}catch{return false}
  })
  const toggle=()=>{
    setCompact(!compact)
    try{localStorage.setItem(railPreference,compact?'0':'1')}catch{/* Preferences can be ephemeral. */}
  }
  const closeMobile=useCallback(()=>setMobile(false),[])
  const findTrigger=useRef<FindTrigger|undefined>(undefined)
  const closeFind=useCallback((reason?:'revisit'|'contact')=>{
    const entry=findTrigger.current
    findTrigger.current=undefined
    setFinding(false)
    if(reason==='revisit'){
      selectContact(undefined)
      if(!location.hash||location.hash==='#/home')window.dispatchEvent(new Event('nexus-return-home'))
    }
    requestAnimationFrame(()=>{
      if(entry?.hash===location.hash&&!document.querySelector('dialog[open],[aria-modal="true"]')){
        if(reason){
          // A jump to the top should also restart keyboard navigation there.
          window.scrollTo({top:0})
          document.querySelector<HTMLElement>('.frame > main')?.focus({preventScroll:true})
          return
        }
        const {element,range}=entry
        if(!element.isConnected)return
        element.focus({preventScroll:true})
        if(range&&isTextField(element)&&element.selectionStart!==null)element.setSelectionRange(...range)
      }
    })
  },[])
  const find=useCallback(()=>{
    const origin=document.activeElement
    const element=origin?.closest('.side.open')?document.getElementById('navigation-button'):origin
    const entry:FindTrigger|undefined=element instanceof HTMLElement?{element,hash:location.hash}:undefined
    if(entry&&isTextField(entry.element)){
      const {selectionStart,selectionEnd,selectionDirection}=entry.element
      if(selectionStart!==null&&selectionEnd!==null)entry.range=[selectionStart,selectionEnd,selectionDirection??'none']
    }
    findTrigger.current=entry
    setMobile(false);setFinding(true)
  },[])
  const [guide,setGuide]=useState(false)
  const closeGuide=()=>{
    const hash=location.hash
    setGuide(false)
    requestAnimationFrame(()=>{
      const trigger=document.getElementById('navigation-button')
      if(hash===location.hash&&trigger?.offsetWidth&&document.activeElement===document.body)
        trigger.focus({preventScroll:true})
    })
  }
  const [confirm,setConfirm]=useState(false)
  const [resets,setResets]=useState<Record<string,number>>({})
  const [busy,busySet]=useState(false)
  const [online,setOnline]=useState(false)
  const [disconnected,disconnect]=useState(false)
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
      bindWorkspace(sessionKey(data),workspaceStamp({...data,device:data.team?.device}))
      setOnline(true);disconnect(false)
      if(data.team===null&&current()!=='team')location.hash='/team'
      if(data.team&&Object.hasOwn(pages,current()))location.hash='/today'
      sessionSet(prev=>prev&&sessionKey(prev)===sessionKey(data)&&prev.workers===data.workers&&prev.runtime===data.runtime&&
        prev.uiBuild===data.uiBuild&&prev.localDesktop===data.localDesktop&&prev.desktopAgent===data.desktopAgent&&prev.peerContacts===data.peerContacts&&
        prev.team?.expiresAt===data.team?.expiresAt?prev:data)
      setError('')
    }catch(err){
      if(token!==sessionCounter.current||!alive.current)return
      setOnline(false)
      const status=(err as {code?:number}).code
      if(status===401||status===403||status===409){
        // Explicit refusal has different semantics from a lost reply.
        invalidateWorkspace()
        generation.current++;setPacket(null);sessionSet(undefined);disconnect(false)
        setError('当前身份已失效，请重新连接。')
      }else disconnect(true)
    }
  },[])
  useEffect(()=>{
    alive.current=true
    const route=()=>{
      const update=()=>{
        selectContact(undefined);setPage(current());setFinding(false);setConfirm(false);setMobile(false);setGuide(false);setToast('');setError('')
        window.scrollTo(0,0)
      }
      if(document.startViewTransition&&!pageTransition&&!matchMedia('(prefers-reduced-motion: reduce)').matches){
        const transition=pageTransition=document.startViewTransition(update)
        void transition.finished.then(()=>{if(pageTransition===transition)pageTransition=undefined},()=>{if(pageTransition===transition)pageTransition=undefined})
      }else update()
    }
    window.addEventListener('hashchange',route)
    const stale=()=>{
      generation.current++
      setPacket(null);sessionSet(undefined);setFinding(false);setGuide(false);setMobile(false)
      setError('正在核对工作区…')
      void sync().then(()=>{if(alive.current)say('工作区已变更。已停止旧页面的请求，请核对当前身份。')})
    }
    window.addEventListener('nexus-session-stale',stale)
    const refresh=()=>{if(document.visibilityState==='visible')void sync()}
    const offline=()=>{sessionCounter.current++;setOnline(false);disconnect(true)}
    document.addEventListener('visibilitychange',refresh)
    window.addEventListener('offline',offline)
    window.addEventListener('online',refresh)
    void sync()
    return ()=>{
      alive.current=false;window.removeEventListener('hashchange',route)
      window.removeEventListener('nexus-session-stale',stale)
      document.removeEventListener('visibilitychange',refresh)
      window.removeEventListener('offline',offline);window.removeEventListener('online',refresh)
    }
  },[sync])
  const load=useCallback(async()=>{
    if(!session||session.team===null||session.team&&Object.hasOwn(pages,page)||page!==current()||Object.hasOwn(personal,page))return
    const token=++generation.current
    if(page==='home'&&(session.team||!canChat(session.actor))){location.replace('#/today');return}
    if(isChat(page)&&!session.team&&!canChat(session.actor)){
      setPacket({name:page,owner:sessionKey(session),sessionRev:session.rev,rev:0,data:null})
      setError('')
      return
    }
    try{
      const path=isChat(page)?'chat':page==='sales'?'sales':'flows/'+page
      const d=await api(path,undefined,session.rev)
      if(token!==generation.current||!alive.current||page!==current())return
      setPacket({name:page,owner:sessionKey(session),sessionRev:session.rev,rev:d.rev,data:isChat(page)?readChat(d):page==='sales'?d:d.data})
      setError('')
    }catch(err){
      if(token!==generation.current)return
      const code=(err as any).code
      if(code===404){setPacket({name:page,owner:sessionKey(session),sessionRev:session.rev,rev:0,data:null});setError('')}
      else if(code===401||code===409){setPacket(null);void sync()}
      else{setError(message(err));setPacket(null)}
    }
  },[page,session?.rev,session?.actor,session?.localScope,session?.team?.device,sync])
  useEffect(()=>{
    if(!session||session.team===null||disconnected)return
    const shortcut=(event:KeyboardEvent)=>{
      if(event.isComposing||event.repeat||event.altKey||event.shiftKey||!(event.metaKey||event.ctrlKey)||event.key.toLowerCase()!=='k')return
      if(!finding&&document.querySelector('dialog[open], [aria-modal="true"]:not(.side)'))return
      event.preventDefault()
      if(finding)closeFind()
      else find()
    }
    window.addEventListener('keydown',shortcut)
    return ()=>window.removeEventListener('keydown',shortcut)
  },[session,disconnected,finding,find,closeFind])
  useLayoutEffect(()=>{if(disconnected)setFinding(false)},[disconnected])
  useLayoutEffect(()=>{selectContact(undefined);setFinding(false);setToast('');setConfirm(false);setGuide(false);setMobile(false)},[session?.rev,session?.actor,session?.localScope,session?.team?.device])
  useEffect(()=>{
    if(!session||session.team===null)return
    if(session.team&&Object.hasOwn(pages,page)){location.hash='/today';return}
    void load()
    const stream=new EventSource(isChat(page)&&session.localDesktop?'/v1/chat/stream':'/v1/stream')
    const noticesChanged=()=>notifyTaskChange('notices')
    const workChanged=()=>{notifyTaskChange('work');noticesChanged()}
    const desktopChanged=()=>notifyTaskChange('desktop')
    stream.addEventListener('ready',()=>{setOnline(true);void load();workChanged();desktopChanged();notifyTaskChange('meeting')})
    stream.addEventListener('runtime',workChanged)
    stream.addEventListener('notices',noticesChanged)
    stream.addEventListener('meeting',()=>{notifyTaskChange('meeting');noticesChanged()})
    stream.addEventListener('desktop',desktopChanged)
    stream.addEventListener('identity',()=>{generation.current++;setPacket(null);void sync()})
    stream.addEventListener('resync',()=>{void sync()})
    stream.addEventListener('refresh',()=>{if(!mutating.current)void load()})
    stream.onerror=()=>{setOnline(false)}
    const refresh=()=>{if(document.visibilityState==='visible'&&!mutating.current)void load()}
    document.addEventListener('visibilitychange',refresh)
    const interval=window.setInterval(()=>{if(document.visibilityState==='visible'){void sync();refresh()}},18000)
    return ()=>{generation.current++;stream.close();clearInterval(interval);document.removeEventListener('visibilitychange',refresh)}
  },[session?.actor,session?.rev,session?.localScope,session?.team?.device,session?.localDesktop,page])
  useEffect(()=>{if(toast){const id=setTimeout(()=>setToast(''),5200);return ()=>clearTimeout(id)}},[toast])
  const backend=!online?'连接中':session?.runtime==='degraded'?'部分后台异常':session?.runtime==='ready'?'后台在线':!session?.runtime&&session?.workers===2?'进程在线':'后台启动中'
  const chatting=isChat(page)
  const real=Object.hasOwn(personal,page)
  const {title,desk}=contact?{title:'管家对话',desk:'小组管家'}:page==='home'?{title:'管家主页',desk:'个人管家'}:page==='today'&&!session?.team&&canChat(session?.actor)?{title:'工作概览',desk:'个人管家'}:real?personal[page]:chatting?assistant:pages[page]
  const chatHref=session?.team||canChat(session?.actor)?assistant.href:undefined
  useEffect(()=>{document.title=title+' · Nexus 企业 AI 管家'+(previewBuild?' · 独立预览':'')},[title])
  const active=packet?.name===page && packet.owner===sessionKey(session)?packet:null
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
    if(!session||!active||isChat(page)||mutating.current)return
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
  const onDraft=(goal:string,notes:string,reviewAt?:string)=>{
    if(session)offerWatch({goal,notes,reviewAt,urls:[],minutes:60},session.rev,actor)
  }
  if(session?.team===null)return <main className="main"><Suspense fallback={<Loading/>}><Team sessionRev={0} actor="guest" team={null}/></Suspense></main>
  const jumps:Jump[]=finding?sections.flatMap(group=>group.routes)
    .filter(key=>visibleRoute(key,!!chatHref,!!session?.team))
    .map(key=>key==='peers'?{href:peerHref,title:personal.peers.title,note:personal.peers.desk,words:'小组 联系人 联系管家 管家代号 互联 互通 加入 邀请码 邀请队友 中继 委托 自动答复'}:
      key==='today'&&chatHref&&!session?.team?{...pageJump(key,destinations[key].title,destinations[key].desk),href:'#/home'}:
      pageJump(key,destinations[key].title,destinations[key].desk)):[]
  if(finding&&chatHref&&!session?.team)jumps.push(pageJump('today','工作概览','全部进度与历史'))
  if(finding&&chatHref){
    const hasDesktop=session?.localDesktop&&!session.team
    if(hasDesktop)jumps.push({title:'云电脑',href:'#/home?desktop=1',note:'当前管家的专属终端、文件和浏览器',words:'管家电脑 本机电脑 Python 终端 文件 desktop'})
    jumps.push({title:hasDesktop?'网页工作区':'管家电脑',href:'#/assistant?computer=1',note:'打开管家的浏览器与文件区',words:'工作区 浏览器 文件 computer'})
  }
  if(finding&&!session?.team)jumps.push(...Object.entries(pages).map(([key,p])=>pageJump(key,p.title,'场景演练 · '+p.desk)))
  return <><div className={'app'+(compact?' rail-compact':'')} inert={disconnected} key={sessionKey(session)}>
    <Sidebar contacts={session?.peerContacts} contact={contact} closeContact={closeContact} chooseContact={chooseContact}
      onDirectory={finding?setDirectory:undefined}
      changeIdentity={()=>{closeMobile();requestAnimationFrame(()=>identity.current?.click())}}
      team={session?.team} revision={['guest','status'].includes(actor)?undefined:session?.rev} page={page} open={mobile} close={closeMobile} find={find} compact={compact} toggle={toggle} guide={()=>setGuide(true)} chatHref={chatHref}/>
    <div className="frame" inert={mobile}>
      <header className="top">
        <div className="crumb"><button className="icon mobile" onClick={()=>setMobile(true)} id="navigation-button" aria-controls="primary-navigation" aria-expanded={mobile} aria-label="展开导航"><Menu size={21}/></button><PanelsTopLeft size={17} className="desk-icon"/><span>{desk}</span><ChevronRight size={14}/><b>{title}</b></div>
        <div className="top-tools">
          {session&&<button className="icon mobile small-find" onClick={find} aria-label="搜索功能与近期事项"><Search size={19}/></button>}
          <span className={'health'+(online&&session?.runtime==='ready'?'':' off')} title="服务状态"><i/>{backend}</span>
          {real||chatting?<span className="demo-tag" title={previewBuild?'预览版本 '+previewBuild+' · 与原工作区的数据分开':undefined}>{session?.team?'团队服务':previewBuild?'独立预览':chatting?'管家工作区':'本机运行'}</span>:<button className="demo-tag" title="打开演示指南" onClick={()=>setGuide(true)}>本地演示</button>}
          {session?.team?<a className="demo-tag" href="#/team">{people[actor][1]}</a>:<Identity actor={actor} change={change} buttonRef={identity}/>}
        </div>
      </header>
      <VersionNotice key={session?.uiBuild} running={session?.uiBuild}/>
      {contact&&session&&<main className="main chat-main pr-main" tabIndex={-1}>
        <Suspense fallback={<Loading/>}>
          <PeerConversation key={contact.self+'/'+contact.name} self={contact.self} name={contact.name} peerBinding={contact.peerBinding} sessionRev={session.rev}
            closeLabel={chatting?undefined:'返回上一页'} onClose={closeContact} onUpdate={refreshContacts}/>
        </Suspense>
      </main>}
      <main hidden={!!contact} inert={!!contact} className={chatting?'main chat-main':'main'} key={page+'-'+session?.rev} tabIndex={-1}>
        {!chatting&&!real&&page!=='sales'&&<div className="page-header"><h1>{title}</h1>{active?.data&&actor==='director'&&<button className="btn" onClick={()=>setConfirm(true)} disabled={busy}><RotateCcw size={15}/>重置场景</button>}</div>}
        <Suspense fallback={<Loading/>}>{error?<div role="alert" className="panel no-access"><h2>暂时无法读取</h2><p>{error}</p><button className="btn primary" onClick={()=>{void sync();void load()}}>重新连接</button></div>:
          real?(!session?<Loading/>:<Suspense fallback={<Loading/>}>
            {page==='today'?<Today rev={session.rev} actor={actor} team={session.team||undefined}/>:page==='studio'?<Studio actor={actor} sessionRev={session.rev}/>:page==='team'?<Team team={session.team} actor={actor} sessionRev={session.rev}/>:
             page==='bridge'?<Bridge sessionRev={session.rev} actor={actor}/>:
             page==='companion'?<Companion team={!!session.team} sessionRev={session.rev} actor={actor}/>:
             page==='meeting-desk'?<MeetingDesk actor={actor} sessionRev={session.rev} onDraft={onDraft}/>:
             page==='peers'&&!session.team?<Handoff actor={actor} sessionRev={session.rev} peers/>:
             page==='peers'?<section className="panel"><h1>小组管家</h1><p>请回到本机个人工作区加入小组。</p></section>:
             page==='handoff'?<Handoff actor={actor} sessionRev={session.rev} onDraft={onDraft}/>:
             page==='live'?<Live sessionRev={session.rev} actor={actor}/>:<LiveDesk sessionRev={session.rev} actor={actor}/>}
          </Suspense>):!active?<Loading/>:active.data===null?<Hidden change={change}/>:
            chatting?<Chat home={page==='home'} runtime={session?.runtime} localDesktop={session?.localDesktop} desktopAgent={session?.desktopAgent} team={!!session?.team} data={active.data as ChatView} actor={actor} sessionRev={active.sessionRev} reload={load}/>:
            <Screen key={resets[page]??0} data={active.data} actor={actor} busy={busy} ask={ask} chatHref={chatHref} send={(cmd,done)=>perform(cmd,false,done)} switchActor={change}/>}</Suspense>
        {!real&&!chatting&&<footer className="bottom"><ShieldCheck size={14}/>合成业务数据，未连接真实企业系统<span>·</span>所有操作只在本机演示</footer>}
      </main>
    </div>
    {finding&&session&&!disconnected&&<QuickFind pages={jumps} actor={actor} revision={session.rev} close={closeFind}
      directory={directory} chooseContact={chooseContact}/>}
    {guide&&<Guide close={closeGuide}/>}
    {confirm&&<Confirm title={'重置'+title+'？'} copy="当前场景将恢复为初始样本，其他工作区不受影响。" ok="重置场景" onConfirm={()=>{setConfirm(false);void perform({},true)}} close={()=>setConfirm(false)}/>}
    {toast&&<div role="status" className="toast">{toast}<button onClick={()=>setToast('')} aria-label="关闭消息"><X size={14}/></button></div>}
  </div>
  {disconnected&&<Reconnect retry={sync}/>}</>
}
createRoot(document.getElementById('root')!).render(<App/>)
