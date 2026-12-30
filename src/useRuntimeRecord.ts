import {useCallback,useEffect,useRef,useState} from 'react'
import {onTaskChange} from './runtime-changes.ts'
import {workspaceFetch,workspaceOwner} from './workspace-intent.ts'

type Identity={id:string;rev:number}
export type RecordSpec<T>={
  path:'/v1/studio/watch'|'/v1/bridge/receipt'
  identity:(value:T)=>Identity
  canConfirm:(value:T)=>boolean
  denied:string
  unavailable:string
  readAfterWrite?:boolean
}
type Flight={controller:AbortController;writing:boolean;obsolete:boolean}

// Each card owns one scope and one record. Only a button can supply a
// command. A lost response, a workspace change or a wake-up can only read.
export function useRuntimeRecord<T,C extends Identity>(spec:RecordSpec<T>,id:string,sessionRev:number){
  const [owner]=useState(workspaceOwner)
  const [view,show]=useState<T>()
  const [error,warn]=useState('')
  const [busy,setBusy]=useState(false)
  const [review,confirm]=useState<number>()
  const active=useRef<Flight|null>(null)
  const read=useCallback(async function request(cmd?:C):Promise<void>{
    if(document.hidden||owner!==workspaceOwner()||active.current?.writing||cmd&&cmd.id!==id)return
    if(active.current&&!cmd)return
    active.current?.controller.abort()
    const flight:Flight={controller:new AbortController(),writing:!!cmd,obsolete:false}
    active.current=flight
    const valid=()=>!flight.controller.signal.aborted&&owner===workspaceOwner()
    const visible=()=>valid()&&!document.hidden&&!flight.obsolete
    let verify=false
    if(cmd){confirm(undefined);setBusy(true)}
    try{
      const response=await workspaceFetch(spec.path+(cmd?'':'?id='+encodeURIComponent(id)),{
        method:cmd?'POST':'GET',cache:'no-store',redirect:'error',
        headers:{'x-session-revision':String(sessionRev),...cmd&&{'content-type':'application/json'}},
        body:cmd?JSON.stringify(cmd):undefined,
        signal:AbortSignal.any([flight.controller.signal,AbortSignal.timeout(cmd?22000:8000)])
      })
      if(!visible())return
      if(!response.ok){
        confirm(undefined)
        show(undefined)
        const denied=[401,403,404].includes(response.status)
        warn(denied?spec.denied:'记录可能已变化，请重新核对。')
        verify=!!cmd&&!denied
        return
      }
      if(cmd&&spec.readAfterWrite){
        // This endpoint acknowledges the command with an id only.
        await response.body?.cancel()
        show(undefined)
        verify=true
        return
      }
      const current=await response.json() as T
      if(!visible())return
      const stamp=spec.identity(current)
      if(stamp.id!==id||!Number.isSafeInteger(stamp.rev))throw Error('record mismatch')
      show(current)
      warn('')
      confirm(rev=>rev===stamp.rev&&spec.canConfirm(current)?rev:undefined)
    }catch{
      if(visible()){
        confirm(undefined)
        show(undefined)
        warn(spec.unavailable)
        verify=!!cmd
      }
    }finally{
      if(active.current===flight)active.current=null
      if(valid()){
        if(cmd)setBusy(false)
        // A hidden write still needs verification on return. A read
        // superseded by a change already has a follow-up queued.
        if(verify||flight.writing&&flight.obsolete)void request()
      }
    }
  },[id,owner,sessionRev,spec])
  useEffect(()=>{
    const hide=()=>{
      const flight=active.current
      if(flight?.writing)flight.obsolete=true
      else{flight?.controller.abort();active.current=null}
      confirm(undefined)
      show(undefined)
      warn('')
    }
    const refresh=()=>{if(document.hidden)hide();else void read()}
    refresh()
    const unsubscribe=onTaskChange('work',refresh,()=>!!active.current,()=>{
      const flight=active.current
      if(flight&&!flight.writing)flight.obsolete=true
    })
    const timer=setInterval(()=>{if(!document.hidden)void read()},15_000)
    document.addEventListener('visibilitychange',refresh)
    window.addEventListener('nexus-session-stale',hide)
    window.addEventListener('offline',hide)
    window.addEventListener('online',refresh)
    return ()=>{
      unsubscribe()
      clearInterval(timer)
      document.removeEventListener('visibilitychange',refresh)
      window.removeEventListener('nexus-session-stale',hide)
      window.removeEventListener('offline',hide)
      window.removeEventListener('online',refresh)
      active.current?.controller.abort()
      active.current=null
    }
  },[read])
  return {stale:owner!==workspaceOwner(),view,show,error,busy,review,confirm,read}
}
