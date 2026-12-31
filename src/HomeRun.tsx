import {onTaskChange} from './runtime-changes.ts'
import {useCallback,useEffect,useRef,useState} from 'react'
import {CheckCircle2,ChevronDown,FileUp,LoaderCircle,Play,RefreshCw,ShieldCheck} from 'lucide-react'
import type {Actor} from '../shared/flows.ts'
import type {Intent,Run,StudioCommand,StudioState} from '../shared/kernel.ts'
import {reportReferences} from '../shared/report-references.ts'
import {draft,examples,makeIntent,ongoing,statusLabel,studioApi,timeLabel,type Draft} from './studio-client.ts'
import {workspaceOwner} from './workspace-intent.ts'
import {homeAction} from './home-action.ts'
import {draftFileTypes,useDraftFiles} from './DraftFiles.tsx'
import {RecordPreview} from './RecordPreview.tsx'
import {Result} from './StudioReport.tsx'
import {StudioAnswer} from './StudioAnswer.tsx'
import {SelectionPreview,useReportSelection} from './StudioSelection.tsx'
import {Overlay} from './ui.tsx'
import {NexusSelect,NexusOption} from './NexusSelect.tsx'

import './studio.css'
import './home-run.css'

type Props={actor:Actor;sessionRev:number;goal:string;runId?:string;onClose:()=>void;onUpdate:()=>void;onAsk:(text:string)=>void}
type Action=Extract<StudioCommand,{op:'create'|'cancel'|'approve'|'export'}>
const sample=examples['按产线汇总停机时长']
const tableGoal=/停机|统计|合计|汇总|平均|最大值|最小值|求和|总数|算出|按.+分组|计算/

export function HomeRun(props:Props){
  return <InlineExecution key={JSON.stringify([props.sessionRev,props.actor,props.goal,props.runId])} {...props}/>
}

function InlineExecution({actor,sessionRev,goal,runId='',onUpdate,onAsk,onClose}:Props){
  const [owner]=useState(workspaceOwner)
  const [state,setState]=useState<StudioState>()
  const [id,select]=useState(runId)
  const [input,edit]=useState<Draft>(()=>({...draft(),goal}))
  const [busy,wait]=useState(false)
  const [error,warn]=useState('')
  const [offline,disconnect]=useState('')
  const reading=useRef<AbortController|null>(null)
  const writing=useRef<AbortController|null>(null)
  const attempt=useRef<Extract<Action,{op:'create'}>|undefined>(undefined)
  const run=id?state?.runs.find(r=>r.id===id&&!r.summaryOnly):undefined

  const load=useCallback(async()=>{
    if(reading.current||writing.current||owner!==workspaceOwner())return
    const request=reading.current=new AbortController()
    try{
      const data=await studioApi<StudioState>(sessionRev,request.signal,undefined,{id,tools:false})
      if(request.signal.aborted||owner!==workspaceOwner())return
      if(data.actor!==actor){setState(undefined);disconnect('身份已变化，请重新打开任务。');return}
      setState(data)
      disconnect('')
    }catch(e){
      if(!request.signal.aborted){
        if([401,403,409].includes((e as {status?:number}).status??0))setState(undefined)
        disconnect('无法核对当前进度，请刷新后继续。')
      }
    }finally{if(reading.current===request)reading.current=null}
  },[actor,id,sessionRev,owner])

  useEffect(()=>{
    void load()
    const check=()=>{if(!document.hidden)void load()}
    document.addEventListener('visibilitychange',check)
    return ()=>{
      document.removeEventListener('visibilitychange',check)
      reading.current?.abort();reading.current=null
      writing.current?.abort();writing.current=null
    }
  },[load])
  const active=run&&ongoing(run.status)
  useEffect(()=>{
    if(!id)return
    const unsubscribe=onTaskChange('work',load,()=>!!(reading.current||writing.current))
    const timer=setInterval(()=>{if(!document.hidden)void load()},active?1400:15_000)
    return ()=>{unsubscribe();clearInterval(timer)}
  },[id,active,load])
  const notify=useRef(onUpdate)
  useEffect(()=>{notify.current=onUpdate},[onUpdate])
  useEffect(()=>{
    if(run?.status){
      window.dispatchEvent(new Event('studio-changed'))
      notify.current()
    }
  },[run?.id,run?.status])

  async function execute(command:Action){
    if(writing.current||owner!==workspaceOwner()||offline)return
    reading.current?.abort();reading.current=null
    const request=writing.current=new AbortController()
    wait(true);warn('')
    try{
      const result=await studioApi<{id:string}>(sessionRev,request.signal,command)
      if(request.signal.aborted||owner!==workspaceOwner())return
      if(command.op==='create'){
        attempt.current=undefined
        select(result.id)
        setState(undefined)
      }
      window.dispatchEvent(new Event('studio-changed'))
      notify.current()
    }catch(e){
      if(!request.signal.aborted){
        const uncertain=e instanceof TypeError||e instanceof DOMException||e instanceof SyntaxError
        warn(uncertain?command.op==='create'?'暂未收到回执。保留相同内容重试会沿用本次编号。':'暂未收到回执，请先核对最新进度。':(e as Error).message)
      }
    }finally{
      if(writing.current===request){
        writing.current=null;wait(false)
        if(command.op!=='create'||attempt.current)void load()
      }
    }
  }
  const start=(intent:Intent)=>{
    if(!attempt.current||JSON.stringify(intent)!==JSON.stringify(attempt.current.input))
      attempt.current={op:'create',key:crypto.randomUUID(),input:intent}
    void execute(attempt.current)
  }
  if(owner!==workspaceOwner())return <p role="alert">工作区已切换，请重新打开任务。</p>
  return <section className="home-run" aria-label="对话内执行">
    {offline&&<div role="alert" className="hr-line">{offline}
      <button type="button" className="text-button" onClick={load}><RefreshCw size={14}/>刷新进度</button></div>}
    {error&&<p role="alert">{error}</p>}
    {!state?!offline&&<p role="status">正在获取执行信息…</p>:!id?
      <RunInput d={input} state={state} rev={sessionRev} set={d=>{edit(d);warn('')}} start={start}
        busy={busy||!!offline} warn={warn} reload={load}/>:
      !run?<p role="status">当前身份下找不到这次执行，记录可能已移除。</p>:
      <RunOutput run={run} busy={busy||!!offline} execute={execute} onAsk={onAsk} onClose={onClose}
        sampleUsed={input.kind==='note'&&input.text===sample.text}
        revise={()=>{select('');warn('');edit({...input,goal:run.goal})}}/>}
  </section>
}

type EditorProps={d:Draft;set:(d:Draft)=>void;state:StudioState;rev:number;busy:boolean;warn:(message:string)=>void
  start:(input:Intent)=>void;reload:()=>Promise<void>}
function RunInput({d,set,state,rev,busy,warn,start,reload}:EditorProps){
  const file=useRef<HTMLInputElement>(null)
  const [preview,review]=useState<Intent>()
  const note=d.kind==='note',job=d.kind==='job'
  const imports=useDraftFiles({form:'studio',scope:d,text:d.text,locked:busy||!note||!!preview,apply:text=>set({...d,text}),warn})
  const selected=useReportSelection(rev,job?d.job:'',state.jobs.some(j=>j.id+'@'+j.rev===d.job))
  const suggested=(!job&&tableGoal.test(d.goal))?'rules':state.models.find(m=>m.id==='nexus-codex'&&m.available)?.id
  const model=d.model||suggested||(job?'':'rules')
  const engine=state.models.find(m=>m.id===model&&m.available)
  const ready=!!engine&&!imports.blocked&&!busy&&d.goal.trim().length>=2&&d.goal.length<=600&&
    (note?!!d.text.trim():job?!!selected.data&&model!=='rules':state.files.some(f=>f.version===d.file))
  function submit(){
    if(!ready)return
    try{
      const intent=makeIntent({...d,model,mode:job?'summarize':'agent'},state)
      if(intent.external)review(intent)
      else start(intent)
    }catch(e){warn((e as Error).message)}
  }
  return <>
    <fieldset disabled={busy||!!preview}>
      <label>执行目标<input aria-label="执行目标" type="text" value={d.goal} maxLength={600}
        onChange={e=>set({...d,goal:e.target.value})}/></label>
      <div className="hr-line">
        {state.files.length||state.jobs.length||!note?<NexusSelect aria-label="选择执行资料" value={note?'note':job?'job:'+d.job:'file:'+d.file}
          onChange={e=>{
            const [kind,version]=e.target.value.split(':')
            set({...d,kind:kind as Draft['kind'],job:kind==='job'?version:'',file:kind==='file'?version:'',model:''})
          }}>
          <NexusOption value="note">本次输入</NexusOption>
          {d.kind==='file'&&!state.files.some(f=>f.version===d.file)&&<NexusOption value={'file:'+d.file} disabled>文件已变化，请重新选择</NexusOption>}
          {job&&!state.jobs.some(j=>j.id+'@'+j.rev===d.job)&&<NexusOption value={'job:'+d.job} disabled>调查已变化，请重新选择</NexusOption>}
          {state.files.map(f=><NexusOption key={f.version} value={'file:'+f.version}>文件 · {f.name}</NexusOption>)}
          {state.jobs.map(j=><NexusOption key={j.id} value={'job:'+j.id+'@'+j.rev}>调查 · {j.goal}</NexusOption>)}
        </NexusSelect>:<b>执行资料</b>}
        {note&&<div className="hr-tools">
          {!d.text&&<button className="text-button" type="button" disabled={imports.blocked}
            onClick={()=>set({...d,goal:sample.goal!,text:sample.text!,model:'rules'})}>填入停机示例</button>}
          <input hidden type="file" accept={draftFileTypes} ref={file} onChange={e=>{
            void imports.select(e.target.files?.[0]);e.target.value=''
          }}/>
          <button className="text-button" type="button" disabled={imports.blocked} onClick={()=>file.current?.click()}>
            <FileUp size={15}/>{imports.reading?'读取中…':'导入文件'}</button>
        </div>}
      </div>
      {note?<div>
        <textarea aria-label="执行资料" autoComplete="off" rows={4} maxLength={100000} value={d.text} {...imports.drop}
          placeholder="粘贴要处理的文字或表格，也可以拖入 CSV、Excel 等文件。" onChange={e=>set({...d,text:e.target.value})}/>
        {d.text===sample.text&&<small>示例数据 · 三条产线的五条停机记录</small>}
        <RecordPreview text={d.text} onGoal={model==='rules'?goal=>set({...d,goal}):undefined}/>
      </div>:job&&<SelectionPreview selection={selected} refresh={reload}/>}
      <div className="hr-line">
        <NexusSelect value={model} aria-label="执行引擎" onChange={e=>set({...d,model:e.target.value})}>
          {!engine&&<NexusOption disabled value={model}>请选择可用引擎</NexusOption>}
          {state.models.map(m=><NexusOption value={m.id} disabled={!m.available||job&&m.id==='rules'} key={m.id}>
            {m.title} · {m.model}{m.available?'':'（不可用）'}</NexusOption>)}
        </NexusSelect>
        <button type="button" className="btn primary" disabled={!ready} onClick={submit}>
          <Play size={14}/>{busy?'提交中…':engine?.location==='operator'?'核对发送范围':'确认执行'}</button>
      </div>
      <small>{model==='rules'?'本地计算表格的合计、平均、计数或极值，资料不外发。':
        !engine?'请先选择可用的模型。':engine.location==='operator'?'发送前需核对资料，仅授权本次执行。':'仅在当前服务处理选定资料。'}</small>
    </fieldset>
    {imports.dialog}
    {preview&&<Overlay title="核对发送范围" close={()=>review(undefined)}>
      <div className="home-run">
        <b>{engine?.title} · {engine?.model} · {engine?.host}</b>
        <p>将向此模型发送目标、所选资料的原文片段或字段，以及可能生成的程序和计算结果。任务可能多次调用模型并消耗额度，关闭页面后仍可运行。</p>
        <strong>{preview.goal}</strong>
        <pre>{preview.source.kind==='note'?preview.source.text:preview.source.kind==='file'?preview.source.name:selected.data?.excerpt}</pre>
        <div className="actions-row end">
          <button type="button" className="btn" onClick={()=>review(undefined)}>返回修改</button>
          <button type="button" className="btn primary" disabled={!ready||engine?.id!==preview.model||engine?.profile!==preview.external?.profile}
            onClick={()=>{review(undefined);start(preview)}}>仅本次允许</button>
        </div>
      </div>
    </Overlay>}
  </>
}

type OutputProps=Pick<Props,'onAsk'|'onClose'>&{run:Run;busy:boolean;sampleUsed:boolean;execute:(action:Action)=>Promise<void>;revise:()=>void}
function RunOutput({run:r,busy,execute,sampleUsed,revise,onClose,onAsk}:OutputProps){
  const [key,choose]=useState('')
  const href='#/studio?run='+encodeURIComponent(r.id)
  const expiresAt=Date.parse(r.approval?.expires??'')
  if(r.status==='approval'&&!(expiresAt>Date.now()))
    return <p role="status">确认已过期，未授权执行。<a className="text-button" href={href}>去执行中心核对记录</a></p>
  const refs=reportReferences(r)
  const reference=refs.find(ref=>ref.key===key)
  const waiting=ongoing(r.status)
  const stamp={id:r.id,rev:r.rev}
  const done=r.status==='done'&&!r.issue
  const follow='每天复查以下事项，'+r.goal.replace(/[。？！!?]+$/u,'')+'。有变化时提醒我。'
  return <>
    <div className="hr-line">
      <strong>{r.goal}</strong>
      <span role="status" className="hr-status">{done?<CheckCircle2 size={16}/>:waiting&&<LoaderCircle size={16} className="spin"/>}{statusLabel[r.status]}</span>
    </div>
    <small>{sampleUsed?'停机示例':r.source} · {r.model==='rules'?'本地工具':r.model} · {timeLabel(r.started)}</small>
    {r.issue&&<p role="alert">{r.issue}</p>}
    {r.status==='approval'&&r.approval&&<>
      <b>{r.approval.target} · {r.approval.tool}</b>
      <pre>{r.approval.args}</pre>
      <p>此工具可能修改业务数据。请在 {timeLabel(r.approval.expires)} 前核对所有参数。</p>
      <button className="btn primary" type="button" disabled={busy}
        onClick={()=>{if(expiresAt>Date.now())void execute({op:'approve',...stamp})}}><ShieldCheck size={15}/>确认并调用一次</button>
    </>}
    {waiting?<div className="hr-line">
      <span>{r.status==='approval'?'等待确认调用':r.trace.at(-1)?.title??'等待工作进程接手'}</span>
      {!r.trace.some(t=>t.tool==='mcp')&&<button type="button" className="btn" disabled={busy}
        onClick={()=>void execute({op:'cancel',...stamp})}>{r.status==='approval'?'放弃调用':'停止任务'}</button>}
    </div>:<>
      {!done&&(r.answer||r.computed)&&<b>中间结果</b>}
      {r.answer&&<StudioAnswer text={r.answer} references={refs} open={choose}/>}
      {reference&&<Overlay title={'核对依据 · '+reference.label} close={()=>choose('')}>
        <div className="home-run"><strong>{reference.title}</strong><p>{reference.detail}</p>
          {reference.key==='[C]'&&r.computed&&<Result text={r.computed}/>}
          {reference.link&&<a className="text-button" href={reference.link} target="_blank" rel="noopener noreferrer">查看原文</a>}
        </div>
      </Overlay>}
      {r.computed&&<Result text={r.computed}/>}
      {r.hint&&<small>{r.hint}</small>}
      {r.status==='unknown'&&<p>请先到原服务核实，避免重复调用。
        <a className="text-button" href={href}>去执行中心登记回执</a>
      </p>}
      {r.verification&&<p>{r.verification.outcome==='recorded'?'已确认办理':'确认无办理记录'} · {r.verification.evidence}</p>}
    </>}
    {!!r.trace.length&&<details>
      <summary>执行过程 · {r.trace.length} 步 <ChevronDown size={15}/></summary>
      <ol>{r.trace.map((t,i)=><li key={i}><b>{t.title}</b><small>{t.detail}</small></li>)}</ol>
    </details>}
    <div className="hr-tools">
      {waiting?<button type="button" className="text-button" onClick={onClose}>收起进度</button>:
        r.mode!=='mcp'&&<button type="button" className="btn" disabled={busy} onClick={revise}>{done?'换资料再算':'修改后重试'}</button>}
      {done&&r.mode!=='mcp'&&homeAction(follow)?.kind==='watch'&&<button type="button" className="text-button" disabled={busy}
        title="只填入跟进目标，资料与频率需重新确认" onClick={()=>onAsk(follow)}>起草持续跟进</button>}
    </div>
  </>
}
