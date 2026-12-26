import {useState} from 'react'
import {ArrowUpRight,BookmarkPlus,Check,CheckCircle2,ChevronLeft,CircleAlert,Clock3,Download,FileDown,Pause,ShieldCheck,Trash2,TriangleAlert} from 'lucide-react'
import {modes,type Run,type StudioCommand,type StudioState} from '../shared/kernel.ts'
import {StudioFollowup} from './StudioFollowup.tsx'
import {SelectionReference} from './StudioSelection.tsx'
import {referencePattern,reportReferences,reportText,sourceLink} from '../shared/report-references.ts'
import {Overlay} from './ui.tsx'
import {ResultComparison} from './ResultComparison.tsx'
import type {Actor} from '../shared/flows.ts'
import {ongoing,statusLabel,timeLabel} from './studio-client.ts'

export type Command=(c:StudioCommand|import('../shared/studio-watch.ts').WatchCommand,success?:string)=>Promise<boolean>
export function Result({text}:{text:string}){
  let data:unknown
  try{data=JSON.parse(text)}catch{/* show verbatim */}
  if(data&&typeof data==='object'){
    const rows=Array.isArray(data)?data:[data]
    if(rows.length>0&&rows.length<=150&&rows.every(r=>r&&typeof r==='object'&&!Array.isArray(r)&&Object.values(r).every(v=>typeof v!=='object'||v===null))){
      const keys=Array.from(new Set(rows.flatMap(row=>Object.keys(row))))
      if(keys.length>0&&keys.length<=10)return <div className="st-grid-result" tabIndex={0}>
        <table><thead><tr>{keys.map(h=><th key={h}>{h}</th>)}</tr></thead><tbody>
          {rows.map((r,i)=><tr key={i}>{keys.map(k=><td key={k}>{Object.hasOwn(r,k)&&r[k]!=null?String(r[k]):'—'}</td>)}</tr>)}
        </tbody></table></div>
    }
  }
  return <pre className="st-output">{text}</pre>
}
const download=(r:Run)=>{
  const source=r.computed??reportText(r)
  if(!source)return
  const a=document.createElement('a')
  const url=URL.createObjectURL(new Blob([source],{type:r.computed?'application/json':'text/plain;charset=utf-8'}))
  a.href=url;a.download='Nexus-'+r.id.slice(0,8)+(r.computed?'.json':'.txt')
  a.click()
  setTimeout(()=>URL.revokeObjectURL(url),2000)
}
type Props={actor:Actor;revision:number;error:string;r:Run;original?:string;online:boolean;catalog:StudioState;command:Command;back:()=>void;edit:(code:string)=>void;busy:boolean;remove:()=>void}
function ReportAnswer({r,original,revision,catalog}:Pick<Props,'r'|'original'|'revision'|'catalog'>){
  const [show,setShow]=useState('')
  const refs=reportReferences(r)
  if(!refs.length)return <p className="st-response">{r.answer}</p>
  const active=refs.find(x=>x.key===show)
  const parts=r.answer!.split(new RegExp('('+referencePattern.source+')','g'))
  return <>
    <p className="st-response">{parts.map((part,i)=>{
      const ref=refs.find(x=>x.key===part)
      return ref?<button key={i} type="button" className="st-cite" aria-haspopup="dialog"
        aria-label={'核对依据 · '+ref.label} onClick={()=>setShow(ref.key)}>{ref.label}</button>:part
    })}</p>
    {active&&<Overlay title={'核对依据 · '+active.label} sub={timeLabel(active.at??r.started)+' · 执行记录 '+r.id.slice(0,8)} close={()=>setShow('')}>
      <section className="st-reference st-stack">
        <strong>{active.title}</strong>
        {active.key==='[D]'&&r.mode==='summarize'&&r.dataVersion&&catalog.jobs.some(j=>j.id+'@'+j.rev===r.dataVersion)?
          <SelectionReference revision={revision} version={r.dataVersion}/>:
          active.key==='[D]'&&r.source==='本次提供的资料'?
          original?<><blockquote>{original}</blockquote><small>来自仍在打开的委托表单。编辑或刷新后，这里将不再显示原文。</small></>:
            <p>资料由提交委托时提供。此页没有保留输入原文，请打开原件核实。</p>:
          <p>{active.detail}</p>}
        {active.key==='[C]'&&r.computed&&<Result text={r.computed}/>}
        {active.link&&<>
          <small>这里显示当时读取的片段。外部网页的内容可能已更新。</small>
          <a href={active.link} target="_blank" rel="noopener noreferrer">查看原文 · {new URL(active.link).hostname} <ArrowUpRight size={14}/></a>
        </>}
      </section>
    </Overlay>}
  </>
}
function ManualReview({r,command,busy}:Pick<Props,'r'|'command'|'busy'>){
  const [outcome,choose]=useState<'recorded'|'absent'|''>('')
  const [evidence,note]=useState('')
  if(r.verification){
    const v=r.verification
    return <section className="st-stack st-verified">
      <h3>人工核实记录</h3>
      <strong>{v.outcome==='recorded'?'已在原服务查到记录':'原服务确认没有办理记录'}</strong>
      <p>{v.evidence}</p>
      <small>{timeLabel(v.at)} 由本人登记。外部服务未返回可校验的回执。</small>
    </section>
  }
  if(r.status!=='unknown')return null
  return <form className="st-stack st-verified" onSubmit={e=>{
    e.preventDefault()
    if(outcome)void command({op:'verify',id:r.id,rev:r.rev,outcome,evidence:evidence.trim()},'已保存核实记录，未重新调用。')
  }}>
    <h3>去原服务核对后再登记</h3>
    <small>按工具、参数和请求时间核实。在得到明确答复前，可以先离开，管家会保留待核实提醒。</small>
    <label>核实结果<select required value={outcome} onChange={e=>choose(e.target.value as typeof outcome)}>
      <option value="">请先到原服务核实</option>
      <option value="recorded">原服务有这条记录</option>
      <option value="absent">原服务确认没有办理记录</option>
    </select></label>
    <label>核实依据<textarea required minLength={4} maxLength={400} value={evidence} rows={2} onChange={e=>note(e.target.value)}
      placeholder="填写原服务记录号或确认依据，勿粘贴密码、令牌等凭据"/></label>
    <div className="actions-row"><button disabled={busy||!outcome||evidence.trim().length<4} className="btn primary">保存核实记录</button>
      <small>仅保留本人核对结果，不会再次调用工具。</small></div>
  </form>
}
export function StudioReport({actor,revision,r,command,back,edit,busy,remove,error,original,catalog,online}:Props){
  const [save,setSave]=useState(false)
  const [title,setTitle]=useState(r.goal.slice(0,44))
  const [description,setDescription]=useState('')
  const [reviewed,setReviewed]=useState(false)
  const stamp={id:r.id,rev:r.rev}
  const complete=r.status==='done'&&!r.issue
  const waiting=ongoing(r.status)
  const sending=r.trace.some(x=>x.tool==='mcp')
  return <article className="panel st-report">
    <div className="st-line">
      <button className="st-link" onClick={back}><ChevronLeft size={16}/>返回委托</button>
      <span role="status" className={'st-state '+r.status}>{statusLabel[r.status]}</span>
    </div>
    <div><h2>{r.goal}</h2><p className="st-muted">{modes[r.mode]} · {r.source} · {timeLabel(r.started)} · {r.model==='rules'?'无需模型':r.model+' · 已调用 '+(r.modelCalls??0)+' 次'}</p></div>
    {r.approval&&<div className="st-approval">
      <h3><ShieldCheck size={18}/>{r.status==='approval'?'请确认本次调用':'核准范围'}</h3>
      <p>{r.approval.target}</p><b>{r.approval.tool}</b><pre>{r.approval.args}</pre>
      {r.status==='approval'&&<>
        <p>请核对全部参数。该工具可能修改企业数据。确认将在 {timeLabel(r.approval.expires)} 过期。</p>
        <button disabled={busy} className="btn primary" onClick={()=>void command({op:'approve',...stamp})}>确认并调用一次</button>
      </>}
    </div>}
    {r.issue&&<div className="st-issue"><TriangleAlert size={18}/>{r.issue}</div>}
    <ManualReview r={r} command={command} busy={busy}/>
    {waiting&&<div className="st-line st-progress">
      <span>{r.status==='approval'?'尚未调用工具':r.trace.at(-1)?.title??'正在取回进度'}</span>
      {!sending&&<button disabled={busy} className="btn" onClick={()=>void command({op:'cancel',...stamp})}><Pause size={14}/>{r.status==='approval'?'放弃调用':'停止任务'}</button>}
    </div>}
    {(r.answer||r.computed)&&!waiting&&<section className="st-stack">
      <h3>{r.mode==='mcp'?'服务回执':complete?'处理结果':'已产生的中间结果'}</h3>
      {r.answer&&<ReportAnswer r={r} original={original} revision={revision} catalog={catalog}/>}
      {r.computed&&<Result text={r.computed}/>}
      {r.hint&&<p className="st-muted">{r.hint}</p>}
      {complete&&r.previousTrial&&<ResultComparison key={r.previousTrial.id} actor={actor} revision={revision} run={r}/>}
      {complete&&r.repeatedVersions&&r.code&&!r.skill&&<aside className="st-repeat" aria-label="重复分析建议">
        <BookmarkPlus size={18}/>
        <div><strong>下次可以直接换资料运行</strong>
          <p>近 30 天内，同一段程序已处理 {r.repeatedVersions} 个版本的输入，字段和核对样例一致。
            {r.columns?.length?'使用字段为 '+r.columns.join('、')+'。':''}检查程序和结果后可保存到我的工具。</p>
          <small>只保留程序和已确认的样例。持续复算需要另选文件并授权。</small>
        </div>
      </aside>}
      {complete&&<div className="actions-row">
        {r.code&&!r.skill&&<button disabled={busy} className="btn primary" onClick={()=>setSave(true)}><BookmarkPlus size={15}/>保存为工具</button>}
        {r.skill&&<span className="st-ok"><Check size={14}/>工具 · {r.skill}</span>}
        {online&&<StudioFollowup r={r} actor={actor} revision={revision} catalog={catalog} original={original} disabled={busy}/>}
        {r.artifact?<a className="btn" href="#/assistant?computer=1"><FileDown size={15}/>打开工作区</a>:
          <button className="btn" disabled={busy} onClick={()=>void command({op:'export',...stamp},'报告已写入管家电脑。')}><FileDown size={15}/>存到工作区</button>}
        <button className="btn" onClick={()=>download(r)}><Download size={15}/>下载结果</button>
      </div>}
      {r.artifact&&<small>已保存为 {r.artifact.name}</small>}
    </section>}
    {r.code&&<details open={r.status==='failed'}>
      <summary>查看实际运行的程序</summary>
      <pre className="st-code">{r.code}</pre>
      <button className="st-link" onClick={()=>edit(r.code!)}>修改后重新试跑 <ArrowUpRight size={14}/></button>
    </details>}
    {r.trace.length>0&&<section>
      <h3>执行记录</h3>
      <ol className="st-track">{r.trace.map((e,i)=><li key={i} className={e.status}>
        <span>{e.status==='ok'?<CheckCircle2/>:e.status==='wait'?<Clock3/>:<CircleAlert/>}</span>
        <div><strong>{e.title}</strong><small>{timeLabel(e.at)}</small><p>{e.detail}</p>
          {e.tool==='research'&&e.status==='ok'&&sourceLink(e.source)&&<a href={sourceLink(e.source)} target="_blank" rel="noopener noreferrer">查看原文 <ArrowUpRight size={13}/></a>}</div>
      </li>)}</ol>
    </section>}
    {!waiting&&r.status!=='unknown'&&<div className="st-line st-end"><span>记录号 {r.id.slice(0,8)}</span><button className="st-link st-danger" disabled={busy} onClick={remove}><Trash2 size={14}/>删除记录</button></div>}
    {save&&<Overlay title="核对后保存为个人工具" close={()=>setSave(false)} wide>
      <form className="st-stack st-consent" onSubmit={async e=>{
        e.preventDefault()
        if(reviewed&&await command({op:'save',...stamp,title,description},'已保存，可换资料重跑。'))setSave(false)
      }}>
        {error&&<div role="alert" className="st-issue">{error}</div>}
        <label>工具名<input required maxLength={68} value={title} onChange={e=>setTitle(e.target.value)}/></label>
        <label>使用说明<textarea rows={2} value={description} placeholder="适用的数据、口径和限制" maxLength={640} onChange={e=>setDescription(e.target.value)}/></label>
        <p>已用字段 · {r.columns?.join('、')||'原始文本'}　独立核对样例 · {r.checks||0}</p>
        <pre className="st-code">{r.code}</pre>
        <label className="st-check"><input required type="checkbox" checked={reviewed} onChange={e=>setReviewed(e.target.checked)}/>我已检查程序和结果，同意保留程序及本次核对样例。</label>
        <div className="actions-row end"><button type="button" className="btn" onClick={()=>setSave(false)}>取消</button><button className="btn primary" disabled={!reviewed||busy||!title.trim()}>确认保存</button></div>
      </form>
    </Overlay>}
  </article>
}
