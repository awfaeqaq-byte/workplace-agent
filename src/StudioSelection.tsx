import {useEffect,useState} from 'react'
import {ChevronDown,FileSearch,RotateCw} from 'lucide-react'
import type {ReportPreview} from '../shared/kernel.ts'
import {workspaceFetch,workspaceOwner} from './workspace-intent.ts'
import {timeLabel} from './studio-client.ts'

type Checked={rev:number;key:string;attempt:number;data?:ReportPreview;error?:string}
export function useReportSelection(rev:number,version:string,available:boolean){
  const [checked,set]=useState<Checked>()
  const [attempt,next]=useState(0)
  useEffect(()=>{
    if(!version||!available){set(undefined);return}
    const owner=workspaceOwner()
    const abort=new AbortController()
    const current=()=>!abort.signal.aborted&&workspaceOwner()===owner
    const run=async()=>{
      const [id,number]=version.split('@')
      const response=await workspaceFetch('/v1/studio/report?'+new URLSearchParams({id,rev:number}),{
        cache:'no-store',signal:AbortSignal.any([abort.signal,AbortSignal.timeout(12000)]),
        headers:{'x-session-revision':String(rev)}
      })
      const key={key:version,rev,attempt}
      if(!response.ok){
        if(current())set({...key,error:response.status===409?'这轮调查已更新、暂停或撤回。请刷新后重新选择。':
          response.status===422?'这轮结果暂时没有可用的汇总。':'暂时无法读取，请重新核对。'})
        return
      }
      const data:ReportPreview=await response.json()
      if(data.version!==version||!data.at||!data.excerpt)throw Error()
      if(current())set({...key,data})
    }
    void run().catch(()=>{if(current())set({key:version,rev,attempt,error:'没有读到这轮资料。请检查工作区连接，再重新核对。'})})
    return ()=>abort.abort()
  },[rev,version,available,attempt])
  const match=available&&checked?.key===version&&checked.rev===rev&&checked.attempt===attempt?checked:undefined
  return {data:match?.data,error:!available?'这轮调查已变化或已暂停。请核对后重新选择，问题已保留。':match?.error,
    retry:()=>next(v=>v+1)}
}

export function SelectionPreview({selection,refresh}:{selection:ReturnType<typeof useReportSelection>;refresh:()=>Promise<void>}){
  const {data,error,retry}=selection
  return <div className="st-report-selection">
    {error?<div className="st-issue" role="alert">
      {error}<button className="st-link" type="button" onClick={()=>void refresh().then(retry)}><RotateCw size={13}/>重新核对</button>
    </div>:!data?<span role="status">正在核对本轮资料…</span>:
      <details key={data.version}>
        <summary><FileSearch size={16}/><span>查看整理时会用到的摘录</span>
          <time dateTime={data.at}>{timeLabel(data.at)}</time><ChevronDown size={15}/></summary>
        <blockquote>{data.excerpt}</blockquote>
      </details>}
  </div>
}

// Fetch only when opening a matching [D] reference. No local report cache.
// A later round or a revoked job must never substitute its own contents.
export function SelectionReference({revision,version}:{revision:number;version:string}){
  const {data,error,retry}=useReportSelection(revision,version,true)
  if(error)return <p role="status">{error} <button type="button" className="st-link" onClick={retry}>重试</button></p>
  return data?<><blockquote>{data.excerpt}</blockquote><small>本轮调查 · {timeLabel(data.at)}。仅显示本次整理采用的摘录。</small></>:
    <p role="status">正在重新核对调查版本…</p>
}
