import {useEffect,useRef,useState} from 'react'
import {ArrowUpRight,BellDot,LockKeyhole,ShieldCheck} from 'lucide-react'
import {eventLabels,type BridgeState} from '../shared/bridge.ts'
import {Overlay} from './ui.tsx'
import {validTarget} from './BridgeSend.tsx'
import {when} from './BridgeReceipts.tsx'
import {NexusSelect,NexusOption} from './NexusSelect.tsx'


export type AccessCommand={op:'issue';job:string;rev:number;target:string;confirmed:true}|{op:'revoke';id:string}
type Props={
  state:BridgeState;initialJob:string;busy:boolean;secret:BridgeState['issued'];hide:()=>void
  send:(command:AccessCommand)=>void
}
type Review={command:AccessCommand;previous?:string;job:string;rev:number}

function Scope(){
  return <div className="br-scope">
    <strong>每项职责只绑定一个业务编号</strong>
    <p>本机连接程序只可传入业务编号、事件号、版本和状态。新版本会提前复查关联职责，不能读取底稿、批准办理或自动结案。</p>
    <details><summary>供管理员接入的回调接口</summary>
      <p><code>POST /v1/bridge/events</code></p>
      <p>仅接受本机程序直接提交。使用接收令牌，事件版本须递增。令牌有效期 7 天，更换后旧令牌立即失效。</p>
    </details>
  </div>
}

export function BridgeEvents({state,initialJob,busy,secret,hide,send}:Props){
  const {jobs,inbox,keys}=state
  const [job,setJob]=useState(initialJob)
  const [source,setSource]=useState('')
  const [review,setReview]=useState<Review>()
  const selected=jobs.find(j=>j.id===job)
  const access=keys.find(k=>k.job===job)
  const scope=useRef<HTMLButtonElement>(null)
  const reveal=useRef<HTMLDivElement>(null)
  const stale=!!review&&(review.previous!==access?.id||review.job!==selected?.id||review.rev!==selected.rev)
  useEffect(()=>{if(secret)reveal.current?.focus()},[secret])
  const choose=(id:string)=>{setJob(id);setSource('');setReview(undefined);hide()}
  const issue=()=>{
    if(!selected||selected.paused||!validTarget(source))return
    setReview({previous:access?.id,job,rev:selected.rev,
      command:{op:'issue',job,rev:selected.rev,target:source,confirmed:true}})
  }
  return <div className={'br-layout'+(!jobs.length?' br-alone':'')}>
    <section className="panel br-panel">
      <h2><BellDot size={18}/>让业务变化触发复查</h2>
      <Scope/>
      {!jobs.length?<div className="br-next">
        <p>请先建立一项调查，再设置要接收哪个业务编号的更新。</p>
        <a className="btn primary" href="#/live">前往主动调查 <ArrowUpRight size={14}/></a>
      </div>:<fieldset disabled={busy}>
        <label>关联职责<NexusSelect ref={scope} aria-label="关联职责" value={selected?.id||''} onChange={e=>choose(e.target.value)}>
          <NexusOption value="">选择本人职责</NexusOption>
          {jobs.map(j=><NexusOption value={j.id} key={j.id}>{j.goal}</NexusOption>)}
        </NexusSelect></label>
        {selected&&<>
          {access&&<div className="br-binding">
            <strong>已绑定 {access.target}</strong>
            <small>{when(access.expires)} 到期</small>
            <button className="text-button" onClick={()=>setReview({job,rev:selected.rev,previous:access.id,
              command:{op:'revoke',id:access.id}})}>撤销令牌</button>
          </div>}
          {stale&&<p className="br-warning" role="status">授权或职责已变化，本次未执行。请核对最新接收范围。</p>}
          {secret&&secret.id===access?.id&&<div className="br-reveal" ref={reveal} tabIndex={-1}>
            <strong role="status">接收令牌仅本次显示</strong>
            <small>请交给获准的本机连接程序，不要粘贴到聊天或网页。</small>
            <input readOnly aria-label="本机回调令牌" value={secret.secret} spellCheck={false} autoComplete="off" onFocus={e=>e.target.select()}/>
            <button className="text-button" onClick={hide}>我已保存，隐藏</button>
          </div>}
          {selected.paused?<p className="br-warning">原职责已暂停，请恢复后再接收新事件。</p>:<>
            <label>允许接收的业务编号<input aria-label="允许接收的业务编号" maxLength={64}
              placeholder="仅字母、数字、连字符和下划线" autoComplete="off" value={source} onChange={e=>setSource(e.target.value.trim())}/></label>
            {source&&!validTarget(source)&&<p className="br-warning">请以字母或数字开头，不要使用手机号或连续长串数字。</p>}
            <button className="btn primary" disabled={!validTarget(source)} onClick={issue}>
              {access?'更换令牌':'生成接收令牌'}
            </button>
          </>}
          <a className="text-button" href={'#/live?job='+encodeURIComponent(job)}>查看对应职责 <ArrowUpRight size={14}/></a>
        </>}
      </fieldset>}
    </section>
    {(jobs.length>0||inbox.length>0)&&<section className="panel br-panel">
      <h2>本岗接收范围</h2>
      {!keys.length?<p className="br-help">还没有绑定业务编号。选择职责并签发接收令牌后，授权范围会显示在这里。</p>
        :keys.map(key=>{
          const bound=jobs.find(j=>j.id===key.job)
          return <div className="br-bound" key={key.id}>
            <div><strong>{key.target}</strong> · {bound?.paused?'已暂停':'已授权'}<small>{when(key.expires)} 到期</small></div>
            <p>{bound?.goal}</p>
            {bound&&<button className="text-button" onClick={()=>{choose(key.job);scope.current?.focus()}}>管理接收范围</button>}
          </div>
        })}
      <h2 className="br-section-title">企业系统发来的更新</h2>
      {!inbox.length?<small>收到更新后，这里会显示业务编号、状态和版本。重复事件和旧版本的处理结果可在「审计记录」查看。</small>:<>
        <small>通知可能合并处理，也可能因职责变更而停止。实际复查结果请查看对应职责，是否办结仍需核实业务凭证。</small>
        {inbox.map(e=><article className="br-entry" key={e.job+':'+e.target+':'+e.event}>
          <div className="br-line br-entry-title"><strong>{e.target} · {eventLabels[e.state]}</strong>
            <span className="br-badge">{e.processed?'通知已处理':'待复查'}</span></div>
          <small>{when(e.at)} · 事件 {e.event} · 版本 {e.version}</small>
          <a className="text-button" href={'#/live?job='+encodeURIComponent(e.job)}>查看对应职责 <ArrowUpRight size={14}/></a>
        </article>)}
      </>}
    </section>}
    {review&&!stale&&selected&&<Overlay title={review.command.op==='issue'?'授权接收 7 天的业务更新？':'撤销接收令牌？'} close={()=>setReview(undefined)}>
      <div className="br-confirm">
        <dl className="br-summary">
          <div><dt>关联职责</dt><dd>{selected.goal}</dd></div>
          <div><dt>业务编号</dt><dd>{review.command.op==='issue'?review.command.target:access?.target}</dd></div>
        </dl>
        {review.command.op==='issue'?<>
          <p className="br-private"><ShieldCheck size={16}/>只接收这个编号的状态更新，允许提前复查。令牌无法读取职责或提交办理。</p>
          <p className="br-warning">新令牌只显示一次。签发后，该职责此前的令牌立即失效。</p>
        </>:<p className="br-private"><LockKeyhole size={16}/>撤销后，原令牌无法再提交新事件。已收到的更新会保留。</p>}
        <div className="actions-row end">
          <button className="btn" onClick={()=>setReview(undefined)}>取消</button>
          <button className="btn primary" disabled={busy} onClick={()=>{setReview(undefined);setSource('');send(review.command)}}>
            {review.command.op==='issue'?'确认签发':'确认撤销'}
          </button>
        </div>
      </div>
    </Overlay>}
  </div>
}
