import {ArrowRight,ArrowUpRight,Check,ClipboardList,FileText,LockKeyhole,Users} from 'lucide-react'
import {actionLabels,objectName,redact,type BridgeState,type Kind} from '../shared/bridge.ts'
import type {ReportRef} from '../shared/computer.ts'
import {ComputerReport} from './ComputerReport.tsx'
import {NexusSelect,NexusOption} from './NexusSelect.tsx'


export type Draft={
  job:string;caseId:string;kind?:Kind;target:string;text:string;report?:ReportRef
  forTarget?:string;sourceRev?:number
}
export type Preview={
  op:'preview';job?:string;rev?:number;caseId?:string;kind:Kind;target:string;message:string;report?:ReportRef
}
type Props={
  state:BridgeState;sessionRev:number;busy:boolean;draft:Draft
  edit:(value:Draft)=>void;preview:(command:Preview)=>void;events:()=>void
}
export const validTarget=(value:string)=>objectName.test(value)&&redact(value)===value

function NoService({state,events}:{state:BridgeState;events:()=>void}){
  const hasJobs=state.jobs.length>0
  return <section className="panel br-panel br-unavailable">
    <div>
      <h2>本岗位暂不能提交业务</h2>
      <p>请管理员核对企业服务和你的岗位授权。接收企业通知可以单独设置。</p>
      <button className="btn primary" onClick={events}>查看接收范围 <ArrowRight size={16}/></button>
    </div>
    <dl aria-label="本岗位可用功能" className="br-capabilities">
      <div><dt><ClipboardList size={17}/>追加工单记录</dt><dd>未开放</dd></div>
      <div><dt><Users size={17}/>登记客户跟进</dt><dd>未开放</dd></div>
      <div><dt><FileText size={17}/>接收业务更新</dt><dd>{state.keys.length?'已绑定 '+state.keys.length+' 项':hasJobs?'可设置':'先建立调查'}</dd></div>
    </dl>
  </section>
}
export function BridgeSend({state,sessionRev,busy,draft,edit,preview,events}:Props){
  const {service,jobs,reports}=state
  if(!service)return <NoService state={state} events={events}/>
  const {job,caseId,target,text,report,forTarget,sourceRev}=draft
  const selected=jobs.find(j=>j.id===job)
  const kind=draft.kind??service.kinds[0]
  const actionAvailable=service.kinds.includes(kind)
  const targetLabel=kind==='ticket_note'?'工单编号':'客户编号'
  const clean=redact(text)
  const changedTarget=!!(forTarget&&target&&forTarget!==target)
  const changedSource=sourceRev!==undefined&&!!selected&&sourceRev!==selected.rev
  const missingCase=!!caseId&&!selected?.cases.some(c=>c.id===caseId)
  const sourceRequired=job?!selected?.active:!report
  const ready=actionAvailable&&!changedSource&&!missingCase&&!changedTarget&&!sourceRequired&&
    validTarget(target)&&clean.length>=4&&clean.length<=300&&!/[<>]/.test(clean)
  const write=(value:string,ref?:ReportRef)=>edit({...draft,text:value,kind,report:ref,
    forTarget:value||ref?forTarget||target:undefined,sourceRev:value||ref?sourceRev??selected?.rev:undefined})
  const updateBasis=(id:string,picked='')=>edit({job:id,caseId:picked,kind,target:'',text:''})
  return <section className="panel br-panel br-compose" aria-label="新建办理">
    <div className="br-service">
      <h2>{service.name}</h2><span>本岗获准办理</span>
    </div>
    <fieldset disabled={busy}>
      <div className="br-kinds" role="group" aria-label="办理动作">
        {[...new Set(service.kinds)].map(k=><button key={k} aria-pressed={kind===k} onClick={()=>{
          if(kind!==k)edit({job,caseId,kind:k,target:'',text:''})
        }}>{k==='ticket_note'?<ClipboardList size={16}/>:<Users size={16}/>}{actionLabels[k]}
          {kind===k&&<Check size={15}/>}</button>)}
      </div>
      {(text||report||target)&&<small>切换办理动作、职责或待办会清空当前草稿。</small>}
      {!actionAvailable&&<p className="br-warning">原动作已不可用。请重新选择办理动作。</p>}
      {!jobs.length&&<p className="br-help">
        {reports?'可直接选取本岗工作区报告中的一段文字，或先建立调查。':'请先建立一项调查，完成后再办理。'}
        <a className="text-button" href="#/live">前往主动调查 <ArrowUpRight size={14}/></a>
      </p>}
      {jobs.length>0&&<>
        <label>关联职责<NexusSelect aria-label="关联职责" value={selected?.id||''} onChange={e=>updateBasis(e.target.value)}>
          <NexusOption value="">{reports?'选择本人职责，或仅用报告':'选择本人职责'}</NexusOption>
          {jobs.map(j=><NexusOption value={j.id} key={j.id}>{j.goal}</NexusOption>)}
        </NexusSelect></label>
        {selected&&selected.cases.length>0&&<label>办理来源<NexusSelect value={caseId} onChange={e=>updateBasis(job,e.target.value)}>
          <NexusOption value="">最新调查</NexusOption>{selected.cases.map(c=><NexusOption key={c.id} value={c.id}>{c.title}</NexusOption>)}
        </NexusSelect></label>}
      </>}
      {job&&!selected&&<div className="br-warning">原职责已不可用。
        <button className="text-button" onClick={()=>updateBasis('')}>清除原依据和草稿</button></div>}
      {selected&&<div className="br-line br-basis">
        <a className="text-button" href={'#/live?job='+encodeURIComponent(job)}>查看本轮调查依据 <ArrowUpRight size={14}/></a>
        {!selected.active&&<small>{selected.paused?'请先恢复原职责。':'请等调查完成且职责恢复跟进。'}</small>}
        {(changedSource||missingCase)&&<div className="br-warning">原调查或待办已变化。
          <button className="text-button" onClick={()=>updateBasis(job)}>清空草稿，改用最新调查</button></div>}
      </div>}
      {(jobs.length>0||reports)&&<>
        <label>{targetLabel}<input aria-label={targetLabel} value={target} maxLength={64} placeholder="仅字母、数字、连字符和下划线"
          autoComplete="off" spellCheck={false} onChange={e=>edit({...draft,kind,target:e.target.value.trim()})}/></label>
        {!!target&&!validTarget(target)&&<p className="br-warning">请以字母或数字开头，不要使用手机号或连续长串数字。</p>}
        {reports&&<ComputerReport key={job+':'+caseId+':'+kind} sessionRev={sessionRev} limit={300} selected={report} current={text}
          use={(value,ref)=>write(value,ref)}/>}
        <label><span className="br-line">允许披露的内容<small>{text.length} / 300</small></span>
          <textarea aria-label="允许披露的内容" rows={3} maxLength={300} value={text} placeholder="只写办理所需的信息，至少 4 个字。"
            onChange={e=>write(e.target.value,report)}/>
        </label>
        {changedTarget&&<div className="br-warning">这段文字原先用于 {forTarget}。请核对新编号和正文。
          <button className="text-button" disabled={!validTarget(target)} onClick={()=>edit({...draft,forTarget:target})}>确认文字适用于 {target}</button>
        </div>}
        {clean!==text.trim()&&<div className="br-masked"><strong>遮盖后将预览</strong><p>{clean}</p></div>}
        {(/[<>]/.test(clean)||clean.length>300)&&<p className="br-warning">请去除尖括号，确保遮盖后的正文不超过 300 字。</p>}
        <p className="br-private"><LockKeyhole size={14}/>仅辅助遮盖常见电话、长号码、邮箱和网址。请自行核对姓名、内部标识和商业信息。</p>
        {sourceRequired&&!job&&<small>{reports?'请关联已完成调查的职责，或填入报告片段。':'请先关联已完成调查的职责。'}</small>}
        <button className="btn primary" disabled={!ready} onClick={()=>preview({op:'preview',job:job||undefined,rev:selected?.rev,
          caseId:caseId||undefined,kind,target,message:clean,report})}>生成预览，不发送 <ArrowRight size={15}/></button>
      </>}
    </fieldset>
  </section>
}
