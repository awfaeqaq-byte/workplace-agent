import {workspaceFetch} from './workspace-intent.ts'
import {privateWebInput,meetingBoundary} from '../shared/web-intent.ts'
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode, type Ref } from 'react'
import {
  ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Check, ChevronRight, CircleAlert, CornerDownLeft,
  Download, FileText, FolderOpen, Globe2, Hand, History, Keyboard, ListChecks, LoaderCircle,
  Maximize2, Minimize2, Monitor, RefreshCw, ShieldCheck, Square, Terminal, Trash2, Upload, X,
} from 'lucide-react'
import { fileName, textFile, type HumanInput, type WorkspaceState } from '../shared/workspace.ts'
import { Confirm } from './ui.tsx'
import {ComputerFiles,type FileDraft} from './ComputerFiles.tsx'
import {ComputerForm} from './ComputerForm.tsx'
import type {ComputerState} from '../shared/computer.ts'
import './workspace.css'

// One lease per tab. Both views use the same identity when switching routes.
export const workspaceClient=crypto.randomUUID()
export type WorkspaceTask={
  state?:WorkspaceState; busy:boolean; offline:boolean; submit:(goal:string)=>Promise<boolean>
}
export type WorkspaceHandle={stop:()=>Promise<void>;showWeb:()=>void}
type Props = {
  ref?:Ref<WorkspaceHandle>
  openLocal?:()=>void
  onUnavailable?:()=>void
  onOffline?:(offline:boolean)=>void
  sessionRev:number; client:string; onClose?:()=>void; onStop?:()=>void; onChange?:(state:WorkspaceState)=>void
  taskPanel?:(task:WorkspaceTask)=>ReactNode
}
type Request = (route:string,body?:object,signal?:AbortSignal)=>Promise<Response>
type Input = (input:HumanInput,frame?:string)=>Promise<boolean>
type Control = 'take'|'release'|'stop'|'close'
const panels = [
  ['web','浏览器',Globe2],['form','表单',FileText],['files','文件',FolderOpen],['terminal','终端',Terminal],['steps','过程',ListChecks],
] as const
type Panel=typeof panels[number][0]
const owns=(s:WorkspaceState)=>s.owner==='human' && s.mine
const message=(e:unknown)=>e instanceof TypeError?'暂时连不上工作区，请稍后重试。':
  e instanceof DOMException&&e.name==='TimeoutError'?'等待工作区响应超时，请重新核对状态。':e instanceof Error?e.message:'操作未完成。'
const bytes=(n:number)=>n<1024?n+' B':n<1048576?+(n/1024).toFixed(1)+' KB':+(n/1048576).toFixed(1)+' MB'
const equalScope=(a:WorkspaceState|undefined,b:WorkspaceState)=>a?.id===b.id && a.epoch===b.epoch

// Adapted from Orca 315b321, mapRemoteBrowserClientPoint and getWheelScrollDeltaY.
// Copyright (c) 2026 Lovecast Inc. MIT, see server/upstream/orca/LICENSE.
// Map the actual rendered frame, never its padded container or the monitor's DPR.
function point(el:HTMLCanvasElement,e:{clientX:number;clientY:number},viewport:WorkspaceState){
  const box=el.getBoundingClientRect()
  if(!box.width || !box.height || !viewport.width || !viewport.height)return null
  const x=Math.round((e.clientX-box.left)/box.width*viewport.width)
  const y=Math.round((e.clientY-box.top)/box.height*viewport.height)
  return {x:Math.max(0,Math.min(viewport.width-1,x)),y:Math.max(0,Math.min(viewport.height-1,y))}
}
function wheelPixels(e:WheelEvent,height:number){
  return e.deltaY*(e.deltaMode===WheelEvent.DOM_DELTA_LINE?16:e.deltaMode===WheelEvent.DOM_DELTA_PAGE?height:1)
}
function Spinner({text}:{text:string}){
  return <div className="ws-empty" role="status"><LoaderCircle size={21} className="spin"/>{text}</div>
}

export function Workspace(props:Props){
  return <Session key={props.sessionRev+'-'+props.client} {...props}/>
}
// Inspecting the steps or folding the pane can unmount the viewer. Keep
// unsent edits only in this session, scoped to one handover and one page.
function useWebDraft(s?:ComputerState){
  const [address,setAddress]=useState<string>()
  const [typing,setTyping]=useState('')
  const typedOn=useRef<string|undefined>(undefined)
  useLayoutEffect(()=>{
    setAddress(undefined)
    setTyping('')
    typedOn.current=undefined
  },[s?.id,s?.epoch,s?.state,s?.owner,s?.mine,s?.activeTab,s?.tabs?.length,s?.url,s?.fileOnly])
  return {address,setAddress,typing,setTyping,typedOn}
}
function Session({sessionRev,client,openLocal,onClose,onStop,onChange,onUnavailable,onOffline,ref,taskPanel}:Props){
  const [s,setState]=useState<ComputerState>()
  const webDraft=useWebDraft(s)
  const [panel,setPanel]=useState<Panel>('web')
  // The editor unmounts on panel changes. Keep only unsaved text and its
  // original snapshot here. Ownership, dialogs and operations never resume.
  const [fileDraft,setFileDraft]=useState<FileDraft>()
  const [full,setFull]=useState(false)
  const [visible,setVisible]=useState(true)
  const [error,setError]=useState('')
  const [offline,setOffline]=useState(false)
  // An identical snapshot after a failed poll is still a reconnection. The
  // hidden pane and the chat composer must stop and resume at the same time.
  useLayoutEffect(()=>{onOffline?.(offline)},[offline,onOffline])
  const [confirm,setConfirm]=useState<'take'|'close'>()
  const [busy,setBusy]=useState('')
  const [frames,setFrames]=useState(()=>new AbortController())
  const host=useRef<HTMLElement>(null)
  const state=useRef<WorkspaceState|undefined>(undefined)
  const change=useRef(onChange)
  change.current=onChange
  const invalidate=useRef(onUnavailable)
  invalidate.current=onUnavailable
  const lifetime=useRef(new AbortController())
  const serial=useRef(0)
  const loading=useRef(false)
  const locked=useRef(false)
  const sending=useRef(false)
  const queue=useRef(Promise.resolve())
  const inputConflict=useRef<string|undefined>(undefined)
  const clientRequest:Request=useCallback(async(path,body,signal)=>{
    const response=await workspaceFetch('/v1/workspace/'+path,{
      method:body===undefined?'GET':'POST',body:body===undefined?undefined:JSON.stringify(body),cache:'no-store',
      signal:signal?AbortSignal.any([lifetime.current.signal,signal]):lifetime.current.signal,
      headers:{'x-session-revision':String(sessionRev),'x-workspace-client':client,
        ...(body===undefined?{}:{'content-type':'application/json'})},
    })
    if(!response.ok){
      const data=await response.json().catch(()=>({}))
      throw Object.assign(new Error(data.message||'工作区暂时不可用。'),{status:response.status})
    }
    return response
  },[sessionRev,client])
  const update=useCallback(async(route:string,body?:object)=>{
    const token=++serial.current
    const result=await clientRequest(route,body,route==='state'||route==='start'?AbortSignal.timeout(12_000):undefined)
    const next:ComputerState=await result.json()
    if(token!==serial.current||lifetime.current.signal.aborted)return false
    const old=state.current
    if(!equalScope(old,next))setConfirm(undefined)
    if(old?.id!==next.id||!next.persistent||next.state==='closed'||next.state==='error')setFileDraft(undefined)
    state.current=next
    if(!old||JSON.stringify(old)!==JSON.stringify(next)){
      setState(next)
      change.current?.(next)
    }
    setOffline(false)
    return true
  },[clientRequest])
  const refresh=useCallback(async()=>{
    if(loading.current||locked.current||sending.current||!state.current)return
    loading.current=true
    const token=serial.current+1
    try{await update('state')}
    catch(e){
      if(token!==serial.current||lifetime.current.signal.aborted)return
      if(e instanceof Error&&'status' in e&&[401,403,404,409].includes(Number(e.status))){
        state.current=undefined
        invalidate.current?.()
        setOffline(false)
        setState(undefined)
        setFileDraft(undefined)
        setConfirm(undefined)
        setError(message(e))
      }else setOffline(true)
    }
    finally{loading.current=false}
  },[update])
  const mutate=useCallback(async(route:string,body:object,title:string)=>{
    if(locked.current)return false
    locked.current=true
    setBusy(title)
    setError('')
    try{return await update(route,body)}
    catch(e){
      if(!lifetime.current.signal.aborted){
        setError(message(e))
        if(route==='start'){invalidate.current?.();setOffline(false)}
        else if(!(e instanceof Error&&'status' in e&&[400,422].includes(Number(e.status))))setOffline(true)
      }
      return false
    }finally{
      locked.current=false
      setBusy('')
    }
  },[update])
  const start=()=>void mutate('start',{},'start')
  useEffect(()=>{
    lifetime.current=new AbortController()
    start()
    const check=()=>setVisible(!document.hidden&&!!host.current?.getClientRects().length)
    const observer=new ResizeObserver(check)
    observer.observe(host.current!)
    document.addEventListener('visibilitychange',check)
    check()
    return ()=>{
      serial.current++
      lifetime.current.abort()
      observer.disconnect()
      document.removeEventListener('visibilitychange',check)
    }
  },[])
  useEffect(()=>{
    if(!s||s.state==='closed')return
    void refresh()
    const id=setInterval(()=>void refresh(),!visible?2500:s.running||s.state==='starting'?620:1250)
    return ()=>clearInterval(id)
  },[s?.id,s?.running,s?.state,visible,refresh])
  useEffect(()=>{
    if(!full)return
    const esc=(e:globalThis.KeyboardEvent)=>{if(e.key==='Escape'&&!document.querySelector('dialog[open]'))setFull(false)}
    window.addEventListener('keydown',esc)
    return ()=>window.removeEventListener('keydown',esc)
  },[full])
  const input:Input=useCallback((input,frame)=>{
    const scope=state.current
    if(!scope||!owns(scope)||locked.current)return Promise.resolve(false)
    if(input.type==='navigate'&&privateWebInput(input.url)||input.type==='text'&&privateWebInput(input.text)){
      setError(meetingBoundary)
      return Promise.resolve(false)
    }
    const run=queue.current.then(async()=>{
      const active=state.current
      if(!active||!equalScope(active,scope)||!owns(active)||locked.current||lifetime.current.signal.aborted)return false
      if(active.activeTab!==scope.activeTab||active.url!==scope.url||active.tabs.length!==scope.tabs.length)return false
      sending.current=true
      try{
        const ok=await update('input',{id:scope.id,epoch:scope.epoch,input,frame})
        // A hover is not a deliberate retry. Clear only the warning from
        // the previous rejected input once the user acts successfully.
        const previous=inputConflict.current
        if(ok&&previous&&input.type!=='move'){
          inputConflict.current=undefined
          setError(old=>old===previous?'':old)
        }
        return ok
      }
      catch(e){
        if(!lifetime.current.signal.aborted){
          const conflict=e instanceof Error&&'status' in e&&e.status===409
          if(!conflict||input.type!=='move'){
            const reason=message(e)
            inputConflict.current=conflict?reason:undefined
            setError(reason)
          }
          sending.current=false
          await refresh()
        }
        return false
      }finally{sending.current=false}
    })
    queue.current=run.then(()=>{})
    return run
  },[update,refresh])
  const control=async(op:Control)=>{
    if(!s||locked.current)return
    // Invalidate the pending JPEG before the server changes its epoch or
    // destroys the workspace. Do not wait for the next React render to abort.
    frames.abort()
    setConfirm(undefined)
    try{
      if(await mutate('control',{id:s.id,epoch:s.epoch,op},op)){
        if(op==='stop')onStop?.()
        if(op==='close'){setPanel('web');setFull(false)}
      }else await refresh()
    }finally{
      if(!lifetime.current.signal.aborted)setFrames(new AbortController())
    }
  }
  useImperativeHandle(ref,()=>({stop:()=>control('stop'),showWeb:()=>setPanel('web')}))
  const ready=s&&s.state!=='starting'&&s.state!=='closed'
  const broken=s?.state==='error'
  const mine=s&&owns(s)
  const enabled=!!mine&&!busy&&!offline&&!broken
  const paused=s?.owner==='human'
  const hide=()=>{setFull(false);onClose?.()}
  const browserOnly=s?.isolation.startsWith('本机临时浏览器')
  // Submit through the same lock and revision checks as human controls.
  const submit=async(goal:string)=>{
    if(!s||s.state!=='idle'||s.running||s.owner!=='agent'||offline)return false
    const accepted=await mutate('task',{id:s.id,epoch:s.epoch,goal},'task')
    if(accepted)setPanel('web')
    else void refresh()
    return accepted
  }
  const current=panel==='steps'?'执行过程':panel==='terminal'?'终端':panel==='files'?'文件':panel==='form'?'表单操作':'浏览器'
  const closeText=s?.persistent?'关闭临时桌面':'销毁工作区'
  return <>
    {taskPanel?.({state:s,busy:!!busy,offline,submit})}
    <aside className={'ws'+(full?' ws-full':'')} ref={host} aria-label="实时工作区">
    <div className="ws-head">
      {onClose&&<button className="icon ws-back" onClick={hide} aria-label="返回对话" title="返回对话"><ArrowLeft size={18}/></button>}
      <h2><Monitor size={17}/>{openLocal?'网页工作区':'工作区'}</h2>
      {ready&&<span className={'ws-owner'+(mine?' human':'')}><i/>{s.state==='error'?'暂不可用':mine?'你已接管':paused?'其他窗口接管中':'管家控制'}</span>}
      <div className="ws-space"/>
      {openLocal&&<button className="icon" onClick={openLocal} aria-label="切换到云电脑" title="在云电脑里处理文件、运行 Python 或打开专属浏览器"><Terminal size={16}/></button>}
      {ready&&<button className="icon ws-destroy" onClick={()=>setConfirm('close')} disabled={!!busy} aria-label={closeText} title={closeText}><Trash2 size={15}/></button>}
      <button className="icon" aria-label={full?'退出全屏':'全屏查看'} title={full?'退出全屏':'全屏查看'} onClick={()=>setFull(!full)}>
        {full?<Minimize2 size={16}/>:<Maximize2 size={16}/>}
      </button>
      {onClose&&<button className="icon ws-fold" onClick={hide} aria-label="收起工作区" title="收起工作区，保留现场"><X size={18}/></button>}
    </div>
    {s&&s.state!=='closed'&&<div className="ws-status">
      <button className="ws-now" title={s.status} onClick={()=>setPanel('steps')}>
        {s.running?<LoaderCircle className="spin" size={15}/>:s.state==='error'?<CircleAlert size={15}/>:<History size={15}/>}
        <span role="status">{s.status||'等待任务'}</span><ChevronRight size={14}/>
      </button>
      {s.running&&<button className="btn ws-stop" disabled={!!busy} onClick={()=>void control('stop')}><Square size={10} fill="currentColor"/>停止</button>}
      {ready&&s.state!=='error'&&<button className={'btn ws-control'+(mine?'':' primary')} disabled={!!busy||offline}
        onClick={()=>mine?void control('release'):paused?setConfirm('take'):void control('take')}>
        {busy==='take'||busy==='release'?<LoaderCircle className="spin" size={15}/>:mine?<Check size={15}/>:<Hand size={15}/>}
        {mine?'交还管家':'接管'}
      </button>}
    </div>}
    {(error||offline)&&<div className="ws-notice" role="alert">
      <CircleAlert size={16}/><span>{error||'工作区状态更新失败，正在重连。'}</span>
      {s&&<button className="icon" aria-label="重新读取工作区" onClick={()=>{setError('');void refresh()}}><RefreshCw size={14}/></button>}
      {error&&<button className="icon" onClick={()=>setError('')} aria-label="关闭工作区提示"><X size={15}/></button>}
    </div>}
    {!s||s.state==='closed'||s.state==='starting'?
      busy==='start'||s?.state==='starting'?<Spinner text="正在准备独立工作区…"/>:
      <div className="ws-empty"><Monitor size={28}/><strong>{s?.persistent?'已关闭桌面，本岗位文件仍可恢复':s?'工作区已销毁':'工作区尚未启动'}</strong>
        <button className="btn primary" onClick={start}>启动工作区</button>
      </div>:
      <>
        <nav className="ws-nav" aria-label="切换工作区视图">
          {panels.filter(([id])=>id==='form'?!!s.form:!browserOnly||id==='web'||id==='steps').map(([id,label,Icon])=><button key={id} aria-label={label} aria-pressed={panel===id} onClick={()=>setPanel(id)}>
            <Icon size={16}/>{label}{id==='files'&&s.files.length>0&&<small>{s.files.length}</small>}
            {id==='steps'&&s.steps.length>0&&<small>{s.steps.length}</small>}
          </button>)}
        </nav>
        <section className="ws-body" key={s.id+'-'+(panel==='files'&&s.persistent?'files':s.epoch)+'-'+broken} aria-label={current}>
          {panel==='form'&&s.form&&!broken&&<ComputerForm sessionRev={sessionRev} form={s.form} idle={s.state==='idle'&&!busy&&!offline} human={!!paused}
            run={body=>mutate('form',{id:s.id,epoch:s.epoch,...body},'form')}/>}
          {(panel==='web'||panel==='form')&&s.fileOnly?<div className="ws-empty"><FolderOpen size={24}/><strong>浏览器暂不可用</strong>
            <p>请检查运行 Nexus 的电脑能否打开 Chrome 或 Chromium。确认后关闭临时桌面，再点「启动工作区」。</p>
            <p>本岗位文件和受限终端仍可使用。</p>
            <div className="actions-row"><button className="btn" onClick={()=>setPanel('files')}>打开文件</button>
              <button className="btn" disabled={!!busy||offline||s.running||paused} onClick={()=>setConfirm('close')}>关闭桌面</button>
            </div></div>:
            (panel==='web'||panel==='form')&&broken?<div className="ws-empty"><CircleAlert size={24}/><strong>工作区暂不可用</strong><p>{s.status}</p>
            <button className="btn" disabled={!!busy} onClick={()=>setConfirm('close')}>销毁当前环境</button></div>:
            panel==='web'||panel==='form'?<Viewer s={s} draft={webDraft} visible={visible} request={clientRequest} enabled={enabled} input={input} frames={frames.signal}/>:
            panel==='files'&&s.persistent?<ComputerFiles s={s} request={clientRequest} enabled={enabled} ready={!busy&&!offline&&!broken}
              draft={fileDraft} setDraft={setFileDraft}
              error={setError} apply={async(route,body)=>{
                const ok=await mutate(route,{id:s.id,epoch:s.epoch,...body},route)
                if(ok&&route==='work')setPanel('steps')
                return ok
              }}/>:
            panel==='files'?<Files s={s} request={clientRequest} enabled={enabled} error={setError}
              upload={(name,base64)=>mutate('upload',{id:s.id,epoch:s.epoch,name,base64},'upload')}/>:
              panel==='terminal'?<ConsoleView s={s} enabled={enabled}
                run={command=>mutate('command',{id:s.id,epoch:s.epoch,command},'command')}/>:
                <Steps s={s}/>}
        </section>
        <div className="ws-footer" title={s.isolation}><ShieldCheck size={14}/><span>{s.isolation}</span></div>
      </>}
    {confirm&&<Confirm title={confirm==='take'?'在这里接管？':s?.persistent?'关闭临时桌面？':'销毁当前工作区？'}
      copy={confirm==='take'?'另一个窗口正在操作。接管后，那个窗口将无法继续输入。':s?.persistent
        ?'将停止当前任务，清除浏览器、终端现场和未保存的编辑。已保存的工作文件与最近的操作类型会保留。需要删除文件，请先在文件页接管并删除。':browserOnly
        ?'当前浏览器和本次核阅记录将被清除。':'当前浏览器和工作文件将被清除。需要保留的文件请先下载。若想稍后继续，可直接收起面板。'}
      ok={confirm==='take'?'在这里接管':s?.persistent?'确认关闭':'确认销毁'} close={()=>setConfirm(undefined)} onConfirm={()=>void control(confirm)}/>}
  </aside></>
}

const keys=new Set(['Enter','Tab','Escape','Backspace','Delete','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','PageUp','PageDown','Home','End'])
type PointerStart={x:number;y:number;id:number;touch:boolean;frame?:string}
function Viewer({s,draft,enabled,input,request,visible,frames}:{
  draft:ReturnType<typeof useWebDraft>
  s:WorkspaceState;enabled:boolean;input:Input;request:Request;visible:boolean;frames:AbortSignal
}){
  const frame=useRef<HTMLCanvasElement>(null)
  const viewed=useRef<string|undefined>(undefined)
  const down=useRef<PointerStart|undefined>(undefined)
  const {address,setAddress,typing,setTyping,typedOn}=draft
  const [frameStatus,setFrameStatus]=useState<'loading'|'ready'|'error'>('loading')
  const [sending,setSending]=useState(false)
  const [zoom,setZoom]=useState(false)
  const hover=useRef<number|undefined>(undefined)
  const mine=owns(s)
  const allow=enabled&&frameStatus==='ready'
  const geometry=useRef(s)
  geometry.current=s
  useEffect(()=>{
    setFrameStatus('loading')
    down.current=undefined
    if(!visible||frames.aborted)return
    const c=new AbortController()
    const signal=AbortSignal.any([c.signal,frames])
    let timer:number
    async function poll(){
      if(signal.aborted)return
      let delay=mine?205:260
      try{
        const response=await request('frame?id='+encodeURIComponent(s.id),undefined,AbortSignal.any([signal,AbortSignal.timeout(8000)]))
        const bitmap=await createImageBitmap(await response.blob())
        try{
          const el=frame.current
          if(signal.aborted||!el)return
          if(el.width!==bitmap.width)el.width=bitmap.width
          if(el.height!==bitmap.height)el.height=bitmap.height
          const ctx=el.getContext('2d',{alpha:false})!
          ctx.drawImage(bitmap,0,0)
          // Keep the receipt of the pixels actually drawn. A later poll,
          // pointer-up or queued request must not relabel an old gesture.
          viewed.current=response.headers.get('x-nexus-frame')??undefined
          // The box belongs to this exact frame and lease. It is supplied by
          // the browser from the inspected DOM element before a click or fill.
          const bounds=response.headers.get('x-nexus-target')?.split(',').map(Number)
          if(!mine&&bounds?.length===4&&bounds.every(Number.isFinite)){
            const [x,y,w,h]=bounds
            ctx.save()
            ctx.beginPath()
            ctx.roundRect(x-5,y-5,w+10,h+10,7)
            ctx.fillStyle='rgba(0,110,88,.09)'
            ctx.fill()
            ctx.lineWidth=6
            ctx.strokeStyle='#fff'
            ctx.stroke()
            ctx.lineWidth=3
            ctx.strokeStyle='#007961'
            ctx.stroke()
            ctx.translate(x+w/2,y+h/2)
            ctx.beginPath()
            for(const [dx,dy] of [[0,0],[4,27],[10,20],[16,31],[22,28],[15,17],[25,16]])ctx.lineTo(dx,dy)
            ctx.closePath()
            ctx.strokeStyle='#fff'
            ctx.stroke()
            ctx.fillStyle='#005a49'
            ctx.fill()
            ctx.restore()
          }
          setFrameStatus('ready')
        }finally{bitmap.close()}
      }catch{
        if(signal.aborted)return
        setFrameStatus('error')
        delay=1450
      }
      if(!signal.aborted)timer=window.setTimeout(poll,delay)
    }
    void poll()
    return ()=>{c.abort();clearTimeout(timer);clearTimeout(hover.current)}
  },[request,s.id,s.activeTab,s.url,visible,mine,frames])
  useEffect(()=>{
    const el=frame.current
    if(!allow||!el)return
    let timer:number|undefined,delta=0
    const wheel=(e:WheelEvent)=>{
      if(e.ctrlKey||e.metaKey||e.altKey)return
      const p=point(el,e,geometry.current)
      if(!p)return
      e.preventDefault()
      delta+=wheelPixels(e,geometry.current.height)
      if(timer!==undefined)return
      const code=viewed.current
      timer=window.setTimeout(()=>{
        const deltaY=Math.round(Math.max(-1000,Math.min(1000,delta)))
        if(deltaY)void input({type:'wheel',...p,deltaY},code)
        delta=0
        timer=undefined
      },75)
    }
    el.addEventListener('wheel',wheel,{passive:false})
    return ()=>{el.removeEventListener('wheel',wheel);clearTimeout(timer)}
  },[allow,input,s.activeTab,s.url])
  function pointerDown(e:PointerEvent<HTMLCanvasElement>){
    if(!allow||e.button!==0||!e.isPrimary)return
    const p=point(e.currentTarget,e,s)
    if(!p)return
    clearTimeout(hover.current)
    down.current={...p,id:e.pointerId,touch:e.pointerType==='touch',frame:viewed.current}
    e.currentTarget.setPointerCapture(e.pointerId)
    e.currentTarget.focus({preventScroll:true})
  }
  function pointerMove(e:PointerEvent<HTMLCanvasElement>){
    if(!allow||down.current||e.pointerType!=='mouse')return
    const p=point(e.currentTarget,e,s)
    clearTimeout(hover.current)
    const code=viewed.current
    if(p)hover.current=window.setTimeout(()=>void input({type:'move',...p},code),140)
  }
  function pointerUp(e:PointerEvent<HTMLCanvasElement>){
    const origin=down.current
    down.current=undefined
    const p=point(e.currentTarget,e,s)
    if(!allow||!origin||origin.id!==e.pointerId||!p)return
    const {x,y,touch}=origin
    const threshold=(touch?8:4)*s.width/e.currentTarget.getBoundingClientRect().width
    if(Math.hypot(p.x-x,p.y-y)<threshold)void input({type:'click',x,y},origin.frame)
    else if(touch&&Math.abs(y-p.y)>Math.abs(x-p.x))void input({type:'wheel',x,y,deltaY:Math.max(-1000,Math.min(1000,y-p.y))},origin.frame)
    else void input({type:'drag',x,y,toX:p.x,toY:p.y},origin.frame)
  }
  function keyDown(e:KeyboardEvent<HTMLCanvasElement>){
    if(!allow||e.nativeEvent.isComposing||e.metaKey||e.altKey)return
    let action:HumanInput
    if(e.ctrlKey&&e.key.toLowerCase()==='a')action={type:'key',key:'Control+A'}
    else if(e.ctrlKey||e.key==='Tab')return
    else if(keys.has(e.key))action={type:'key',key:e.key}
    else if(e.key.length===1)action={type:'text',text:e.key}
    else return
    e.preventDefault()
    if(e.key==='Escape')e.stopPropagation()
    void input(action,viewed.current)
  }
  async function type(){
    if(!typing||!enabled||sending)return
    setSending(true)
    const code=typedOn.current??viewed.current
    if(await input({type:'text',text:typing},code))setTyping(old=>old===typing?'':old)
    if(typedOn.current===code)typedOn.current=undefined
    setSending(false)
  }
  function key(key:string){
    void input({type:'key',key},viewed.current)
  }
  return <div className="ws-viewer">
    {s.tabs.length>1&&<div className="ws-tabs">
      {s.tabs.map((t,i)=><div className={i===s.activeTab?'active':''} key={i}>
        <button className="ws-site" disabled={!enabled} title={t.url} aria-pressed={s.activeTab===i}
          onClick={()=>void input({type:'tab',index:i},allow?viewed.current:undefined)}>{t.title||t.url||'新标签'}</button>
        {mine&&<button className="icon" disabled={!enabled} aria-label={'关闭标签 '+(i+1)} title="关闭标签"
          onClick={()=>void input({type:'closeTab',index:i},allow?viewed.current:undefined)}><X size={13}/></button>}
      </div>)}
    </div>}
    <form className="ws-address" onSubmit={e=>{
      e.preventDefault()
      const dest=(address??s.url).trim()
      if(!enabled||!dest)return
      void input({type:'navigate',url:/^https?:\/\//i.test(dest)?dest:'https://'+dest}).then(ok=>{if(ok)setAddress(undefined)})
    }}>
      <button type="button" className="icon" aria-label="后退" title="后退" disabled={!enabled} onClick={()=>void input({type:'back'})}><ArrowLeft size={16}/></button>
      <button type="button" className="icon" aria-label="前进" title="前进" disabled={!enabled} onClick={()=>void input({type:'forward'})}><ArrowRight size={16}/></button>
      <button type="button" className="icon" aria-label="刷新网页" title="刷新网页" disabled={!enabled} onClick={()=>void input({type:'reload'})}><RefreshCw size={14}/></button>
      <label className="ws-location">
        <Globe2 size={14}/>
        <input aria-label="网页地址" inputMode="url" autoComplete="off" spellCheck={false} placeholder={mine?'输入网址':'等待打开网页'}
          readOnly={!enabled} value={address??(s.url==='about:blank'?'':s.url)} title={s.title||s.url}
          onFocus={e=>e.currentTarget.select()} onChange={e=>setAddress(e.target.value)}
          onKeyDown={e=>{if(e.key==='Escape')setAddress(undefined)}}/>
      </label>
      {mine&&<button type="submit" className="icon" aria-label="打开网址" title="打开网址" disabled={!enabled||!address?.trim()}><ArrowRight size={16}/></button>}
      <button type="button" className="ws-zoom" title={zoom?'适应面板':'按网页实际大小查看'} aria-pressed={zoom} onClick={()=>setZoom(!zoom)}>{zoom?'适应':'1:1'}</button>
    </form>
    <div className={'ws-screen'+(zoom?' natural':'')+(allow?' interactive':'')}>
      <canvas ref={frame} style={zoom?{width:s.width,height:s.height}:undefined}
        aria-label={'实时浏览器画面'+(s.title?' · '+s.title:'')} tabIndex={allow?0:-1}
        onKeyDown={keyDown} onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerUp}
        onPointerCancel={()=>{down.current=undefined}} onPointerLeave={()=>clearTimeout(hover.current)}
        onContextMenu={e=>e.preventDefault()}/>
      {frameStatus!=='ready'&&<div className="ws-glass">
        {frameStatus==='loading'?<Spinner text="正在连接浏览器…"/>:<div className="ws-empty"><RefreshCw size={20}/>画面暂时中断，正在重连…</div>}
      </div>}
    </div>
    {mine?<div className="ws-entry">
      <form onSubmit={e=>{e.preventDefault();void type()}}>
        <label><Keyboard size={16}/><input aria-label="网页输入文字" value={typing} placeholder="先点网页输入框，再在这里打字"
          autoComplete="off" maxLength={1600} onChange={e=>{
            if(!typing||!e.target.value)typedOn.current=viewed.current
            setTyping(e.target.value)
          }}/></label>
        <button className="btn primary" type="submit" disabled={!allow||!typing||sending}>输入</button>
        <button className="btn" type="button" title="向网页发送回车" disabled={!allow} onClick={()=>key('Enter')}><CornerDownLeft size={15}/>回车</button>
      </form>
      <div className="ws-keys">
        <button disabled={!allow} onClick={()=>key('Tab')}>Tab</button>
        <button disabled={!allow} onClick={()=>key('Backspace')}>退格</button>
        <button disabled={!allow} onClick={()=>key('Control+A')}>全选</button>
        <button disabled={!allow} onClick={()=>key('Escape')}>Esc</button>
        <div className="ws-space"/>
        <button disabled={!allow} onClick={()=>key('PageUp')} aria-label="上翻页" title="上翻页"><ArrowUp size={14}/></button>
        <button disabled={!allow} onClick={()=>key('PageDown')} aria-label="下翻页" title="下翻页"><ArrowDown size={14}/></button>
      </div>
    </div>:<p className="ws-note">{s.owner==='human'?'其他窗口正在操作。接管后可在这里继续。':'当前为实时预览。接管后可点击网页、滚动和输入。'}</p>}
  </div>
}

const maxUpload=400*1024
function Files({s,request,enabled,upload,error}:{
  s:WorkspaceState;request:Request;enabled:boolean;upload:(name:string,base64:string)=>Promise<boolean>;error:(reason:string)=>void
}){
  const file=useRef<HTMLInputElement>(null)
  const [reading,setReading]=useState(false)
  const blocked=reading||s.state==='error'
  const [preview,setPreview]=useState<{name:string;text:string;size:number}>()
  const abort=useRef(new AbortController())
  useEffect(()=>()=>abort.current.abort(),[])
  async function get(name:string,download=false){
    if(reading)return
    setReading(true)
    error('')
    try{
      const params=new URLSearchParams({id:s.id,name})
      const response=await request('file?'+params,undefined,abort.current.signal)
      const blob=await response.blob()
      if(abort.current.signal.aborted)return
      if(download){
        const a=document.createElement('a')
        a.download=name
        a.href=URL.createObjectURL(blob)
        a.click()
        window.setTimeout(()=>URL.revokeObjectURL(a.href),2000)
      }else{
        setPreview({name,text:await blob.slice(0,maxUpload).text(),size:blob.size})
      }
    }catch(e){if(!abort.current.signal.aborted)error(message(e))}
    finally{setReading(false)}
  }
  function add(f?:File){
    if(!enabled||!f)return
    if(!fileName(f.name)||!textFile.test(f.name))
      return error('请使用单个简短文件名，避开系统保留名和开头的连字符。支持 TXT、MD、CSV、TSV、JSON 和 LOG。')
    if(!f.size||f.size>maxUpload)return error('请选取非空且不超过 400 KB 的文本文件。')
    if(s.files.some(row=>row.name.toLowerCase()===f.name.toLowerCase()))return error('工作区已有同名文件。请先改名再导入。')
    const reader=new FileReader()
    reader.onload=()=>{
      if(!abort.current.signal.aborted)void upload(f.name,String(reader.result).split(',')[1]??'')
    }
    reader.onerror=()=>error('无法读取这个文件，请重新选择。')
    reader.readAsDataURL(f)
  }
  if(preview)return <div className="ws-files">
    <div className="ws-filehead">
      <button className="icon" onClick={()=>setPreview(undefined)} aria-label="返回文件列表" title="返回文件列表"><ArrowLeft size={17}/></button>
      <strong title={preview.name}>{preview.name}</strong>
      <button className="btn" onClick={()=>void get(preview.name,true)} disabled={reading}><Download size={15}/>下载</button>
    </div>
    <p className="ws-note">{bytes(preview.size)} · {preview.size>maxUpload?'仅预览前 400 KB':'只读快照'}</p>
    <pre className="ws-preview">{preview.text||'文件内容为空'}</pre>
  </div>
  return <div className="ws-files">
    <div className="ws-filehead">
      <strong>工作文件</strong>
      <input type="file" ref={file} hidden accept=".txt,.md,.json,.csv,.tsv,.log" onChange={e=>{add(e.target.files?.[0]);e.target.value=''}}/>
      <button className="btn" disabled={!enabled} onClick={()=>file.current?.click()}><Upload size={14}/>导入文件</button>
    </div>
    <p className="ws-note">{s.state==='error'?'连接中断，目前只能查看断开前的文件列表。':
      <>{!owns(s)&&'接管后可导入。'}支持 TXT、MD、CSV、TSV、JSON 和 LOG，每个文件最多 400 KB。</>}</p>
    {s.files.length?<div className="ws-filelist">{s.files.map(f=><div key={f.name}>
      <button title={f.name} disabled={blocked} onClick={()=>void get(f.name,!/\.(?:txt|md|json|csv|tsv|log)$/i.test(f.name))}>
        <FileText size={17}/><span>{f.name}</span><small>{bytes(f.size)}</small>
      </button>
      <button className="icon" disabled={blocked} onClick={()=>void get(f.name,true)} aria-label={'下载 '+f.name} title="下载文件"><Download size={16}/></button>
    </div>)}</div>:<div className="ws-empty"><FolderOpen size={31}/><strong>还没有文件</strong>管家生成的文件会出现在这里。</div>}
  </div>
}
function ConsoleView({s,enabled,run}:{s:WorkspaceState;enabled:boolean;run:(command:string)=>Promise<boolean>}){
  const [command,setCommand]=useState('')
  const log=useRef<HTMLPreElement>(null)
  const pinned=useRef(true)
  useEffect(()=>{if(log.current&&pinned.current)log.current.scrollTop=log.current.scrollHeight},[s.terminal])
  const submit=async()=>{
    if(!enabled||!command.trim())return
    pinned.current=true
    if(await run(command.trim()))setCommand(old=>old===command?'':old)
  }
  return <div className="ws-console">
    <pre ref={log} aria-label="终端输出" onScroll={e=>{
      const el=e.currentTarget
      pinned.current=el.scrollHeight-el.scrollTop-el.clientHeight<48
    }}>{s.terminal||'等待终端输出…'}</pre>
    {s.state==='error'?<p className="ws-note">连接中断，保留断开前的终端输出。</p>:owns(s)?<>
    <div className="ws-commands">
      <span>常用命令</span>
      {['pwd','ls -l',(s as ComputerState).persistent?'help':'date'].map(line=><button key={line} disabled={!enabled} title={'填入 '+line} onClick={()=>setCommand(line)}>{line}</button>)}
    </div>
    <form onSubmit={e=>{e.preventDefault();void submit()}}>
      <ChevronRight size={16}/><input aria-label="输入终端命令" placeholder="输入获准的命令" autoComplete="off" spellCheck={false}
        value={command} onChange={e=>setCommand(e.target.value)}/>
      <button className="btn primary" disabled={!enabled||!command.trim()}>执行</button>
    </form></>:<p className="ws-note">接管后可在独立环境中执行受限命令。</p>}
  </div>
}
function Steps({s}:{s:WorkspaceState}){
  return <div className="ws-progress">
    <strong>{s.status||'任务进度'}</strong>
    {!s.steps.length?<div className="ws-empty"><ListChecks size={28}/>尚无操作记录</div>:
      <ol>{s.steps.slice().reverse().map(row=><li key={row.id}>
        <strong>{row.title}</strong>
        {row.at>1e12&&<time>{new Date(row.at).toLocaleTimeString('zh-CN',{hour12:false})}</time>}
        <p>{row.detail}</p>
      </li>)}</ol>}
  </div>
}
