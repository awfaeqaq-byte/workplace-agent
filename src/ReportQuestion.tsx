import {useCallback,useEffect,useRef,useState} from 'react'
import {ArrowUpRight,CheckCircle2,RefreshCw,Users} from 'lucide-react'
import type {StudioState} from '../shared/kernel.ts'
import {handoffLabels,type HandoffCommand,type QuestionSelection} from '../shared/handoff.ts'
import {HandoffCompose} from './HandoffCompose.tsx'
import {role,time} from './HandoffScope.tsx'
import {workspaceFetch,workspaceOwner} from './workspace-intent.ts'
import {Overlay} from './ui.tsx'
import './live.css'
import './handoff.css'
import './report-question.css'

type Source={job:StudioState['jobs'][number];revision:number}
type State={data?:QuestionSelection;error?:string;unknown?:boolean;sent?:string}
function Panel({job,revision}:Source){
  const [state,setState]=useState<State>({})
  const [busy,wait]=useState(false)
  const [clock,setClock]=useState(Date.now)
  const active=useRef<AbortController|undefined>(undefined)
  const [owner]=useState(workspaceOwner)
  const request=useCallback(async(cmd?:HandoffCommand)=>{
    if(active.current||workspaceOwner()!==owner)return
    const flight=new AbortController()
    active.current=flight
    wait(true)
    const current=()=>!flight.signal.aborted&&owner===workspaceOwner()
    const sending=cmd?.op==='send'
    try{
      const path='/v1/live/handoffs/question?'+new URLSearchParams({job:job.id,revision:String(job.rev)})
      const response=await workspaceFetch(path,{cache:'no-store',method:cmd?'POST':'GET',
        headers:{'x-session-revision':String(revision),...cmd&&{'content-type':'application/json'}},
        signal:AbortSignal.any([flight.signal,AbortSignal.timeout(12000)]),body:cmd?JSON.stringify(cmd):undefined})
      if(!current())return
      if(!response.ok){
        if(response.status===422&&cmd?.op==='preview'){
          setState(v=>({...v,error:'无法预览。请核对接收岗位、问题和有效期，勿包含凭据。'}))
        }else if([401,403,404,409].includes(response.status)){
          setState({unknown:sending,error:'调查、预览或权限已变化。请核对原调查和已发出的工单。'})
        }else throw Error()
        return
      }
      const data:QuestionSelection=await response.json()
      if(!current())return
      if(data.jobs.length!==1||data.jobs[0].id!==job.id||data.jobs[0].rev!==job.rev||
        cmd?.op==='preview'&&!data.preview||sending&&!data.links.some(t=>t.id===cmd.id))throw Error()
      const {preview:_,...available}=data
      setClock(Date.now())
      setState(previous=>({data:available,sent:sending?cmd.id:undefined,unknown:!cmd&&previous.unknown}))
      return data
    }catch{
      if(current())setState(previous=>({unknown:sending||previous.unknown,
        error:sending?'还没收到发送回执。请先查看工单状态，避免重复发出。':'暂时读不到本岗数据，请检查连接后重试。'}))
    }finally{
      if(active.current===flight){active.current=undefined;wait(false)}
    }
  },[job.id,job.rev,revision,owner])
  useEffect(()=>{
    void request()
    return ()=>{active.current?.abort();active.current=undefined}
  },[request])
  const {data,error,sent,unknown}=state
  useEffect(()=>{
    const expiry=data?.links.map(t=>Date.parse(t.expires)).filter(ms=>ms>clock)
    if(!expiry?.length)return
    const alarm=setTimeout(()=>setClock(Date.now()),Math.max(0,Math.min(...expiry)-Date.now()+5))
    return ()=>clearTimeout(alarm)
  },[data,clock])
  const visible=data?.links.filter(t=>Date.parse(t.expires)>Date.now())??[]
  return <div className="ho-page rq-body">
    {error&&<div className="rq-warning" role="alert">{error}</div>}
    {unknown&&!error&&<div className="rq-warning" role="status">已重新读取工单状态，未重复发送。请在岗位协作里核对刚才的问题。</div>}
    {!data&&busy&&<p role="status">正在核对调查版本与可选岗位…</p>}
    {data&&!!sent&&<div role="status" className="rq-sent">
      <CheckCircle2 size={20}/><strong>核查问题已发出</strong><p>接收岗位还需自行受理和答复。回到岗位协作查看进度。</p>
    </div>}
    {(unknown||!data&&!busy)&&<div className="ho-tools">
      <a className="btn" href="#/handoff">查看协作工单 <ArrowUpRight size={14}/></a>
      {!data&&<button type="button" disabled={busy} className="btn" onClick={()=>void request()}>重新核对</button>}
    </div>}
    {!!visible.length&&data&&<section className="rq-links" aria-label="相关核查">
      <header><b>这项调查已发出的核查</b><span>含此前轮次</span>
        {!sent&&!unknown&&<button type="button" className="text-button" disabled={busy} onClick={()=>void request()}>
          <RefreshCw size={14}/>刷新
        </button>}</header>
      {visible.map(t=><a href={'#/handoff?ticket='+encodeURIComponent(t.id)} key={t.id}>
        <strong>{role(t.recipient,data.team)}</strong><small>{time(t.expires)} 到期</small>
        <span>{handoffLabels[t.status]}</span><ArrowUpRight size={15}/></a>)}
    </section>}
    {data&&!sent&&!unknown&&(!data.recipients.length?<p>当前没有可接收的其他岗位。请联系团队管理员。</p>:
      <HandoffCompose state={data} busy={busy} initialJob={job.id} send={request} questionOnly/>)}
  </div>
}

export function ReportQuestion({disabled,...props}:Source&{disabled:boolean}){
  const [open,show]=useState(false)
  return <>
    <button type="button" className="btn" aria-haspopup="dialog" disabled={disabled} onClick={()=>show(true)}>
      <Users size={15}/>请岗位核查
    </button>
    {open&&!disabled&&<Overlay wide title="只发核查问题" sub="从本轮调查发起" close={()=>show(false)}>
      <Panel {...props}/>
    </Overlay>}
  </>
}
