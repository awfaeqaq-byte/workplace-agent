import { AlertTriangle, ArrowRight, BadgeCheck, BookOpen, Check, CircleDashed, Clock3, Database,
  FileCheck2, FileSearch, Globe2, Layers, LockKeyhole, PauseCircle, Radar, Search, ShieldCheck, Snowflake, Sun,
} from 'lucide-react'
import type { FlowProps } from '../../shared/flows.ts'
import { useState } from 'react'
import { Confirm } from '../ui.tsx'
import type { DiscoveryView } from '../../server/flows/discovery.ts'
import {NexusSelect,NexusOption} from '../NexusSelect.tsx'

import './discovery.css'

type Props=FlowProps<DiscoveryView>
const samples = [
  ['base','3 / 5 冷链'],['extra','3 / 6 冷链'],['small','3 / 4 冷链'],
  ['eleven','11 笔商机'],['solar','换成光伏'],['uncertain','标签存疑'],
] as const
const sources = [
  ['valid','原公告有效'],['correction','更正删除标段'],['budget','四次查询用尽'],['timeout','一分钟用尽'],
  ['tracked','销售已跟进'],['refused','客户已拒联'],['unmatched','产品不匹配'],['closed','招标已截止'],
] as const
const scopes = [
  ['expand','授权拓展 · 只读'],['internal','仅内部归类'],['noLocal','无内网核验权'],['create','允许登记模拟任务'],['expired','模拟委托到期'],
] as const

function Demand({data,busy,send}:Props){
  const s=data.summary!
  const rules = [
    [s.total>=5,'至少 5 笔有效样本'],
    [s.votes>=3 && !!s.winner,'同一行业至少 3 笔'],
    [s.pct!==null && s.pct>=60,'行业占比至少 60%'],
  ] as const
  return <section className="panel nd-analysis">
    <div className="nd-title"><h3 className="section-title"><Layers size={17}/>近期商机</h3><span className="nd-scope">{data.adjusted?'手动调整 · ':''}东区 · 近 90 天</span></div>
    {data.director && <div className="nd-samples" aria-label="切换商机样本">
      {samples.map(([sample,label])=><button type="button" aria-pressed={!data.adjusted && data.sample===sample}
        key={sample} onClick={()=>void send({op:'sample',sample})} disabled={busy}>{label}</button>)}
    </div>}
    <div className="nd-figure">
      <div className="nd-chart" style={{background:`conic-gradient(${s.winner==='solar'?'#5171b5':'#087865'} ${s.pct??0}%,#e7eeeb 0)`}}>
        <div><b>{s.pct!==null?s.pct+'%':'—'}</b><span>行业占比</span></div>
      </div>
      <div>
        <p className="nd-kicker">{s.candidate}</p>
        <h4>{s.votes} 笔 <small>/ 共 {s.total} 笔</small></h4>
        <p>{s.message}</p>
      </div>
    </div>
    <div className="nd-rules">
      {rules.map(([pass,label])=><div key={label} className={pass?'met':'missing'}>
        {pass?<Check size={15}/>:<CircleDashed size={14}/>}{label}</div>)}
    </div>
    <div className="nd-list-head">
      <b>入选记录</b>
      <span>合并 {s.duplicates} 条重复记录{s.omitted>0?'，另有 '+s.omitted+' 条超出前十笔':''}</span>
    </div>
    <div className="nd-sample-list">{s.selected.map(item=>{
      const Symbol=item.topic==='cold'?Snowflake:item.topic==='solar'?Sun:CircleDashed
      const industry=item.topic==='cold'?'solar':item.topic==='solar'?'other':'cold'
      return <button type="button" className={'nd-sample '+(item.topic??'other')} key={item.id}
        aria-label={item.id+' '+item.day+' '+item.label+(data.director?'，点击切换行业':'')}
        disabled={!data.director||busy} onClick={()=>void send({op:'edit',id:item.id,industry})}>
        <Symbol size={17}/><span>{item.label}</span><small>{item.id}</small>
      </button>
    })}</div>
    <p className="nd-note">{data.director?'点击样本可切换行业。':''}按确认时间从新到旧取前十笔，行业存疑的记录只计入分母。</p>
    <details className="nd-details">
      <summary>查看入选时间和统计口径</summary>
      {s.selected.map(item=><div className="nd-one" key={item.id}><code>{item.id}</code><span>{item.day}</span><span>{item.label}</span></div>)}
      <p>先限定本人获准查看的东区已确认商机，再按商机编号去重。以 2026 年 12 月 22 日为基准，近 90 天内行业标签置信度达到 0.8 才计票。阈值用于演示，不能据此认定市场增长。</p>
    </details>
  </section>
}

function Findings({data,busy,send}:Props){
  const r=data.current
  if(!r) return <div className="nd-empty">
    <Radar size={25}/><b>{data.words?'可开始核查':'仅保留内部统计'}</b>
    <p>{data.words?'先核公告原文和更正，再到内网检查产品、跟进记录和拒联标记。':'行业门槛或拓展授权不足。原有老客户跟进不受影响。'}</p>
  </div>
  const valid=r.outcome==='review'||r.outcome==='task'
  const Icon=valid?BadgeCheck:r.outcome==='waiting'?PauseCircle:r.outcome==='withdrawn'?AlertTriangle:ShieldCheck
  return <>
    <div className={'nd-result '+(valid?'valid':r.outcome==='withdrawn'||r.outcome==='waiting'?'pending':'')} aria-live="polite">
      <div className="nd-outcome"><Icon size={19}/><b>{r.title}</b></div>
      <p>{r.detail}</p>
      {r.missing && <code>{r.missing}</code>}
      {r.taskId && <code>{r.taskId}</code>}
    </div>
    {r.publications.length>0 && <div className="nd-evidence">
      {r.publications.map(p=><div key={p.version}>
        <span>{p.id} · v{p.version}</span><p>{p.excerpt}</p>
      </div>)}
    </div>}
    <div className="nd-actions">
      {r.outcome==='waiting' && <button className="btn primary" type="button" disabled={busy}
        onClick={()=>void send({op:'resume'})}>原文补齐，继续核查 <ArrowRight size={15}/></button>}
      {data.canCreate && <button className="btn primary" type="button" disabled={busy}
        onClick={()=>void send({op:'create'})}><FileCheck2 size={15}/>登记模拟跟进任务</button>}
      {data.director && valid && <button type="button" className="btn" disabled={busy}
        onClick={()=>void send({op:'correct'})}>模拟后续更正</button>}
    </div>
    {r.outcome==='review' && !data.canCreate && <p className="nd-note">当前委托只读。尚未写入 CRM，也未联系客户。</p>}
  </>
}

function Checks(props:Props){
  const {data,busy,send}=props
  const [stop,setStop]=useState(false)
  const grant=scopes.find(x=>x[0]===data.scope)?.[1]
  return <section className="panel nd-check">
    <div className="nd-title"><h3 className="section-title"><FileSearch size={18}/>项目核查</h3><span className="nd-scope">委托至 {data.expires}</span></div>
    {data.director ? <div className="nd-inputs">
      <label>委托权限<NexusSelect value={data.scope} disabled={busy} onChange={e=>void send({op:'scope',scope:e.currentTarget.value})}>
        {scopes.map(([id,title])=><NexusOption key={id} value={id}>{title}</NexusOption>)}
      </NexusSelect></label>
      <label>材料情景<NexusSelect value={data.source??''} disabled={busy} onChange={e=>void send({op:'source',source:e.currentTarget.value})}>
        {sources.map(([id,title])=><NexusOption key={id} value={id}>{title}</NexusOption>)}
      </NexusSelect></label>
    </div> : <p className="nd-tag"><LockKeyhole size={14}/> {grant}</p>}
    <div className="nd-search">
      <div><Globe2 size={16}/><span>{data.words ?? '不会发起外查'}</span></div>
      <button className="btn primary" type="button" disabled={busy||!!data.current} onClick={()=>void send({op:'run'})}>
        <Search size={15}/>{data.current?'本轮已核查':data.words?'运行核查':'核对条件'}</button>
    </div>
    <p className="nd-note">只用公开行业词。查询都在本机模拟，客户名册、历史报价和商机编号均不出网。</p>
    <Findings {...props}/>
    {data.rounds.length>0 && data.current?.reads.length!==0 && <div className="nd-trace">
      {[...data.rounds].reverse().map(item=><section key={item.number}>
        <div className="nd-trace-head">
          <b>第 {item.number} 轮{item.archived?' · 历史':''}</b>
          <span><BookOpen size={13}/>{item.reads.length} / 4 次</span><span><Clock3 size={13}/>{item.seconds} / 60 秒</span>
        </div>
        {item.reads.map((read,i)=>{
          const Mark=read.scope==='公开'?Globe2:Database
          return <div className="nd-read" key={i}>
            <div><Mark size={15}/></div>
            <div><b>{read.title}</b><small> {read.scope} · {read.seconds} 秒</small><p>{read.detail}</p><code>{read.locator}</code></div>
          </div>
        })}
      </section>)}
    </div>}
    {data.live && <button type="button" disabled={busy} className="nd-stop" onClick={()=>setStop(true)}>撤销拓展委托</button>}
    {stop && <Confirm title="撤销本次拓展委托？" copy="旧结果将被隔离。需由演示员重置才能重新开始。" ok="撤销委托"
      close={()=>setStop(false)} onConfirm={()=>{setStop(false);void send({op:'stop'})}}/>}
  </section>
}

export default function Discovery(props:Props) {
  if(!props.data.live) return <section className="panel nd-blocked">
    <LockKeyhole size={26}/><h3>{props.data.current?.title}</h3><p>{props.data.current?.detail}</p>
    <p>由演示员重置即可重新演练。</p>
  </section>
  return <div className="nd-discovery"><Demand {...props}/><Checks {...props}/></div>
}
