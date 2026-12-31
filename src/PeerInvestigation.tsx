import {useRef,useState} from 'react'
import {ChevronDown,FileSearch,LockKeyhole,RotateCcw,Sparkles} from 'lucide-react'
import type {PeerAttempt,PeerSource,PeerWork} from '../shared/peer-work.ts'
import type {Actions,Ticket} from './PeerPanel.tsx'
import {time} from './HandoffScope.tsx'
import {NexusSelect,NexusOption} from './NexusSelect.tsx'


export const sources={
  question:'仅本条问答',
  project:'问答 + 本机项目模块与 Git 摘要',
  runtime:'问答 + 本岗任务统计',
  both:'问答 + 项目模块、Git 摘要和任务统计',
} satisfies Record<PeerSource,string>

// Retain an uncertain click only in its form. A confirmed new investigation
// gets a fresh ID even when the user deliberately selects the same scope.
type Submission=Extract<Parameters<Actions['send']>[0],{op:'investigate'|'delegate'|'permit'}>
export function usePeerSubmission(send:Actions['send']){
  const pending=useRef<{key:string;attempt:PeerAttempt}|undefined>(undefined)
  return async(cmd:Submission)=>{
    const key=JSON.stringify(cmd)
    if(pending.current?.key!==key)pending.current={key,attempt:{id:crypto.randomUUID(),issuedAt:Date.now()}}
    const ok=await send({...cmd,attempt:pending.current.attempt})
    if(ok)pending.current=undefined
    return ok
  }
}

function Scope({source,change}:{source:PeerSource;change:(v:PeerSource)=>void}){
  return <label className="live-field">交给 Codex 的资料
    <NexusSelect value={source} onChange={e=>change(e.target.value as PeerSource)}>
      {Object.entries(sources).map(([key,value])=><NexusOption value={key} key={key}>{value}</NexusOption>)}
    </NexusSelect>
  </label>
}

export function Delegate({peers,busy,send}:Actions&{peers:string[]}){
  const submit=usePeerSubmission(send)
  const [from,setFrom]=useState('')
  const [source,setSource]=useState<PeerSource>('question')
  const [receipt,setReceipt]=useState(false)
  const selected=peers.includes(from)?from:''
  const mode=source!=='question'&&receipt?'receipt':'review'
  return <fieldset disabled={busy} className="peer-delegate">
    <div className="peer-fields">
      <label className="live-field">接收谁的下一条问题
        <NexusSelect value={selected} onChange={e=>{setFrom(e.target.value);setReceipt(false)}}>
          <NexusOption value="">选择队友的管家</NexusOption>
          {peers.map(name=><NexusOption key={name} value={name}>{name}</NexusOption>)}
        </NexusSelect>
      </label>
      <Scope source={source} change={value=>{setSource(value);setReceipt(false)}}/>
    </div>
    <small>授权后 8 小时内，管家只处理这位队友的一条新问题。所选资料会联网交给 Codex，消耗本机账号额度。关闭网页后请保持 Nexus 运行。</small>
    {source!=='question'&&<label className="peer-opt">
      <input type="checkbox" checked={receipt} onChange={e=>setReceipt(e.target.checked)}/>
      <span>同时允许自动发回{source==='project'?'近 7 天 Git 提交数':source==='runtime'?'本岗执行中心任务数和主动调查数':'近 7 天 Git 提交数、本岗执行中心任务数和主动调查数'}
        <small>只回传能核实的统计数字。项目压缩包没有 Git 历史时，无法统计提交数。模型草稿不会自动发给队友。</small>
      </span>
    </label>}
    <button className="btn primary" disabled={!selected}
      onClick={()=>void submit({op:'delegate',from:selected,source,mode})}>
      <Sparkles size={15}/>{mode==='receipt'?'授权一次调查并回传统计':'授权一次调查，仅留草稿'}
    </button>
  </fieldset>
}

const status={
  waiting:'等对方答复后再复核',queued:'等待 Codex 处理',running:'Codex 正在核对',
  confirming:'调查已完成，等待中继核对工单',failed:'未能完成',ready:'本地结果',sending:'正在回传统计',sent:'已回传统计',
} satisfies Record<PeerWork['status'],string>

// An offline mailbox cannot confirm the original text. Keep local cancellation
// available without displaying cached questions or model results.
export function OfflineWork({work,send,busy}:Actions&{work:PeerWork[]}){
  const active=work.filter(w=>['waiting','queued','running','confirming','sending'].includes(w.status))
  if(!active.length)return null
  return <section className="ho-preview">
    <b>本机仍有 {active.length} 项任务</b>
    {active.some(w=>w.status==='confirming')&&<small>结果暂存在本机。重连后会核对原工单和授权，无需重新调查。</small>}
    {active.map(w=><div key={w.id} className="ho-line">
      <small id={'offline-work-'+w.id}>工单 {w.id.slice(0,6)} · {w.status==='sending'?'等待核对回执是否送达':status[w.status]} · {time(w.updated)} · {w.mode==='receipt'?'自动回传统计':sources[w.source]}</small>
      <button className="text-button ho-danger" aria-describedby={'offline-work-'+w.id} disabled={busy}
        onClick={()=>void send({op:'discard',id:w.id})}>取消本机任务</button>
    </div>)}
    <small>取消后不会继续处理或重发。已送达的内容无法收回。</small>
  </section>
}

export function Investigation({item,work,own,busy,send}:Actions&{item:Ticket;work?:PeerWork;own:boolean}){
  const submit=usePeerSubmission(send)
  const [source,setSource]=useState<PeerSource>(work?.source??'question')
  const [choosing,setChoosing]=useState(false)
  const waiting=own&&item.status==='pending'
  const action=waiting?'收到后自动复核':own?'复核答复':'调查并拟答'
  const canStart=own||item.status==='pending'
  const completed=work?.status==='ready'||work?.status==='sent'
  const canChoose=canStart&&(!work||work.status==='failed'||completed)
  async function start(){
    if(await submit({op:'investigate',id:item.id,source}))setChoosing(false)
  }
  if(!work&&!canStart)return null
  return <div className="peer-work">
    {work&&<section className={'peer-report '+work.status} aria-label="本机管家处理结果">
      <div className="ho-line">
        <b className="live-with-icon" role="status"><FileSearch size={16}/>{status[work.status]}</b>
        <small>{work.automatic?'后台授权 · ':''}{sources[work.source]} · {time(work.updated)}</small>
      </div>
      {work.status==='waiting'&&<small>工单到期前，收到答复后会用所选资料调用一次 Codex。请保持 Nexus 运行。</small>}
      {work.error&&<p role="alert" className="ho-error">{work.error}</p>}
      {work.findings&&<p>{work.findings}</p>}
      {own&&work.draft&&work.findings!==work.draft&&<p>{work.draft}</p>}
      {!!work.refs?.length&&<details className="peer-refs">
        <summary><LockKeyhole size={14}/>本地依据 · {work.refs.length} 条<ChevronDown size={15}/></summary>
        <ul>{work.refs.map((ref,i)=><li key={i}>{ref}</li>)}</ul>
      </details>}
      {work.mode==='receipt'&&!completed&&work.status!=='failed'&&
        <small>已授权向 {item.from} 自动回传统计数字。取消不能收回已发出的内容。</small>}
      {work.status==='ready'&&!own&&<small>调查结果仅本机可见。核对下方草稿后再发送。</small>}
      <div className="ho-tools">
        {canChoose&&!choosing&&<button className="text-button" disabled={busy}
          onClick={()=>{setSource(work.source);setChoosing(true)}}><RotateCcw size={14}/>重新{own?'复核':'调查'}</button>}
        <button className="text-button ho-danger" disabled={busy} onClick={async()=>{
          if(await send({op:'discard',id:item.id}))setChoosing(false)
        }}>{completed||work.status==='failed'?'清除本地结果':work.status==='waiting'?'取消自动复核':'取消处理'}</button>
      </div>
    </section>}
    {canChoose&&!work&&!choosing&&<button className="btn peer-choose" disabled={busy} onClick={()=>setChoosing(true)}>
      <Sparkles size={15}/>{action}</button>}
    {canChoose&&choosing&&<fieldset className="peer-options" disabled={busy}>
      <Scope source={source} change={setSource}/>
      <small>{waiting?'工单到期前收到答复时，管家会将':'管家会将'}以上资料联网交给 Codex，消耗本机账号额度。结果只留在本机。{work?'重新处理会替换原结果。':''}</small>
      <div className="ho-tools">
        <button className="btn primary" onClick={()=>void start()}>{waiting?'授权收到答复后复核一次':own?'开始复核':'开始调查'}</button>
        <button className="text-button" onClick={()=>setChoosing(false)}>取消</button>
      </div>
    </fieldset>}
  </div>
}
