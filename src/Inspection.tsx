import {lazy,Suspense,useEffect,useRef,useState} from 'react'
import {ArrowRight,ChartNoAxesCombined,ChevronDown,Download,ScanLine,TriangleAlert} from 'lucide-react'
import type {Inspection} from '../shared/inspection.ts'
import {equipmentLines} from '../shared/equipment-update.ts'
import {Loading,Overlay} from './ui.tsx'
import {workspaceFetch,workspaceOwner} from './workspace-intent.ts'
import sampleText from '../docs/examples/equipment-inspection.csv?raw'
import './inspection.css'

const Panel=lazy(async()=>({default:(await import('./DiscoveryPanel.tsx')).DiscoveryPanel}))
type Source={goal:string;notes:string}
const sample:Source={goal:'巡检装配线设备运行情况，核对每台的换新成本。',notes:sampleText.trim()}
// This miniature plots only the bundled example, never arbitrary user CSV.
const times=sample.notes.split('\n').filter(line=>line.startsWith('东线,搬运机械臂 AX-06,')).map(line=>Number(line.split(',')[4]))
const peak=Math.max(...times)
const time=(stamp:string)=>new Date(stamp).toLocaleString('zh-CN',{hour12:false})

function download(name:string,body:string,csv=false){
  const a=document.createElement('a')
  a.href=URL.createObjectURL(new Blob(['\uFEFF',body],{type:csv?'text/csv;charset=utf-8':'text/plain;charset=utf-8'}))
  a.download=name
  a.click()
  setTimeout(()=>URL.revokeObjectURL(a.href),3000)
}
function reportText(data:Inspection,goal:string,example:boolean){
  const d=data.discovery
  const blocks=[
    'Nexus · '+(example?'合成样表':'本次资料')+' · 单次试查',
    goal,time(data.at),'仅分析本次提交的内容，未查找外部资料，未登记持续调查。',
    '',d?.summary??data.summary,
    ...(d?.equipmentReview?equipmentLines(d.equipmentReview):
      [...(d?.evidence??[]),...(d?.economics?.workings??[]),d?.economics?.conclusion??'',...(d?.counter??[]),...(d?.next??[])]),
    '',...data.findings,'',...data.warnings,
  ]
  download('Nexus-单次试查-'+data.at.slice(0,10)+'.txt',blocks.join('\n'))
}
function Evidence({report,source}:{report:Inspection;source:Source}){
  const show=report.discovery&&(report.discovery.priority!=='quiet'||report.discovery.economics||report.discovery.equipmentReview)
  return <div className="it-panel">
    {show?<Suspense fallback={<Loading/>}><Panel data={report.discovery!}/></Suspense>:<>
      <h3>{report.kind==='table'?'表格核对结果':'可核对的文字片段'}</h3>
      <p>{report.summary}</p>
      {report.kind==='text'&&<p className="it-muted">这里只核对可见文字。未检测到可计算的表格，也未向外部求证。</p>}
    </>}
    {!show&&!!report.metrics.length&&<dl className="it-figures">
      {report.metrics.map((v,i)=><div key={i}><dt>{v.label}</dt><dd>{v.value.toLocaleString('zh-CN',{maximumFractionDigits:8})}{v.unit}</dd></div>)}
    </dl>}
    {!!report.warnings.length&&<div className="it-warnings"><strong>核对限制</strong>
      <ul>{report.warnings.map((w,i)=><li key={i}>{w}</li>)}</ul>
    </div>}
    <details><summary>核对输入与摘录 <ChevronDown size={16}/></summary>
      <small>工作区试查于 {time(report.at)} · 资料 [1]</small>
      {report.findings.length>0&&<ul>{report.findings.map((f,i)=><li key={i}>{f}</li>)}</ul>}
      <pre tabIndex={0} aria-label="试查原始资料">{source.notes}</pre>
    </details>
  </div>
}

type Props={rev:number;kind:'home'|'live'|'notes';input?:Source;apply?:(sample:Source)=>void;disabled?:boolean
  follow?:{cadence:string;start:()=>void}}
type Check={source:Source;report?:Inspection;error?:string}

export function InspectionButton({rev,kind,input,apply,disabled,follow}:Props){
  const [state,set]=useState<Check>()
  const current=useRef<AbortController|undefined>(undefined)
  const [owner]=useState(workspaceOwner)
  const example=kind!=='notes'
  const canFollow=!!follow&&!example&&state?.source.goal===input?.goal.trim()&&state?.source.notes===input?.notes.trim()
  useEffect(()=>()=>{current.current?.abort()},[])
  function close(){
    current.current?.abort()
    current.current=undefined
    set(undefined)
  }
  async function inspect(){
    if(disabled||current.current||workspaceOwner()!==owner)return
    const source=example?sample:input&&{goal:input.goal.trim(),notes:input.notes.trim()}
    if(!source?.goal||!source.notes)return
    const ctrl=new AbortController()
    current.current=ctrl
    set({source})
    try{
      const res=await workspaceFetch('/v1/live/inspect',{method:'POST',cache:'no-store',redirect:'error',
        headers:{'x-session-revision':String(rev),'content-type':'application/json'},body:JSON.stringify(source),
        signal:AbortSignal.any([ctrl.signal,AbortSignal.timeout(12000)])})
      const result=await res.json()
      if(ctrl.signal.aborted||workspaceOwner()!==owner)return
      if(!res.ok){
        set({source,error:result.message||'工作区未能完成试查。请核对资料和身份。'})
        return
      }
      set({source,report:result})
    }catch{
      if(!ctrl.signal.aborted&&workspaceOwner()===owner)set({source,error:'与工作区的连接中断或等待超时。确认连接后可重新试查。'})
    }finally{
      if(current.current===ctrl)current.current=undefined
    }
  }
  return <>
    {kind==='home'?<button type="button" className="it-sample" aria-haspopup="dialog" disabled={disabled} onClick={()=>void inspect()}>
      <span className="it-chart" aria-hidden="true">{times.map((v,i)=><i key={i} style={{height:(100*v/peak)+'%'}}/>)}</span>
      <span className="it-text"><strong>今天先检查哪台设备？</strong><small>用 5 台设备的运行记录和报价试查一次</small></span>
      <span className="it-read">查看巡检 <ArrowRight size={15}/></span>
    </button>:<button type="button" className={example?'text-button it-example':'btn it-once'} aria-haspopup="dialog" disabled={disabled} onClick={()=>void inspect()}>
      {example?<><ChartNoAxesCombined size={16}/>试查 5 台设备</>:<><ScanLine size={16}/>先试查一次</>}
    </button>}
    {state&&owner===workspaceOwner()&&<Overlay title={example?'设备巡检试查':'本次试查'} sub={example?'5 台设备 · 4 天合成记录':'仅使用本次提交的文字或表格'} close={close} wide>
      <div className="it-summary">
        <p className="it-muted">试查仅用工作区规则，不调用模型或访问外网。{canFollow?'开始跟进后，管家会保存本次资料并按周期复查。':'未建立后台任务。'}</p>
        {state.error?<div className="it-warnings" role="alert">
          <TriangleAlert size={17}/><p>{state.error}</p>
          <button type="button" className="btn" onClick={()=>void inspect()}>重新试查</button>
        </div>:state.report?<Evidence source={state.source} report={state.report}/>:<Loading/>}
        {state.report&&<div className="it-foot">
          {example&&<button type="button" className="text-button" onClick={()=>download('设备巡检样表.csv',sample.notes,true)}><Download size={15}/>下载样表</button>}
          <button type="button" className="text-button" onClick={()=>reportText(state.report!,state.source.goal,example)}><Download size={15}/>下载试查报告</button>
          {apply?<button type="button" disabled={disabled} className="btn primary" onClick={()=>{
            if(workspaceOwner()!==owner)return
            close();apply({...sample})
          }}>{kind==='home'?'用样表起草跟进':'填入这份样表'}<ArrowRight size={16}/></button>:
            <button type="button" className={canFollow?'text-button':'btn primary'} onClick={close}>回到草稿</button>}
          {canFollow&&<button type="button" disabled={disabled} className="btn primary" onClick={()=>{
            if(workspaceOwner()!==owner)return
            close();follow.start()
          }}>{follow.cadence}跟进<ArrowRight size={16}/></button>}
        </div>}
      </div>
    </Overlay>}
  </>
}
