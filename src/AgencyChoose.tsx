import {useEffect,useState} from 'react'
import {ArrowRight,ClipboardList} from 'lucide-react'
import type {AgencySourceChoice} from '../shared/agency-live.ts'
import {Overlay} from './ui.tsx'
import {containsPrivateGoal} from './workbench-intent.ts'
import {pendingDraft,workspaceFetch,workspaceOwner} from './workspace-intent.ts'
import './agency-live.css'

// One hop, one browser session, no transcript, file bytes or authority.
export const agencyDraft=pendingDraft<{job:string;revision:number;goal:string}>()
export function AgencyChoose({text,revision}:{text:string;revision:number}){
  const goal=text.trim()
  const [owner]=useState(workspaceOwner)
  const [confirming,show]=useState('')
  const [sources,available]=useState<AgencySourceChoice[]>()
  const [problem,warn]=useState('')
  useEffect(()=>{
    if(!confirming||owner!==workspaceOwner())return
    const ctl=new AbortController()
    async function lookup(){
      try{
        const r=await workspaceFetch('/v1/agency/sources',{cache:'no-store',
          headers:{'x-session-revision':String(revision)},signal:AbortSignal.any([ctl.signal,AbortSignal.timeout(10000)])})
        if(!r.ok)throw Error()
        const value=await r.json()
        if(!ctl.signal.aborted&&owner===workspaceOwner())available(value.sources)
      }catch{if(!ctl.signal.aborted)warn('暂时无法取得可用职责。请检查工作区后重试。')}
    }
    void lookup()
    return ()=>ctl.abort()
  },[confirming,owner,revision])
  if(goal.length<2||goal.length>500||containsPrivateGoal(goal))return null
  return <>
    <button className="text-button ag-choose" type="button" onClick={()=>{available(undefined);warn('');show(goal)}}>
      <ClipboardList size={15} aria-hidden="true"/>用已有职责办理
    </button>
    {confirming&&<Overlay title="用哪项职责的资料？" close={()=>show('')}>
      <p className="hint">只带入当前输入的委托。核对资料、模型和截止时间后，由你决定是否开始。</p>
      <p className="ag-quote">{confirming}</p>
      {problem?<p role="alert">{problem}</p>:!sources?<p role="status">正在核对职责…</p>:
        !sources.length?<p className="hint">暂无可选职责。请在「主动调查」先完成一项普通文字或工作文件调查。已在办理的委托可以直接在对应职责中查看。</p>:
          <div className="ag-options">{sources.map(item=><button type="button" key={item.job} onClick={()=>{
            if(owner!==workspaceOwner()||goal!==confirming)return
            agencyDraft.offer({job:item.job,revision:item.revision,goal})
            location.hash='/live?job='+item.job
          }}>{item.title}<ArrowRight size={16}/></button>)}</div>}
    </Overlay>}
  </>
}
