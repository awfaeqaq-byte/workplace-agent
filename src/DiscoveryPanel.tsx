import {ArrowDownRight,ArrowUpRight,ChevronDown,Minus,ScanLine} from 'lucide-react'
import type {Discovery,QuoteCheck,Economics} from '../shared/discovery.ts'
import {EquipmentReview} from './EquipmentReview.tsx'
import {EquipmentRepair} from './EquipmentRepair.tsx'
import {CrmPanel} from './ResearchCrm.tsx'
import {DiscoveryScenario} from './DiscoveryScenario.tsx'
import {asEstimate} from './discovery-scenario.ts'
import './discovery.css'

const number=(v:number)=>v.toLocaleString('zh-CN',{maximumFractionDigits:2})
const tag={urgent:'优先核查',review:'建议复核',quiet:'继续观察'}
const quoteLabel={used:'试算依据',alternative:'仅作对照',unresolved:'待核对',excluded:'未采用'}

function QuoteEvidence({checks}:{checks:QuoteCheck[]}){
  const item=(q:QuoteCheck,i:number)=><div key={i} data-state={q.state}>
    <div>
      <b>{quoteLabel[q.state]}</b>
      {q.value!=null&&<strong>{number(q.value)}{q.currency}</strong>}
      <span>资料 [{q.source}]{q.record?' · 第 '+q.record+' 条':''}</span>
    </div>
    <p>{q.detail}</p>
  </div>
  return <section className="nx-find-quotes" aria-label="报价核对">
    {checks.slice(0,2).map(item)}
    {checks.length>2&&<details><summary>另有 {checks.length-2} 项核对记录 <ChevronDown size={14}/></summary>
      {checks.slice(2).map(item)}
    </details>}
  </section>
}

function EquipmentEstimate({econ,reportKey,summary='',compact=false}:{econ:Economics;reportKey:string;summary?:string;compact?:boolean}){
  const amount=(n:number)=>number(n)+econ.currency
  const source=asEstimate(econ)
  return <>
    <div className="nx-find-cost">
      <strong>{econ.group&&econ.group+' · '}换新试算{econ.quoteIssue?' · 暂停计算':source&&' · 原报告'}</strong>
      {!!econ.quoteChecks?.length&&<QuoteEvidence checks={econ.quoteChecks}/>}
      {!!(econ.netInvestment!=null||econ.monthlySavings!=null)&&<div className="nx-find-math">
        {econ.netInvestment!=null&&<span>净投入 <b>{amount(econ.netInvestment)}</b></span>}
        {econ.monthlySavings!=null&&<span>月净节省 <b>{amount(econ.monthlySavings)}</b></span>}
        {econ.paybackMonths!=null&&<span>静态回本 <b>{number(econ.paybackMonths)} 个月</b></span>}
      </div>}
      {!summary.endsWith(econ.conclusion)&&!econ.quoteChecks?.some(c=>c.detail===econ.conclusion)&&<p>{econ.conclusion}</p>}
      {!!econ.missing.length&&<p className="nx-find-missing">待补充　{econ.missing.join('、')}</p>}
      {!!econ.workings.length&&<details><summary>查看金额来源与计算过程 <ChevronDown size={14}/></summary>
        <ul>{econ.workings.map((s,i)=><li key={i}>{s}</li>)}</ul>
      </details>}
    </div>
    {source&&(compact?<details><summary>调整假设，比较换新成本 <ChevronDown size={14}/></summary>
      <DiscoveryScenario key={JSON.stringify([reportKey,econ.group,source])} source={source}/>
    </details>:<DiscoveryScenario key={JSON.stringify([reportKey,econ.group,source])} source={source}/>)}
    <EquipmentRepair key={JSON.stringify([reportKey,econ.group,econ.costBasis,econ.currency])} econ={econ}/>
  </>
}

function SignalChanges({signals}:{signals:Discovery['signals']}){
  const rows=signals.filter(s=>s.state!=='missing').slice(0,3)
  if(!rows.length)return null
  return <div className="nx-find-values">
    {rows.map((s,i)=>{
      const direction=s.value>s.baseline?'up':s.value<s.baseline?'down':'same'
      const Icon=direction==='up'?ArrowUpRight:direction==='down'?ArrowDownRight:Minus
      const label=direction==='up'?'上升':direction==='down'?'下降':'持平'
      return <div key={i} data-state={s.state}>
        <small>{s.group&&s.group+' · '}{s.field}</small>
        <span className="nx-find-change"><span>{number(s.baseline)}{s.unit}</span><Icon size={15} aria-label={label}/><b>{number(s.value)}{s.unit}</b></span>
      </div>
    })}
  </div>
}

export function DiscoveryPanel({data,hideSummary=false}:{data:Discovery;hideSummary?:boolean}){
  const review=data.equipmentReview
  if(review?.items.length)return <section className={'nx-find nx-find-'+data.priority} aria-label="主动发现">
    <header><span><ScanLine aria-hidden size={17}/>关键指标变化</span><strong>{tag[data.priority]}</strong></header>
    <SignalChanges signals={data.signals}/>
    <details className="nx-find-report">
      <summary>查看详细分析和原始报告 <ChevronDown size={14}/></summary>
      <div className="nx-find-report-body">
        <EquipmentReview key={review.focusId} review={review} detail={i=><EquipmentEstimate key={i.id} econ={i.economics} reportKey={data.key} compact/>}/>
        {data.search&&<p className="nx-find-topic">建议公开检索词　<strong>{data.search}</strong></p>}
      </div>
    </details>
  </section>
  const econ=data.economics
  return <section className={'nx-find nx-find-'+data.priority} aria-label="主动发现">
    <header><span><ScanLine aria-hidden size={17}/>关键指标变化</span><strong>{tag[data.priority]}</strong></header>
    {!hideSummary&&<p className="nx-find-summary">{data.summary}</p>}
    <SignalChanges signals={data.signals}/>
    <details className="nx-find-report">
      <summary>查看详细分析和原始报告 <ChevronDown size={14}/></summary>
      <div className="nx-find-report-body">
        {data.crm&&<CrmPanel crm={data.crm}/>}
        {econ&&<EquipmentEstimate econ={econ} reportKey={data.key} summary={data.summary} compact/>}
        <div className="nx-find-actions">
          <strong>下一步</strong>{data.next.map((s,i)=><p key={i}>{s}</p>)}
        </div>
        <details>
          <summary>查看依据与反证 <ChevronDown size={14}/></summary>
          <ul>{data.evidence.map((s,i)=><li key={i}>{s}</li>)}</ul>
          {data.counter.map((s,i)=><p key={i}>{s}</p>)}
          {!data.crm&&<p className="nx-find-note">按输入顺序比较同对象、同单位最近 3 至 10 个历史数值。筛查幅度取中位数的 8% 与 4.45 倍中位绝对偏差中较大值。百分比指标将 8% 换成 1.5%，至少相差 0.5 个百分点。连续三次同向变化时只检查幅度。该方法用于筛查，不能证明因果关系。</p>}
        </details>
        {data.search&&<p className="nx-find-topic">建议公开检索词　<strong>{data.search}</strong></p>}
      </div>
    </details>
  </section>
}
