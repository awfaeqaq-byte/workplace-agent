import {createContext,useContext,useEffect,useImperativeHandle,useLayoutEffect,useRef,useState,type ReactNode,type RefObject} from 'react'
import {AudioLines,FileAudio,LoaderCircle,MicOff,Radio} from 'lucide-react'
import {Overlay} from './ui.tsx'
import {workspaceOwner} from './workspace-intent.ts'
import type {CaptureControl} from './MeetingCapture.tsx'
import './meeting-leave.css'

type Activity='device'|'requesting'|'room'|'listening'|'speaker'|'dictation'|'file'|'finishing'|'closing'|'summary'|'save'|'import'|'sending'
type Capture=RefObject<CaptureControl|null>
type Action=()=>void
type Visit={go:Action;to?:string;waiting?:boolean;draining?:boolean}
type Guard={
  activities:Map<symbol,Activity>
  capture?:Capture
  stopDictation?:Action
  change:()=>void
  leave:(go:Action,to?:string)=>void
  failed:Action
}
const Boundary=createContext<Guard|undefined>(undefined)

// Only report actual work. An open room, an idle file picker, an unsubmitted
// draft or a different tab listening to the same meeting needs no prompt.
export function useMeetingActivity(kind?:Activity,error?:string){
  const guard=useContext(Boundary)
  useLayoutEffect(()=>{
    if(!guard||!kind)return
    const id=Symbol()
    guard.activities.set(id,kind)
    guard.change()
    return ()=>{guard.activities.delete(id);guard.change()}
  },[guard,kind])
  // Errors are visible in the original view. A failed stop, delivery,
  // import or save must never complete a pending navigation on its own.
  useLayoutEffect(()=>{if(error)guard?.failed()},[guard,error])
}

export function useMeetingControl(capture:Capture){
  const guard=useContext(Boundary)
  useLayoutEffect(()=>{
    if(!guard)return
    guard.capture=capture
    return ()=>{if(guard.capture===capture)guard.capture=undefined}
  },[guard,capture])
}

export function useMeetingExit(stop:Action){
  const guard=useContext(Boundary)
  useLayoutEffect(()=>{
    if(!guard)return
    guard.stopDictation=stop
    return ()=>{if(guard.stopDictation===stop)guard.stopDictation=undefined}
  },[guard,stop])
  return (go:Action)=>guard?guard.leave(go):go()
}

type Nav=EventTarget&{traverseTo?:(key:string)=>{committed:Promise<unknown>}}
type HashVisit=Event&{hashChange:boolean;navigationType:string;destination:{url:string;key?:string}}
export type MeetingLeaveRef=RefObject<((go:Action)=>void)|null>
function indicators(guard:Guard){
  const kinds=new Set(guard.activities.values())
  const closing=kinds.has('closing')||kinds.has('finishing')
  const waiting=closing||kinds.has('save')||kinds.has('import')||kinds.has('sending')
  const file=kinds.has('file')
  const audio=kinds.has('device')||kinds.has('speaker')||kinds.has('dictation')||kinds.has('listening')
  const present=kinds.has('room')||kinds.has('listening')
  const pending=kinds.has('requesting')
  const summary=kinds.has('summary')
  const status=closing?'正在收尾':audio?'正在收音':present?'管家在本机会议室':pending?'等待授权':
    file?'正在转写录音':summary?'正在整理纪要':kinds.has('save')?'正在保存纪要':kinds.has('sending')?'正在确认会议操作':'正在导入原文'
  return {kinds,waiting,closing,file,audio,present,pending,summary,status}
}

export function MeetingLeave({owner,children,inline,leaveRef}:{owner:object;children:ReactNode;inline?:boolean;leaveRef?:MeetingLeaveRef}){
  const [,update]=useState(0)
  const [visit,setVisit]=useState<Visit>()
  const current=useRef<Visit|undefined>(undefined)
  const allowed=useRef<string|true|undefined>(undefined)
  const mounted=useRef(false)
  const [guard]=useState<Guard>(()=>({
    activities:new Map(),
    change:()=>update(n=>n+1),
    failed:()=>{if(current.current?.waiting||current.current?.draining)stay()},
    leave:(go,to)=>{
      if(workspaceOwner()!==owner||!mounted.current||current.current)return
      if(!guard.activities.size){go();return}
      current.current={go,to}
      setVisit(current.current)
    }
  }))
  const {kinds,waiting,closing,file,audio,present,pending,summary,status}=indicators(guard)
  useImperativeHandle(leaveRef,()=>guard.leave,[guard])
  const live=()=>mounted.current&&workspaceOwner()===owner
  function stay(){current.current=undefined;setVisit(undefined)}
  function proceed(target:Visit){
    if(!live()||current.current!==target)return
    stay()
    const previous=location.href
    allowed.current=target.to??true
    try{target.go()}finally{
      // A same-page handoff can decline to navigate. Only the matching
      // hashchange may consume the approval, never a subsequent link.
      allowed.current=target.to??(location.href!==previous?location.href:undefined)
    }
  }
  async function confirm(target:Visit){
    if(!live()||current.current!==target||target.draining||target.waiting)return
    const now=indicators(guard)
    if(now.waiting){
      current.current={...target,waiting:true}
      setVisit(current.current)
      return
    }
    const capture=guard.capture?.current
    if(now.kinds.has('dictation'))guard.stopDictation?.()
    if(capture&&(now.file||now.pending||now.kinds.has('speaker')))capture.cancel()
    else if(capture&&(now.kinds.has('device')||now.present)){
      const work={...target,draining:true}
      current.current=work;setVisit(work)
      let done=false
      try{done=await capture.finish()}catch{/* Keep the meeting visible to resolve a failed stop. */}
      if(!done){if(current.current===work)stay();return}
      return proceed(work)
    }
    proceed(target)
  }
  useEffect(()=>{
    if(visit?.waiting&&!waiting){
      if(kinds.size){current.current={go:visit.go,to:visit.to};setVisit(current.current)}
      else proceed(visit)
    }
  },[visit,waiting,kinds.size])

  useLayoutEffect(()=>{
    mounted.current=true
    // Chat can open a meeting without a route change. Guard leaving the shell
    // as well as replacing an inline task through its parent's close control.
    const page=(u:URL)=>u.hash.replace(/^#\/?/,'').split('?')[0]
    const originPage=inline?page(new URL(location.href)):'meeting-desk'
    function fromMeeting(from:string,to:string){
      const a=new URL(from),b=new URL(to)
      return page(a)===originPage&&page(b)!==originPage&&a.origin===b.origin&&a.pathname===b.pathname&&a.search===b.search
    }
    const nav=(window as Window&{navigation?:Nav}).navigation
    const shouldHold=()=>live()&&guard.activities.size>0
    const before=(event:Event)=>{
      const next=event as HashVisit
      if(!next.cancelable||!next.hashChange||!shouldHold()||!fromMeeting(location.href,next.destination.url))return
      if(allowed.current===true||allowed.current===next.destination.url)return
      const url=new URL(next.destination.url)
      const key=next.navigationType==='traverse'?next.destination.key:undefined
      next.preventDefault()
      guard.leave(()=>{
        if(key&&nav?.traverseTo)void nav.traverseTo(key).committed.catch(()=>{if(live())location.hash=url.hash})
        else location.hash=url.hash
      },url.href)
    }
    // Without the Navigation API, stop ordinary links before adding a
    // history entry. Let the clicked control close its menu as usual.
    const link=(event:MouseEvent)=>{
      if(nav||!shouldHold()||event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.altKey||event.shiftKey)return
      const a=event.target instanceof Element?event.target.closest<HTMLAnchorElement>('a[href]'):undefined
      if(!a||a.target&&a.target!=='_self'||a.hasAttribute('download')||!fromMeeting(location.href,a.href))return
      const url=new URL(a.href)
      event.preventDefault()
      guard.leave(()=>{location.hash=url.hash},url.href)
    }
    // In some engines Window dispatches hashchange listeners in registration
    // order even when this handler requests capture. Restore the active URL
    // during popstate, before the shell reads location.hash and unmounts us.
    let stable=location.href
    const moved=()=>{
      const destination=location.href
      if(allowed.current===true||allowed.current===destination||!shouldHold()||!fromMeeting(stable,destination)){
        stable=destination
        return
      }
      history.replaceState(history.state,'',stable)
      guard.leave(()=>{location.hash=new URL(destination).hash},destination)
    }
    const changed=(event:HashChangeEvent)=>{
      if(allowed.current===event.newURL){allowed.current=undefined;return}
      if(!shouldHold()||location.href!==event.newURL||!fromMeeting(event.oldURL,event.newURL))return
      event.stopImmediatePropagation()
      history.replaceState(history.state,'',event.oldURL)
      const hash=new URL(event.newURL).hash
      guard.leave(()=>{location.hash=hash},event.newURL)
    }
    const unload=(event:BeforeUnloadEvent)=>{
      if(!shouldHold())return
      event.preventDefault();event.returnValue=true
    }
    const revoke=()=>{
      allowed.current=undefined
      current.current=undefined
      guard.capture?.current?.cancel()
      guard.stopDictation?.()
      setVisit(undefined)
    }
    // A contact thread can cover the workspace without changing the URL.
    // Finish active capture through the same confirmation as normal navigation.
    const contact=(event:Event)=>{
      if(!shouldHold()||event.defaultPrevented)return
      event.preventDefault()
      guard.leave((event as CustomEvent<()=>void>).detail)
    }
    window.addEventListener('nexus-before-contact',contact)
    nav?.addEventListener('navigate',before)
    if(!nav)document.addEventListener('click',link,true)
    window.addEventListener('popstate',moved,true)
    window.addEventListener('hashchange',changed,true)
    window.addEventListener('beforeunload',unload)
    window.addEventListener('nexus-session-stale',revoke)
    window.addEventListener('pagehide',revoke)
    return ()=>{
      mounted.current=false;current.current=undefined
      window.removeEventListener('nexus-before-contact',contact)
      nav?.removeEventListener('navigate',before)
      if(!nav)document.removeEventListener('click',link,true)
      window.removeEventListener('popstate',moved,true)
      window.removeEventListener('hashchange',changed,true)
      window.removeEventListener('beforeunload',unload)
      window.removeEventListener('nexus-session-stale',revoke)
      window.removeEventListener('pagehide',revoke)
    }
  },[owner,guard,inline])

  const label=kinds.size?status:''
  useEffect(()=>{
    if(!label)return
    const before=document.title
    const next=label+' · 会议管家'
    document.title=next
    return ()=>{if(document.title===next)document.title=before}
  },[label])

  const locked=visit?.draining||visit?.waiting
  const message=closing?'正在核对本场原文和收尾结果。':
    waiting?'先等本次操作完成。遇到错误会留在此页。'+(audio||present||file?'如收音或转写仍在继续，会再请你确认是否停止。':''):
    file?'离开会取消剩余录音的转写。已完成的段落留在本场，不会自动重新导入。':
    kinds.has('speaker')?'此页麦克风仍在使用。离开会关闭麦克风，管家页继续听会。尚未转写的末句可能丢失。':
    kinds.has('device')?'此页还在收音。切换前会停止采集并处理最后一段。回来后可继续本场，不会自动开麦。':
    present?'离开会让管家退出本机会议室，同时断开本场各路麦克风。收尾后可返回查看本场原话。':
    pending?'离开将取消本次授权请求。返回后需要重新确认。':
    kinds.has('dictation')?'离开会停止浏览器听写，只保留已定稿的句子。':
    !summary?'本次操作已经结束。':''
  return <Boundary.Provider value={guard}>
    {children}
    {visit&&<Overlay title={locked?'正在准备切换':label?status+'，要离开吗？':'切换页面？'} close={stay}>
      <div className="meeting-leave">
        <div className="ml-state" role="status">
          {locked?<LoaderCircle size={21} className="spin"/>:file?<FileAudio size={21}/>:audio||present?<Radio size={21}/>:<AudioLines size={21}/>}
          <div>
            {visit.draining?<p>正在收尾，请等待最后一段转写。留在此页不会重新开麦。</p>:message&&<p>{message}</p>}
            {summary&&<p>离开将停止等待 Codex 整理结果。已经发送的原文无法撤回，当前草稿仍在此标签页。</p>}
          </div>
        </div>
        <div className="actions-row">
          <button className="btn" onClick={stay}>留在此页</button>
          {!locked&&<button className="btn primary" onClick={()=>void confirm(visit)}>
            {waiting?'完成后切换':file?'取消转写并离开':audio||present?<><MicOff size={15}/>停止并离开</>:
              pending?'取消请求并离开':summary?'停止等待并离开':'继续切换'}
          </button>}
        </div>
      </div>
    </Overlay>}
  </Boundary.Provider>
}
