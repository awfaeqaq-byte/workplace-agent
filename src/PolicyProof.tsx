import {useState} from 'react'
import type {LiveJob,LiveCommand} from '../shared/live.ts'
import type {PolicyClause,PolicyReport} from '../shared/policy.ts'
import {policyBlockers,type Inspection,type ProofCommand,type PolicyProof,type Requirement} from '../shared/policy-proof.ts'
import {people,type Actor} from '../shared/flows.ts'
import {NexusSelect,NexusOption} from './NexusSelect.tsx'


type Props={job:LiveJob;data:PolicyReport;item:PolicyClause;busy?:boolean;submit?:(cmd:LiveCommand)=>Promise<boolean>}
type NameAndFields={name:string;terms:string}
type LocalCommand<T>=T extends unknown?Omit<T,'clause'|'version'>:never
type Send=(part:LocalCommand<ProofCommand>)=>Promise<boolean>
const minute=(value?:string)=>{
  if(!value)return ''
  const d=new Date(value)
  return new Date(+d-d.getTimezoneOffset()*60000).toISOString().slice(0,16)
}

function Configure({plan,item,send,busy}:{plan?:PolicyProof;item:PolicyClause;send:Send;busy?:boolean}){
  const [test,trial]=useState(plan?.environment!=='production')
  const [release,setRelease]=useState(plan?.release??'')
  const [time,when]=useState(minute(plan?.publishedAt))
  const [receipt,setReceipt]=useState(plan?.publication??'')
  const [checked,attest]=useState(!!plan?.authority)
  const [issuer,setIssuer]=useState(plan?.issuer??'')
  const [reference,cite]=useState(plan?.reference??'')
  const selected=plan?.pages.map(p=>({name:p.name,terms:p.required.join('、')}))
  const [pages,apply]=useState<NameAndFields[]>(selected??[{name:'',terms:item.topic}])
  function set(i:number,change:Partial<NameAndFields>){apply(pages.map((v,n)=>i===n?{...v,...change}:v))}
  const required:Requirement[]=pages.map(p=>({name:p.name,required:p.terms.split(/[,，、\n]/g).map(t=>t.trim()).filter(Boolean)}))
  const ok=release.trim().length>=2&&required.every(p=>p.name.trim().length>=2&&p.required.length>=1&&p.required.length<=6&&p.required.every(t=>t.length>=2))&&
    (!checked||issuer.trim().length>=2&&reference.trim().length>=4)
  return <div className="nx-proof-form">
    <label>受检环境<NexusSelect value={test?'test':'production'} onChange={e=>trial(e.target.value==='test')}>
      <NexusOption value="test">测试环境 · 仅预检</NexusOption><NexusOption value="production">正式环境 · 上线复验</NexusOption>
    </NexusSelect></label>
    <label>发布版本<input maxLength={60} value={release} onChange={e=>setRelease(e.target.value)} placeholder="版本编号或构建批次"/></label>
    {!test&&<>
      <label>实际上线时间<input type="datetime-local" value={time} onChange={e=>when(e.target.value)}/></label>
      <label>正式发布凭证<input maxLength={160} value={receipt} onChange={e=>setReceipt(e.target.value)} placeholder="发布工单编号与上线记录"/></label>
    </>}
    <label className="live-feed-toggle"><input type="checkbox" checked={checked} onChange={e=>attest(e.target.checked)}/>
      <span>我已核实政策发布机关、正式版本与适用范围</span></label>
    {checked&&<>
      <label>发布机关<input value={issuer} maxLength={80} onChange={e=>setIssuer(e.target.value)}/></label>
      <label>正式原件依据<input value={reference} maxLength={180} onChange={e=>cite(e.target.value)} placeholder="文号、版本及查阅记录"/></label>
    </>}
    <small>每页填写 1 至 6 个必须同时出现的短语，用顿号分开。程序核查文字，展示位置和操作先后需本人复验。</small>
    {pages.map((page,i)=><div key={i} className="nx-proof-page">
      <label>必检页 {i+1}<input value={page.name} maxLength={48} placeholder="页面名称" disabled={i<(selected?.length??0)} onChange={e=>set(i,{name:e.target.value})}/></label>
      <label>验收短语 {i+1}<input value={page.terms} maxLength={305} onChange={e=>set(i,{terms:e.target.value})}/></label>
      {i>0&&i>=(selected?.length??0)&&<button type="button" className="text-button" onClick={()=>apply(pages.filter((_,n)=>i!==n))}>移除此页</button>}
    </div>)}
    {pages.length<8&&<button className="text-button" type="button" onClick={()=>apply([...pages,{name:'',terms:pages.at(-1)?.terms??item.topic}])}>添加必检页</button>}
    {plan&&<p className="nx-law-notice">重新登记后需对所有必检页重新取证及确认。原记录仅留验收日志。</p>}
    <button className="btn" type="button" disabled={!ok||busy} onClick={()=>void send({
      action:'plan',environment:test?'test':'production',release,publication:test?'':receipt,publishedAt:!test&&time?new Date(time).toISOString():'',
      authority:checked,issuer:checked?issuer:'',reference:checked?reference:'',pages:required
    })}>{plan?'重新登记并清空本版快照':'登记必检清单'}</button>
  </div>
}

function Page({page,plan,send,editable}:{page:Inspection;plan:PolicyProof;send:Send;editable:boolean}){
  const [web,remote]=useState(false),[raw,change]=useState(''),[reason,setReason]=useState('')
  const [consent,allow]=useState(false)
  const s=page.snapshot
  const progress=!s?'未取证':s.blocked.length?'需补证':s.confirmation?'已确认':'待本人确认'
  return <div className="nx-proof-page" aria-label={'核验 '+page.name}>
    <b>{page.name} · {progress}</b>
    <p>需同时出现　{page.required.join('、')}</p>
    {s&&<>
      <small>{s.url||'本机脱敏摘录'} · {new Date(s.at).toLocaleString('zh-CN')} · {s.digest.slice(0,12)}</small>
      {s.content&&<details><summary>核对本页快照</summary><p>{s.content}</p></details>}
      {s.blocked.length>0&&<p className="nx-law-notice">{s.blocked.join(' ')}</p>}
      {s.confirmation&&<p>{s.confirmation.reason} · {new Date(s.confirmation.at).toLocaleString('zh-CN')}</p>}
      {editable&&!s.blocked.length&&!s.confirmation&&!plan.completed&&<>
        <label>页面核验依据<input value={reason} maxLength={250} placeholder="复验步骤、展示时点与结果" onChange={e=>setReason(e.target.value)}/></label>
        <button className="btn" type="button" disabled={reason.trim().length<4} onClick={()=>void send({action:'confirm',page:page.name,digest:s.digest,reason})}>确认此页</button>
      </>}
    </>}
    {editable&&<details open={!s} className="nx-snapshot">
      <summary>{s?'更新取证，原确认失效':'提供本页证据'}</summary>
      <div className="nx-proof-form">
        <label>取证方式<NexusSelect value={web?'url':'local'} onChange={e=>{remote(e.target.value==='url');change('');allow(false)}}>
          <NexusOption value="local">粘贴本机脱敏快照</NexusOption><NexusOption value="url">只读公开网页</NexusOption>
        </NexusSelect></label>
        {web?<>
          <label>公开 HTTPS 地址<input type="url" value={raw} maxLength={1200} onChange={e=>{change(e.target.value);allow(false)}}/></label>
          <label className="live-feed-toggle"><input type="checkbox" checked={consent} onChange={e=>allow(e.target.checked)}/><span>授权单次读取此公开页面，不登录、不提交</span></label>
          <small>仅核对静态可见文本。读取失败也会暂停原验收。重新核实时需再次授权。</small>
        </>:<label>页面脱敏快照<textarea value={raw} maxLength={2200} rows={3} placeholder="粘贴本页可见文字，注明页面和操作步骤，不填客户资料" onChange={e=>change(e.target.value)}/></label>}
        <button type="button" className="btn" disabled={!raw.trim()||web&&!consent} onClick={()=>void send({
          action:'snapshot',page:page.name,release:plan.release,content:web?'':raw,url:web?raw:'',consent:web&&consent
        })}>{web?'读取并核对':'保存快照并核对'}</button>
      </div>
    </details>}
  </div>
}
export function PolicyVerification({job,data,item,busy,submit}:Props){
  const [configure,edit]=useState(false),[reason,describe]=useState('')
  const plan=job.policyProofs?.find(p=>p.version===data.version&&p.clause===item.id&&!p.retired)
  const retired=job.policyProofs?.find(p=>p.version===data.version&&p.clause===item.id&&p.retired)
  const blockers=plan?policyBlockers(job,data,plan):[]
  const editable=!!submit&&!busy&&job.status==='active'
  const send:Send=async part=>{
    if(!editable)return false
    const ok=await submit!({op:'policyProof',id:job.id,rev:job.rev,entry:{...part,clause:item.id,version:data.version}})
    if(ok){edit(false);describe('')}
    return ok
  }
  if(!submit&&!plan&&!retired)return null
  return <details className="nx-proof">
    <summary>页面复验 · {plan?plan.completed&&!blockers.length?'本版已验收':plan.pages.filter(p=>p.snapshot?.confirmation).length+' / '+plan.pages.length+' 页确认':'可选'}</summary>
    <div className="nx-proof-form">
      <small>只记录本岗位对本版条款的页面核查。不会判定法律合规、代发公告或自动结案。</small>
      {retired&&!plan&&<p className="nx-law-notice">{retired.release} · {retired.retired}</p>}
      {plan&&<>
        <b>{plan.release} · {plan.environment==='production'?'正式环境':'测试环境'} · {people[plan.actor as Actor]?.[0]??plan.actor}</b>
        <small>发布机关 {plan.authority?plan.issuer+' · '+plan.reference:'尚未核实'}　上线记录 {plan.publication||'待补'}</small>
        {editable&&<button className="text-button" type="button" onClick={()=>edit(!configure)}>{configure?'取消调整':'调整清单或登记正式版本'}</button>}
      </>}
      {submit&&job.status==='active'&&(!plan||configure)?<Configure plan={plan} item={item} send={send} busy={busy}/>:
        plan&&<>
          {plan.pages.map(page=><Page key={plan.createdAt+page.name+page.snapshot?.digest} page={page} plan={plan} send={send} editable={editable}/>)}
          {blockers.length>0&&<div className="nx-law-notice">{blockers.map((s,i)=><p key={i}>{s}</p>)}</div>}
          {plan.completed&&!blockers.length&&<b>本版页面已验收 · {plan.completed.reason}</b>}
          {editable&&(plan.completed||!blockers.length)&&<>
            <label>{plan.completed?'重新核查原因':'本版验收记录'}<input value={reason} maxLength={250} onChange={e=>describe(e.target.value)}/></label>
            <button type="button" className="btn" disabled={reason.trim().length<4} onClick={()=>void send({action:plan.completed?'reopen':'complete',reason})}>
              {plan.completed?'重新核查':'确认本版页面验收'}</button>
          </>}
          <details><summary>验收日志</summary>{plan.log.map((s,i)=><p key={i}>{s}</p>)}</details>
        </>}
    </div>
  </details>
}
