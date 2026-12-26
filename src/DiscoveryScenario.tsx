import {useId,useState} from 'react'
import {RotateCcw,SlidersHorizontal} from 'lucide-react'
import {horizons,parseMoney,plotRange,simulate,sliderBounds,type Estimate,type Horizon,type Outcome} from './discovery-scenario.ts'
import './discovery-scenario.css'

const display=(v:number)=>v.toLocaleString('zh-CN',{maximumFractionDigits:2})
const compact=(v:number)=>v.toLocaleString('zh-CN',{notation:'compact',maximumSignificantDigits:3})
const difference=(amount:number,currency:string,exact=false)=>{
  if(amount===0)return '支出持平'
  const value=Math.abs(amount)
  return (amount>0?'少支出':'多支出')+(!exact&&value>=1e7?'约 '+compact(value):' '+display(value))+currency
}
const period=(v:number)=>v<0.01?'不足 0.01 个月':v>1200?'超过 100 年':'约 '+display(v)+' 个月'
function payback(outcome:Outcome){
  switch(outcome.kind){
    case 'payback':return ['静态回本期',period(outcome.crossing!)]
    case 'erosion':return ['初期节省可维持',period(outcome.crossing!)]
    case 'equal':return ['静态回本期','两方案持平']
    case 'immediate':return ['静态回本期','无需收回投入']
    default:return ['静态回本期','无法回本']
  }
}

type ChartProps={trial:Outcome;report:Outcome;months:Horizon;currency:string;changed:boolean}

function Comparison({trial,report,months,currency,changed}:ChartProps){
  const {y,low,high}=plotRange(trial,report)
  const base=y(0),start=y(trial.start),end=y(trial.end)
  const cross=trial.crossing&&trial.crossing<months?trial.crossing/months*100:undefined
  const segments=cross===undefined?[[0,start,100,end]]:[[0,start,cross,base],[cross,base,100,end]]
  const [label,term]=payback(trial)
  const tone=trial.end>0?'saving':trial.end<0?'cost':'even'
  return <>
    <div className="sc-outcome" role="status" aria-atomic="true">
      <div><span>换新后 {months} 个月累计</span><strong className={tone} title={difference(trial.end,currency,true)}>{difference(trial.end,currency)}</strong></div>
      <div><span>{label}</span><strong>{term}</strong></div>
    </div>
    <div className="sc-chart" role="img" aria-label={'累计差额图，维持现状为零。换新当月'+difference(trial.start,currency,true)+
      '，第 '+months+' 个月累计'+difference(trial.end,currency,true)+'。'+(changed?'沿用原报告假设，期末'+difference(report.end,currency,true)+'。':'')}>
      <div className="sc-plot">
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          {[0,25,50,75,100].map(x=><line className="sc-grid" key={x} x1={x} x2={x} y1="6" y2="94"/>)}
          {segments.map(([x1,y1,x2,y2],i)=><g key={i} className={y1===base&&y2===base?'even':y1+y2<=2*base?'saving':'cost'}>
            <polygon points={[x1,base,x1,y1,x2,y2,x2,base].join(' ')} fill="currentColor" fillOpacity=".10"/>
            <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="currentColor" strokeWidth="2.4"/>
          </g>)}
          <line className="sc-zero" x1="0" x2="100" y1={base} y2={base}/>
          {changed&&<line className="sc-origin" x1="0" x2="100" y1={y(report.start)} y2={y(report.end)}/>}
        </svg>
        {[high,0,low].map((v,i)=>{
          if(v===0&&i!==1||v!==0&&Math.abs(y(v)-base)<14)return null
          return <span key={i} className="sc-value" style={{top:y(v)+'%'}}>{compact(v)}</span>
        })}
        {cross!=null&&cross<98&&cross>2&&<i className="sc-cross" style={{left:cross+'%',top:base+'%'}}/>}
        <i className={'sc-end '+tone} style={{top:end+'%'}}/>
        <div className="sc-months"><span>现在</span><span>第 {months/2} 月</span><span>第 {months} 月</span></div>
      </div>
    </div>
    <div className="sc-legend">
      <span>换新差额（{currency}）</span><span>维持现状</span>
      {changed&&<span>原报告假设下{difference(report.end,currency)}</span>}
    </div>
  </>
}

type InputProps={
  name:string;value:string;set:(v:string)=>void;original:number;reference:number;currency:string;errorId:string
}
function Adjustment({name,value,set,original,reference,currency,errorId}:InputProps){
  const parsed=parseMoney(value)
  const amount=parsed??original
  const bounds=sliderBounds(original,reference)
  const min=Math.min(bounds.min,amount),max=Math.max(bounds.max,amount)
  const step=Math.round((amount-min)*100)%Math.round(bounds.step*100)===0?bounds.step:0.01
  return <div className="sc-adjust">
    <label>
      <span>{name}</span>
      <span className="sc-amount">
        <input type="text" inputMode="decimal" value={value} maxLength={24} aria-label={'试算'+name}
          aria-invalid={parsed===undefined} aria-describedby={parsed===undefined?errorId:undefined}
          onFocus={e=>e.currentTarget.select()} onChange={e=>set(e.target.value)}/>
        <small>{currency}</small>
      </span>
    </label>
    <input type="range" min={min} max={max} step={step} value={amount}
      aria-label={'调整'+name} aria-valuetext={display(amount)+currency}
      onChange={e=>set(String(e.target.valueAsNumber))}/>
  </div>
}

export function DiscoveryScenario({source}:{source:Estimate}){
  const errorId=useId()
  const [months,setMonths]=useState<Horizon>(12)
  const [net,setNet]=useState(String(source.netInvestment))
  const [saving,setSaving]=useState(String(source.monthlySavings))
  const netInvestment=parseMoney(net),monthlySavings=parseMoney(saving)
  const changed=netInvestment!==source.netInvestment||monthlySavings!==source.monthlySavings
  const report=simulate(source,months)
  const trial=netInvestment!==undefined&&monthlySavings!==undefined?simulate({netInvestment,monthlySavings},months):undefined
  const reset=()=>{setMonths(12);setNet(String(source.netInvestment));setSaving(String(source.monthlySavings))}
  return <section className="nx-scenario" aria-label="换新情景试算">
    <div className="sc-title">
      <strong><SlidersHorizontal size={16} aria-hidden="true"/>我的试算</strong>
      <button type="button" onClick={reset} disabled={!changed&&months===12}>
        <RotateCcw size={13} aria-hidden="true"/>恢复原值
      </button>
    </div>
    <div className="sc-horizons" role="group" aria-label="比较周期">
      {horizons.map(n=><button key={n} type="button" aria-pressed={months===n} onClick={()=>setMonths(n)}>{n} 个月</button>)}
    </div>
    {trial?<Comparison trial={trial} report={report} months={months} currency={source.currency} changed={changed}/>:
      <p id={errorId} role="alert" className="sc-error">请输入有效金额，最多保留两位小数。填好两项后继续试算。</p>}
    <div className="sc-inputs">
      <Adjustment name="净投入" value={net} set={setNet} original={source.netInvestment}
        reference={source.monthlySavings*12} currency={source.currency} errorId={errorId}/>
      <Adjustment name="月净节省" value={saving} set={setSaving} original={source.monthlySavings}
        reference={source.netInvestment/12} currency={source.currency} errorId={errorId}/>
    </div>
    <p className="sc-note">累计差额 = 月净节省 × 月数 − 净投入<br/>假设每月节省不变，未折现。调整仅在本页生效，不改原报告。</p>
  </section>
}
