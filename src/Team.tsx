import {workspaceFetch} from './workspace-intent.ts'
import {useCallback,useEffect,useRef,useState} from 'react'
import {ArrowRight,ShieldCheck} from 'lucide-react'
import {people,type Actor} from '../shared/flows.ts'
import type {TeamAction,TeamIdentity,TeamResult,TeamView} from '../shared/team.ts'
import {TeamEntry} from './TeamEntry.tsx'
import {Secret,TeamMembers} from './TeamMembers.tsx'
import './live.css'
import './team.css'

type Props={actor:Actor;sessionRev:number;team?:TeamIdentity|null}
type Submit=(cmd:TeamAction)=>Promise<TeamResult|undefined>
async function request<T>(sessionRev:number,signal:AbortSignal,cmd?:TeamAction):Promise<T>{
  const res=await workspaceFetch('/v1/team',{method:cmd?'POST':'GET',cache:'no-store',
    headers:{'x-session-revision':String(sessionRev),...(cmd?{'content-type':'application/json'}:{})},
    body:cmd&&JSON.stringify(cmd),signal:AbortSignal.any([signal,AbortSignal.timeout(12_000)])})
  const result=await res.json().catch(()=>undefined)
  if(!result||typeof result!=='object')throw new TypeError('无效的工作区响应')
  if(!res.ok)throw Object.assign(new Error(result.message||'登录状态已变化，请重新核对。'),{status:res.status})
  return result
}

export function Team({actor,sessionRev,team}:Props){
  const [data,setData]=useState<TeamView>(),[busy,setBusy]=useState(false)
  const [error,fail]=useState(''),[readError,warn]=useState('')
  const [reading,setReading]=useState(false)
  const [secret,show]=useState<TeamResult>()
  const ctrl=useRef<AbortController|null>(null),seq=useRef(0),flight=useRef(false)
  const top=useRef<HTMLDivElement>(null)
  const issuer=useRef<HTMLElement|null>(null)
  function hideSecret(){
    show(undefined)
    const trigger=issuer.current
    if(!trigger?.isConnected)return
    if(trigger.matches(':disabled'))trigger.closest('.tm-action')?.querySelector<HTMLElement>('[role=combobox]')?.focus()
    else trigger.focus()
  }
  const refresh=useCallback(async()=>{
    const signal=ctrl.current?.signal
    if(!team||!signal||signal.aborted||flight.current||document.hidden)return
    const n=++seq.current
    setReading(true)
    try{
      const state=await request<TeamView>(sessionRev,signal)
      if(signal.aborted||n!==seq.current)return
      setData(state);warn('')
      show(prev=>{
        if(!prev)return
        const grant=prev.grant
        return (grant?state.invites.some(i=>i.id===grant.id):state.hasRecovery)?prev:undefined
      })
    }catch(e){
      if(!signal.aborted&&n===seq.current){
        setData(undefined);show(undefined);warn(e instanceof TypeError?'无法核实设备，请检查连接后重试。':(e as Error).message)
        if((e as {status?:number}).status===401)location.reload()
      }
    }finally{if(!signal.aborted&&n===seq.current)setReading(false)}
  },[sessionRev,team])
  useEffect(()=>{
    ctrl.current=new AbortController()
    void refresh()
    const timer=setInterval(refresh,10_000)
    document.addEventListener('visibilitychange',refresh)
    return ()=>{clearInterval(timer);document.removeEventListener('visibilitychange',refresh);ctrl.current?.abort()}
  },[refresh])
  useEffect(()=>{
    if(!secret&&!error)return
    top.current?.scrollIntoView({block:'start'})
    if(secret){
      const id=setTimeout(()=>show(undefined),secret.grant?Math.max(0,+new Date(secret.grant.expiresAt)-Date.now()):180_000)
      return ()=>clearTimeout(id)
    }
  },[secret,error])
  const submit:Submit=async cmd=>{
    const signal=ctrl.current?.signal
    if(flight.current||!signal||signal.aborted)return
    issuer.current=document.activeElement instanceof HTMLElement?document.activeElement:null
    flight.current=true;setBusy(true);setReading(false);fail('');show(undefined)
    ++seq.current
    try{
      const result=await request<TeamResult>(sessionRev,signal,cmd)
      if(signal.aborted)return
      if(result.reload){location.hash='/team';location.reload();return}
      if(result.code)show(result)
      return result
    }catch(e){
      const check=team?'请先刷新设备列表，核对状态后再操作。':'请重新打开本页核对登录状态，再决定是否重试。'
      if(!signal.aborted)fail(e instanceof TypeError||e instanceof DOMException?'暂时无法确认操作结果。'+check:(e as Error).message)
    }
    finally{
      flight.current=false
      if(!signal.aborted){setBusy(false);void refresh()}
    }
  }
  const local=location.protocol==='http:'
  const current=team&&data?.devices.find(d=>d.id===team.device)
  const state=team?team.secure?'HTTPS 登录':'本机登录':team===null?local?'登录已失效':'企业入口':'本机工作区'
  return <div className={'live-page tm-page'+(!team?' tm-onboarding':'')} ref={top}>
    <div className="page-header">
      <div className="tm-intro">
        <h1>{team?team.name:team===null?'登录团队工作区':'成员与设备'}</h1>
        {team?<p>{people[actor][1]} · {team.owner?'管理员':'成员'}{current&&<> · {current.name}</>} · {state}</p>:
          <p>{team===null?local?'请使用新的凭证登录，或清除失效登录后返回本机演示。':'请使用管理员或本人签发的凭证进入团队。':
          '每人使用固定岗位。记忆、职责和调查资料按岗位隔离，协作时由本人选择分享内容。'}</p>}
      </div>
      {team?<a className="tm-state tm-open" href="#/today">打开工作台<ArrowRight size={15}/></a>:
        <span className="tm-state"><ShieldCheck size={15}/>{state}</span>}
    </div>
    {(readError||error)&&<div className="live-error" role="alert">{readError||error}</div>}
    {secret&&<Secret key={secret.grant?.id||'recovery'} result={secret} hide={hideSecret}/>}
    {team?data?<TeamMembers team={team} actor={actor} data={data} busy={busy} submit={submit} reading={reading} refresh={()=>void refresh()}/>:
      <div className="panel no-access">{readError?<button className="btn" disabled={reading} onClick={refresh}>重试</button>:'正在核实设备…'}</div>:
      <TeamEntry loginOnly={team===null} busy={busy} submit={submit} clearError={()=>fail('')}/>}
  </div>
}
