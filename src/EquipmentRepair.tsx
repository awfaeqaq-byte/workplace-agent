import {useEffect,useId,useState} from 'react'
import {ChevronDown,RotateCcw,Wrench} from 'lucide-react'
import type {Economics} from '../shared/discovery.ts'
import {horizons,type Horizon} from './discovery-scenario.ts'
import {beijingDate,choices,compareRepair,emptyRepair,evidenceKinds,repairBasis,
  type Option,type RepairDraft,type RepairResult} from './equipment-repair.ts'
import {NexusSelect,NexusOption} from './NexusSelect.tsx'

import './equipment-repair.css'

type Base=NonNullable<ReturnType<typeof repairBasis>['value']>
const number=(n:number)=>n.toLocaleString('zh-CN',{maximumFractionDigits:2})
const names=(keys:Option[])=>keys.map(k=>choices[k]).join('、')
const amounts=[['fee','维修报价'],['stop','本次额外停机损失'],['loss','修后月停机损失'],['care','修后月维护费']] as const
const policy='按相同产量和月支出不变试算，假设换新能兑现残值。未折现，未计税费、融资和期末残值差异。'

function Summary({result,source}:{result:RepairResult;source:Base}){
  const {best,months,margin,periods,monthlyCeiling,quoteCeiling}=result
  const money=(n:number)=>number(n)+source.currency
  const shown=(n:number)=>(Number(n.toFixed(2))!==n?'约 ':'')+money(n)
  const compared=result.keep===result.replace?'维持或换新':result.keep<result.replace?'维持现状':'换新'
  const difference=margin===0?'成本持平':(margin>0?'少支出 ':'多支出 ')+money(Math.abs(margin))
  const rows:[Option,number,number][]=[['keep',0,source.keepMonthly],['repair',result.upfront,result.running],['replace',source.replacementNet,source.replacementMonthly]]
  return <section className="rp-result" aria-label="三方案成本对照">
    <div className="rp-answer" role="status" aria-atomic="true">
      <strong>{months} 个月内，{names(best)}{best.length>1?'并列最低':'成本最低'}</strong>
      <p>维修{margin===0?'与':'比'}{compared}{difference}。</p>
    </div>
    <div className="rp-costs">
      {rows.map(([key,entry,recurring])=><div key={key} data-low={best.includes(key)}>
        <div><strong>{choices[key]}</strong><b>{money(result[key])}</b></div>
        <p>一次性净投入 {shown(entry)} ＋ 每月 {shown(recurring)} × {months}</p>
      </div>)}
    </div>
    <div className="rp-boundary">
      <strong>其他数值不变，维修怎样才能不更贵？</strong>
      <p>{quoteCeiling===undefined?'即使维修报价为零，额外停机和修后月支出仍过高。':
        <>维修报价最多 <b>{money(quoteCeiling)}</b>。</>}</p>
      <p>{monthlyCeiling===undefined?'即使修后每月不再支出，维修当期费用仍过高。':
        <>修后每月停机和维护合计最多 <b>{money(monthlyCeiling)}</b>。</>}</p>
      <small>各上限单独计算，以维持和换新中较低的总额为准。月上限向下取到分。</small>
    </div>
    <div className="rp-cross">
      <strong>比较期变化后，哪项成本最低？</strong>
      {periods.map(p=><p key={p.months} data-here={p.months===months}>
        <span>{p.months} 个月</span><b>{names(p.best)}{p.best.length>1?'持平':''}</b>
      </p>)}
      {periods.length<horizons.length&&<small>维修效果依据未覆盖的周期不参与比较。</small>}
    </div>
    <small>年费折月时保留原精度，期末金额取到分。{policy}</small>
  </section>
}

function Comparison({source,today}:{source:Base;today:string}){
  const [draft,set]=useState<RepairDraft>(emptyRepair)
  const [months,choose]=useState<Horizon>(12)
  const {issue,result}=compareRepair(source,draft,months,today)
  function fill<K extends keyof RepairDraft>(key:K,value:RepairDraft[K]){
    const reset=key==='basis'||key==='through'||key==='replacementThrough'||key==='coverage'
    set(current=>({...current,...reset&&{confirmed:false},[key]:value}))
  }
  const clear=()=>{set(emptyRepair);choose(12)}
  const unit=source.currency
  return <div className="rp-body" role="region" aria-label="维修方案试算">
    <div className="rp-line">
      <strong>沿用 {source.reportedOn} 原报告 · {unit}</strong>
      <button type="button" className="rp-clear" onClick={clear}><RotateCcw size={13}/>清空试算</button>
    </div>
    <p>只在本页计算。收起、切换设备或刷新报告会清空输入。换新采用原报告数据，独立于上方的假设调整。</p>
    <div className="rp-months" role="group" aria-label="维修比较周期">
      {horizons.map(n=><button key={n} type="button" onClick={()=>choose(n)} aria-pressed={months===n}>{n} 个月</button>)}
    </div>
    <div className="rp-fields">
      {amounts.map(([key,title])=><label key={key}>
        {title}<span className="rp-money">
          <input type="text" aria-label={title} inputMode="decimal" maxLength={24} autoComplete="off"
            value={draft[key]} onChange={e=>fill(key,e.target.value)}/><small>{unit}</small>
        </span>
      </label>)}
    </div>
    <small>维修报价计人工和材料。额外停机损失只填本次维修另产生的金额，避免与报价或月损失重复。</small>
    <div className="rp-fields">
      <label>维修报价有效至
        <input type="date" min={today} max="2099-12-31" value={draft.through} autoComplete="off"
          onChange={e=>fill('through',e.target.value)}/>
      </label>
      {source.validTo?<div className="rp-valid"><span>新机报价有效至</span><strong>{source.validTo}</strong></div>:
        <label>新机报价有效至
          <input type="date" min={today} max="2099-12-31" autoComplete="off" value={draft.replacementThrough}
            onChange={e=>fill('replacementThrough',e.target.value)}/>
        </label>}
      <label>修后效果依据
        <NexusSelect aria-label="修后效果依据" value={draft.basis} autoComplete="off" onChange={e=>fill('basis',e.target.value as RepairDraft['basis'])}>
          <NexusOption value="">请选择已核实的依据</NexusOption>
          {Object.entries(evidenceKinds).map(([id,name])=><NexusOption key={id} value={id}>{name}</NexusOption>)}
        </NexusSelect>
      </label>
      <label>效果可维持月数
        <input type="text" inputMode="numeric" maxLength={3} autoComplete="off" value={draft.coverage}
          onChange={e=>fill('coverage',e.target.value)}/>
      </label>
    </div>
    <small>{source.validTo?'':'原报告未标明新机报价期限，需从有效原件补充。'}报价只需在核对日有效（北京时间）。维修效果要覆盖整个比较期，普通保修期限不能代替效果依据。</small>
    <label className="rp-confirm">
      <input type="checkbox" checked={draft.confirmed} autoComplete="off" onChange={e=>fill('confirmed',e.target.checked)}/>
      <span>已核实两份报价适用于本机，均按{unit}和同一业务量计算，未重复计费。上述依据支持所填的持续月数。</span>
    </label>
    {issue?<p role="status" className="rp-blocked">{issue}</p>:result&&<Summary result={result} source={source}/>}
  </div>
}

function RepairInput({econ}:{econ:Economics}){
  const [date,stamp]=useState(beijingDate)
  // Recheck a long-lived open tab at Beijing midnight and on tab resume.
  useEffect(()=>{
    const refresh=()=>stamp(beijingDate())
    const timer=setTimeout(refresh,Math.max(50,Date.parse(date+'T16:00:00Z')-Date.now()+100))
    window.addEventListener('focus',refresh)
    document.addEventListener('visibilitychange',refresh)
    return ()=>{
      clearTimeout(timer)
      window.removeEventListener('focus',refresh)
      document.removeEventListener('visibilitychange',refresh)
    }
  },[date])
  const {value,issue}=repairBasis(econ,date)
  return value?<Comparison key={date} source={value} today={date}/>:<p className="rp-blocked">{issue}</p>
}

export function EquipmentRepair({econ}:{econ:Economics}){
  const uid=useId()
  const [open,set]=useState(false)
  return <section className="nx-repair">
    <button className="rp-toggle" type="button" aria-expanded={open} aria-controls={uid} onClick={()=>set(v=>!v)}>
      <Wrench size={15} aria-hidden/>维修也值得吗<ChevronDown size={15} aria-hidden/>
    </button>
    <div id={uid} hidden={!open}>{open&&<RepairInput econ={econ}/>}</div>
  </section>
}
