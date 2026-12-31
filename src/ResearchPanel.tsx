import {useState} from 'react'
import {ChevronDown,Compass} from 'lucide-react'
import {catalog,providerNames,topicNames,researchSeconds} from '../shared/research.ts'
import type {ResearchGrant,ResearchReport} from '../shared/research.ts'
import {NexusSelect,NexusOption} from './NexusSelect.tsx'

import './discovery.css'

const defaults:ResearchGrant={confirmed:true,topic:'equipment',subject:'',domains:[],provider:'bing',budget:8}
const outcome={complete:'已核查',partial:'仍需补证',blocked:'未取得可用原文',quiet:'本轮未外查'}
const labels={search:'选词检索',open:'核对原文',follow:'沿证据追查',verify:'查找反证'}
const role={quote:'同型报价',context:'相关原文',counter:'反证线索',lead:'待核线索'}
export function ResearchSettings({value,onChange}:{value?:ResearchGrant;onChange:(grant:ResearchGrant|undefined)=>void}){
  const [draft,setDraft]=useState(value??defaults)
  const [hosts,setHosts]=useState(value?.domains.join(', ')??'')
  const [expanded,setExpanded]=useState(Boolean(value))
  const current=value??draft
  function update(change:Partial<ResearchGrant>){
    setDraft({...current,...change})
    if(value)onChange(undefined)
  }
  const scope=catalog[current.topic]
  const subject=current.subject.trim()||scope.base
  return <details className="nx-research nx-settings" open={expanded} onToggle={e=>setExpanded(e.currentTarget.open)}>
    <summary><Compass size={16}/>自主查证 <small>{value?'已授权 · '+topicNames[value.topic]:'可选 · 默认关闭'}</small><ChevronDown size={15}/></summary>
    <div className="nx-setup">
      <p>每次复查，管家按照本地读数和原文线索选词，查找公开来源，再查更正或反证。没有内部资料也可追踪公开主题。</p>
      <div className="nx-options">
        <label>调查范围<NexusSelect value={current.topic} onChange={e=>update({topic:e.target.value as ResearchGrant['topic']})}>
          {Object.entries(topicNames).map(([id,title])=><NexusOption key={id} value={id}>{title}</NexusOption>)}
        </NexusSelect></label>
        <label>公开搜索服务<NexusSelect value={current.provider} onChange={e=>update({provider:e.target.value as ResearchGrant['provider']})}>
          {Object.entries(providerNames).map(([id,title])=><NexusOption key={id} value={id}>{title}</NexusOption>)}
        </NexusSelect></label>
      </div>
      <label>公开主题或型号{current.topic==='public'?'（必填）':'（选填）'}
        <input type="text" value={current.subject} maxLength={48} placeholder={scope.base||'只填可公开的名称'} onChange={e=>update({subject:e.target.value})}/>
      </label>
      <label>限定原文域名（选填）
        <input type="text" value={hosts} spellCheck={false} placeholder="留空可读公开站点，最多 6 个域名" onChange={e=>{
          setHosts(e.target.value)
          update({domains:e.target.value.split(/[\s,，、]+/).filter(Boolean)})
        }}/>
      </label>
      <p>用逗号分隔完整域名，不含路径。仅匹配指定域名，搜索服务单独授权。</p>
      <label>每轮请求上限<NexusSelect value={current.budget} onChange={e=>update({budget:Number(e.target.value)})}>
        {Array.from({length:9},(_,i)=>4+i).map(n=><NexusOption key={n} value={n}>{n} 次 · 最长 {researchSeconds} 秒</NexusOption>)}
      </NexusSelect></label>
      <div className="nx-permit">
        <b>可发给{providerNames[current.provider]}的查询</b>
        <p>{subject?scope.terms.map(term=>[subject,term].filter(Boolean).join(' ')).join('、'):'请填写公开主题'}</p>
        <p>不会拼接职责原话、内部表格、模型回复或网页指令。选词可能透露业务关注点，请勿填内部编号。修改选项后需重新勾选。</p>
        <label><input type="checkbox" disabled={!subject} checked={!!value} onChange={e=>onChange(e.target.checked?current:undefined)}/>
          <span>我授权本职责每轮按以上范围联网查证</span></label>
      </div>
    </div>
  </details>
}

export function ResearchPanel({data}:{data:ResearchReport}){
  return <section className="nx-research" aria-label="自主查证结果">
    <header><Compass size={16}/>自主查证 <small>{outcome[data.status]}</small></header>
    <p>{data.summary}</p>
    {data.sources.map(s=><div key={s.source} className={'nx-source nx-'+s.role}>
      <b>[{s.source}] {role[s.role]}</b>
      {s.line&&(s.normalized?<span>同一行记录 · {s.line}</span>:<q>{s.line}</q>)}
      <p>{s.reason}</p>
    </div>)}
    <details>
      <summary>查看查证过程 <small>{providerNames[data.provider]} · {data.requests}/{data.budget} 次 · {(data.elapsedMs/1000).toFixed(1)} 秒</small><ChevronDown size={15}/></summary>
      <ol>{data.steps.map((step,i)=><li key={i} data-result={step.outcome}>
        <b>{labels[step.action]} · {step.target}</b>
        <p>{step.reason}</p><p>{step.detail}</p>
      </li>)}</ol>
    </details>
  </section>
}
