import {ArrowUpRight,CheckCircle2,CircleX,Clock3,FileCheck2,FilePenLine,LockKeyhole,Send} from 'lucide-react'
import {actionLabels,statusLabels,type ReceiptView,type BridgeState} from '../shared/bridge.ts'
import {reportLabel} from './ComputerReport.tsx'
import {Overlay} from './ui.tsx'

export const when=(at:string)=>new Date(at).toLocaleString('zh-CN',{
  month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false
})
export const approvable=(item:ReceiptView['entry'])=>item.currentService&&item.previewReady&&item.status==='preview'&&
  !!item.message&&Date.parse(item.expires)>Date.now()
export type ReceiptCommand={id:string;rev:number}&(
  {op:'cancel'}|{op:'check';resume?:true}|{op:'approve';confirmed:true})

export function Approval({entry,service,close,submit}:{
  entry:ReceiptView['entry'];service:string;close:()=>void;submit:(command:ReceiptCommand)=>void
}){
  return <Overlay title="确认本次提交？" close={close}>
    <div className="br-confirm">
      <dl className="br-summary">
        <div><dt>接收服务</dt><dd>{service}</dd></div>
        <div><dt>办理动作</dt><dd>{actionLabels[entry.kind]}</dd></div>
        <div><dt>{entry.kind==='ticket_note'?'工单编号':'客户编号'}</dt><dd>{entry.target}</dd></div>
      </dl>
      <div className="br-message"><strong>提交正文</strong><p>{entry.message}</p></div>
      <div className="br-metadata">动作号 <code>{entry.id}</code></div>
      <p className="br-private"><LockKeyhole size={15}/>另附内容摘要值，用于核验回执。职责、报告原件和文件名不会随请求发送。</p>
      <p className="br-warning">确认后仅提交一次，无法在这里撤回。若结果不明，允许后台在本设备登录有效期间定期按原动作号查询。</p>
      <div className="actions-row end">
        <button className="btn" onClick={close}>取消</button>
        <button className="btn primary" disabled={!approvable(entry)} onClick={()=>{
          if(approvable(entry))submit({op:'approve',id:entry.id,rev:entry.rev,confirmed:true})
        }}>确认提交一次</button>
      </div>
    </div>
  </Overlay>
}

function Steps(){
  return <ol className="br-steps" aria-label="办理流程">
    <li><FilePenLine size={18}/><div><b>先核对预览</b><p>预览留在本岗，10 分钟内可以批准或作废。</p></div></li>
    <li><Send size={17}/><div><b>由你确认提交</b><p>核对服务、业务编号和正文。提交后不能在这里撤回。</p></div></li>
    <li><FileCheck2 size={18}/><div><b>按原号查回执</b><p>没有明确结果时只查询，不重复提交。业务是否办结还要看原系统。</p></div></li>
  </ol>
}

function Receipt({item:a}:{item:ReceiptView['entry']}){
  if(!a.receipt)return null
  if(a.status==='confirmed')return <strong className="br-line br-success"><CheckCircle2 size={16}/>核实凭证 {a.receipt}</strong>
  if(a.status==='rejected')return <strong className="br-line br-rejected"><CircleX size={16}/>拒绝凭证 {a.receipt}</strong>
  return <strong className="br-line br-processing"><Clock3 size={16}/>受理编号 {a.receipt}</strong>
}

type Props={
  state:BridgeState;busy:boolean;selected:string;marked:React.RefObject<HTMLElement|null>
  review:(item:ReceiptView['entry'])=>void;send:(command:ReceiptCommand)=>void;events:()=>void
}
type CardProps=ReceiptView&Pick<Props,'busy'|'review'|'send'>&{marked?:Props['marked'];current?:boolean}
export function ReceiptCard({entry:a,service,origin,busy,current,marked,review,send}:CardProps){
  const preview=a.status==='preview'
  const expired=preview&&Date.parse(a.expires)<=Date.now()
  const active=!!service&&a.currentService
  const pending=a.status==='pending'||a.status==='unknown'
  const status=expired?'预览已过期':preview&&!approvable(a)?'不可批准':statusLabels[a.status]
  return <article className="br-entry" ref={current?marked:undefined}
    tabIndex={current?-1:undefined} aria-current={current||undefined}>
    <div className="br-line br-entry-title">
      <strong>{actionLabels[a.kind]} · {a.target}</strong>
      <span className={'br-badge '+a.status} role="status">{status}</span>
    </div>
    <div className="br-destination">
      <span>{active?service:'原服务当前不可用'}</span> <time dateTime={a.updated}>{when(a.updated)} 更新</time>
    </div>
    <p className="br-content">{a.message||'原职责已撤销或移除，正文已清除。'}</p>
    {a.report&&<small>本地依据 {reportLabel(a.report)} · 文件名和版本不会提交</small>}
    <div className="br-metadata">动作号 <code>{a.id}</code></div>
    <Receipt item={a}/>
    {a.note&&<small>{a.note}</small>}
    {preview&&<p className="br-guidance">{approvable(a)
      ?'尚未发送。请在 '+when(a.expires)+' 前核对并批准。'
      :expired?'未提交。请重新核对并生成预览。':'未提交。原服务、授权或依据已变化，请先作废再重新核对。'}</p>}
    {a.status==='sending'&&<p className="br-guidance">已登记提交，等待回执。请勿再次发起。</p>}
    {a.status==='rejected'&&<p className="br-guidance">本次办理未获接受。请先到原系统核实原因。</p>}
    {pending&&a.message&&<p className="br-guidance">
      {!active?'请先联系管理员核对原服务和授权。':origin?.paused?'原职责已暂停。恢复后再核对回执。':
        a.checking?'正在按原动作号核对回执，请稍候。':
        a.autoCheck===false?'后台核对已停止。按原号核对只查一次。另行授权后会立即查询，并在本设备登录有效期间定期核对，直到收到最终回执。':
        '请等待后台核对，或按原动作号主动查询。查询不会重复提交。'}
    </p>}
    <div className="br-line br-entry-actions">
      {preview&&<>
        {approvable(a)&&<button className="btn primary" disabled={busy} onClick={()=>review(a)}>核对并批准</button>}
        <button className="btn" disabled={busy} onClick={()=>send({op:'cancel',id:a.id,rev:a.rev})}>作废</button>
      </>}
      {pending&&a.message&&active&&!origin?.paused&&<>
        <button className="btn" disabled={busy||a.checking}
          onClick={()=>send({op:'check',id:a.id,rev:a.rev})}>按原号核对</button>
        {a.autoCheck===false&&<button className="btn" disabled={busy||a.checking}
          onClick={()=>send({op:'check',id:a.id,rev:a.rev,resume:true})}>授权并恢复后台核对</button>}
      </>}
      {origin&&a.message&&<a className="text-button" href={'#/live?job='+encodeURIComponent(origin.id)}>原职责 <ArrowUpRight size={14}/></a>}
    </div>
  </article>
}

export function Receipts({state,busy,selected,marked,review,send,events}:Props){
  const {service,outbox,jobs}=state
  const available=outbox.some(a=>a.id===selected)
  return <section className="panel br-panel br-out" aria-label="预览与办理结果">
    <div className="br-line"><h2>预览与办理结果</h2>
      {outbox.length>0&&<small>待处理和近期记录共 {outbox.length} 条</small>}
    </div>
    {selected&&!available&&<p role="status" className="br-warning">当前岗位的最近记录中找不到这项办理，请核对身份和动作号。</p>}
    {!outbox.length?<><Steps/>
      <button className="text-button br-event-link" onClick={events}>接收企业系统的状态更新 <ArrowUpRight size={14}/></button>
    </>:<small>只有企业系统返回匹配的确认凭证，才显示「回执已核实」。工单办结或客户回复需另行核实。</small>}
    {outbox.map(a=><ReceiptCard key={a.id} entry={a} service={service?.name}
      origin={a.job?jobs.find(j=>j.id===a.job):undefined}
      busy={busy} current={selected===a.id} marked={marked} review={review} send={send}/>)}
  </section>
}

export function Audit({state,reopen}:{state:BridgeState;reopen:(id:string)=>void}){
  const actions=new Set(state.outbox.map(a=>a.id))
  return <section className="panel br-panel"><h2>本岗位最近 60 条操作</h2>
    <small>按时间从新到旧排列。可按动作号打开仍在最近记录中的办理。</small>
    {state.audit.length?state.audit.map((a,i)=><div className="br-audit" key={a.at+i}>
      <time dateTime={a.at}>{when(a.at)}</time><span>{a.detail}</span>
      {actions.has(a.ref)?<a href={'#/bridge?action='+encodeURIComponent(a.ref)} onClick={e=>{
        if(!e.metaKey&&!e.ctrlKey&&!e.shiftKey&&!e.altKey&&location.hash===e.currentTarget.hash)reopen(a.ref)
      }}><code>{a.ref}</code> <ArrowUpRight size={14}/></a>:<code>{a.ref}</code>}
    </div>):<p>还没有操作。签发接收令牌、收到状态变化或预览办理后，记录会显示在这里。</p>}
  </section>
}
