import {useState} from 'react'
import {ChevronDown,Scale} from 'lucide-react'
import type {LiveJob,LiveCommand} from '../shared/live.ts'
import {policyDecisions,policyLabels,policyStages,type PolicyReport,type PolicyInput,type PolicyClause,type PolicyReview} from '../shared/policy.ts'
import {PolicyVerification} from './PolicyProof.tsx'
import {NexusSelect,NexusOption} from './NexusSelect.tsx'

import './policy.css'

const fictional={
  scope:'线上订单',
  text:'模拟公告 · 非真实法规\n第一条 本规定适用于线上订单。\n第二条 自 2025 年 1 月 1 日起施行。\n第七条 用户确认订单前，应同时看到费用明细及应付合计。\n第八条 操作记录应当保存至少五年。\n第九条 应向客户提供风险提示。',
  notes:'模拟内部规范\n3.5 确认页列明费用项目，支付完成后提供合计。\n4.2 操作记录保存三年。'
}
export function PolicySettings({input,onChange,fill}:{input?:PolicyInput;onChange:(p?:PolicyInput)=>void;fill?: (p:typeof fictional)=>void}){
  return <div className="nx-law-config">
    <label className="live-feed-toggle"><input type="checkbox" checked={!!input}
      onChange={e=>onChange(e.target.checked?{scope:'',text:''}:undefined)}/>逐条核对政策原文与本部门制度</label>
    {input&&<>
      {fill&&<button className="text-button" type="button" onClick={()=>fill(fictional)}>填入模拟政策与制度</button>}
      <label htmlFor="pc-scope">需要核查的业务范围</label>
      <input id="pc-scope" type="text" value={input.scope} maxLength={100} placeholder="填写本部门业务或产品" onChange={e=>onChange({...input,scope:e.target.value})}/>
      <label htmlFor="pc-text">政策原文</label>
      <textarea id="pc-text" rows={5} value={input.text} maxLength={30000}
        placeholder="粘贴带条号、适用范围和日期的原文，或留空并在下方填一个公开原文网址" onChange={e=>onChange({...input,text:e.target.value})}/>
      <div className="live-fine">在下方「本部门制度」填写本岗位可查的制度，也可选择本机文件。粘贴版更新后请编辑替换。网址版每轮重读。可单独授权自定公开主题查找反证，搜索结果不会替换政策原文。</div>
    </>}
  </div>
}

type PanelProps={data:PolicyReport;job:LiveJob;busy?:boolean;submit?:(cmd:LiveCommand)=>Promise<boolean>}
function Clause({data,job,busy,submit,item}:{item:PolicyClause}&PanelProps){
  const records=job.policyReviews?.filter(r=>r.version===data.version&&r.clause===item.id)??[]
  const [editing,edit]=useState(false)
  const [action,setAction]=useState<PolicyReview['action']>('request')
  const [reason,setReason]=useState('')
  const latest=records[0]
  async function save(){
    if(!submit||reason.trim().length<4||busy)return
    const ok=await submit({op:'policyReview',id:job.id,rev:job.rev,entry:{version:data.version,clause:item.id,action,reason:reason.trim()}})
    if(ok){edit(false);setReason('')}
  }
  return <article className="nx-clause" data-grade={item.state}>
    <header><strong>{item.topic}</strong><span>{policyLabels[item.state]}</span></header>
    <p>{item.reason}</p>
    <div className="nx-law-lines">
      <div><small>[2] 原文 · {item.source.ref}</small><p>{item.source.text}</p></div>
      <div>{item.internal.length?item.internal.map((line,i)=><div key={i}>
        <small>[1] 制度 · {line.ref}</small><p>{line.text}</p>
      </div>):<small>[1] 本次未定位对应内容</small>}</div>
    </div>
    <details>
      <summary>修订与复验建议 <ChevronDown size={14}/></summary>
      {item.draft&&<p>{item.draft}</p>}
      <p>{item.proof}</p>
    </details>
    {latest&&<div className="nx-law-record">
      <b>{policyDecisions[latest.action]} · {new Date(latest.at).toLocaleDateString('zh-CN')}</b>
      <p>{latest.reason}</p>
      {records.length>1&&<details><summary>查看之前 {records.length-1} 次记录</summary>{records.slice(1).map(r=><p key={r.at}>{policyDecisions[r.action]} · {r.reason}</p>)}</details>}
    </div>}
    {submit&&job.status==='active'&&<button className="text-button" type="button" disabled={busy} onClick={()=>edit(!editing)}>
      {editing?'收起核查记录':latest?'更新核查记录':'登记人工复核'}</button>}
    {editing&&<div className="nx-law-edit">
      <NexusSelect aria-label="复核状态" value={action} onChange={e=>setAction(e.target.value as PolicyReview['action'])}>
        {Object.entries(policyDecisions).map(([k,v])=><NexusOption key={k} value={k}>{v}</NexusOption>)}
      </NexusSelect>
      <textarea aria-label="复核依据" rows={2} maxLength={400} value={reason} onChange={e=>setReason(e.target.value)} placeholder="写明核查依据、版本号或待补材料，至少四个字"/>
      <button className="btn" disabled={busy||reason.trim().length<4} onClick={()=>void save()}>保存本版记录</button>
    </div>}
    <PolicyVerification key={data.version+item.id} data={data} item={item} job={job} submit={submit} busy={busy}/>
  </article>
}

export function PolicyPanel(props:PanelProps){
  const {data:p}=props
  const [all,expand]=useState(false)
  const order={conflict:0,missing:1,review:2,similar:3}
  const rows=p.clauses.slice().sort((a,b)=>order[a.state]-order[b.state])
  return <section aria-label="政策与制度逐条核对" className="nx-law">
    <header><strong><Scale size={17}/> 制度核查</strong><span>{policyStages[p.stage]}</span></header>
    <div>
      <small>核查业务 · {p.focus}　版本 {p.version.slice(0,10)}</small>
      <p>{p.scope||'原文未识别到明确适用范围。'}</p>
      {p.stageLine&&p.scope!==p.stageLine&&<p>{p.stageLine}</p>}
    </div>
    {!!p.limitations.length&&<div className="nx-law-notice">{p.limitations.map(m=><p key={m}>{m}</p>)}</div>}
    {!!p.counter.length&&<details open><summary>例外及反证线索 <ChevronDown size={14}/></summary>
      {p.counter.map((t,i)=><p key={i}>{t}</p>)}</details>}
    {rows.slice(0,all?undefined:4).map(item=><Clause key={item.id} {...props} item={item}/>)}
    {rows.length>4&&<button type="button" className="text-button" onClick={()=>expand(!all)}>{all?'收起其他条款':'展开剩余 '+(rows.length-4)+' 项'}</button>}
    <small>仅核对所给文本中能够识别的用语。适用性由法务确认。保存记录不会修改制度、通知他人或证明已经上线。</small>
  </section>
}
