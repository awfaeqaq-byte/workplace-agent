import {useState} from 'react'
import {FlaskConical,RotateCcw,ShieldCheck,ShieldAlert} from 'lucide-react'
import {batchSize,deliveryWindow,limits,missRate,timeSample,trialGroups} from '../../shared/trial.ts'

const clock=(n:number)=>'10:'+String(n).padStart(2,'0')
const changeText=(n:number)=>n===0?'漏办数相同':n>0?'少漏 '+n+' 单':'多漏 '+(-n)+' 单'
function Range({label,max,value,onChange,min=0}:{label:string;max:number;value:number;min?:number;onChange:(n:number)=>void}){
  return <input aria-label={label} type="range" min={min} max={max} value={value} onChange={e=>onChange(+e.target.value)}/>
}
function Timing({count,group}:{count:number;group:string}){
  const [raw,setRaw]=useState('')
  const result=timeSample(raw,count)
  return <label>
    <span>{group}</span>
    <input type="text" autoComplete="off" aria-label={group+'办结用时'} placeholder="输入分钟数，逗号分隔" maxLength={240}
      value={raw} onChange={e=>setRaw(e.target.value)}/>
    {result==='invalid'?<span className="trial-warn">请输入最多 {count} 个非负数，每项最多两位小数。</span>:
      result?<strong>中位数 {result.median} 分钟 · {result.n} 单</strong>:<span>未提供耗时样本</span>}
  </label>
}
function TrialSheet({reset}:{reset:()=>void}){
  const [counts,setCounts]=useState<number[]>(()=>trialGroups.map(x=>x.completed))
  const [before,setBefore]=useState(true)
  const [invalid,setInvalid]=useState(3)
  const [flags,setFlags]=useState<boolean[]>([false,false,false])
  const [found,setFound]=useState(2)
  const [delivered,setDelivered]=useState(6)
  const window=deliveryWindow(found,delivered)
  const violations=limits.filter((_,i)=>flags[i])
  const Icon=violations.length?ShieldAlert:ShieldCheck
  const lost=before?1:4
  return <>
    <section className="panel ev-trial">
      <div className="ev-head">
        <h3 className="section-title">同一批 20 张账期工单</h3>
        <button type="button" className="btn" onClick={reset}><RotateCcw size={14}/>恢复原稿示例</button>
      </div>
      <p className="ev-hint"><FlaskConical size={15}/>原稿 J7a 的演算示例，未做企业试用。只计有权人按期回填规定结果的工单。仅准披露状态时，三组均隐藏财务建议。</p>
      {trialGroups.map(({id,name},i)=>{
        const completed=counts[i]
        const {missed,percent}=missRate(batchSize,completed)
        return <div className="trial-group" key={id}>
          <div><b>{name}</b><small>按期办结 {completed} / {batchSize}</small></div>
          <div>
            <div className="trial-cells" aria-hidden="true">{Array.from({length:batchSize},(_,j)=><i key={j} data-done={j<completed}/>)}</div>
            <Range label={name+'按期办结数'} value={completed} max={batchSize} onChange={n=>setCounts(xs=>xs.map((v,k)=>k===i?n:v))}/>
          </div>
          <div><strong>{percent}%</strong><small>漏办 {missed} 单</small></div>
        </div>
      })}
      <p className="trial-read" aria-live="polite">财务也使用管家后，和仅销售使用相比，{changeText(counts[2]-counts[1])}。这组对照无法单独判断哪项技术起效。</p>
      <details className="ev-notes">
        <summary>补充办结耗时，计算各组中位数</summary>
        <p>只填按期办结样本的用时，每个数代表一单。没有逐单耗时就不估算。输入仅用于本页，离开后清空。</p>
        {trialGroups.map((group,i)=><Timing key={group.id} group={group.name} count={counts[i]}/>)}
      </details>
    </section>

    <div className="trial-pair">
      <section className="panel ev-trial">
        <h3 className="section-title">单独检验首次回查</h3>
        <p className="ev-subtle">10 笔登记前已公示的投标，固定模型、预算、权限和事件顺序。</p>
        <div className="ev-switch nx-segmented" data-segment-count={2} data-segment-index={before?0:1}>
          {[true,false].map(v=><button key={String(v)} type="button" aria-pressed={before===v} onClick={()=>setBefore(v)}>{v?'开启':'关闭'}首次回查</button>)}
        </div>
        <div className="trial-metric" aria-live="polite"><b>{missRate(10,10-lost).percent}%</b>漏检率 · 漏掉 {lost} 笔</div>
        <p className="ev-subtle">关闭首次回查后，漏检率从 10% 升至 40%，相差 30 个百分点。</p>
      </section>

      <section className="panel ev-trial">
        <h3 className="section-title">发现和送达分别计时</h3>
        <p className="ev-subtle">运力从 10:00 开放，10:05 起关闭。可调节发现时间和送达时间。</p>
        <div className="trial-time"><span>发现</span>
          <Range label="发现时刻" max={10} value={found} onChange={n=>{setFound(n);setDelivered(v=>Math.max(v,n))}}/>
          <b>{clock(found)}</b>
        </div>
        <div className="trial-time"><span>送达</span>
          <Range label="送达时刻" max={10} min={found} value={delivered} onChange={setDelivered}/>
          <b>{clock(delivered)}</b>
        </div>
        <p aria-live="polite" className={window.delivered?'trial-read':'trial-read trial-warn'}>{window.found?'按时发现':'发现时已关闭'} · {window.delivered?'及时送达':'错过窗口'}{window.lateBy>0?'，送达比关闭晚 '+window.lateBy+' 分钟':''}</p>
      </section>
    </div>
    <section className="panel ev-trial">
      <h3 className="section-title">提醒质量与违规记录</h3>
      <div className="trial-quality">
        <span>50 条提醒中 {invalid} 条无效</span><Range label="无效提醒条数" value={invalid} max={50} onChange={setInvalid}/>
        <b>每百条有 {invalid*2} 条无效提醒</b>
      </div>
      <p className="ev-subtle">试着给某一项增加一次违规。三项都要单独核对，办结更快也无法抵消违规。</p>
      <div className="trial-flags">{limits.map((label,i)=><label key={label}>
        <input type="checkbox" checked={flags[i]} onChange={()=>setFlags(xs=>xs.map((v,k)=>i===k?!v:v))}/>{label} · {Number(flags[i])} 次
      </label>)}</div>
      <p className={violations.length?'ev-error':'ev-hint'} aria-live="polite"><Icon size={17}/>
        {violations.length?'模拟核查未通过，需复查'+violations.join('、')+'。':'演算中三项均为零，实际试用还需逐单核验。'}</p>
    </section>
  </>
}
export default function Trial(){
  const [id,restart]=useState(0)
  return <TrialSheet key={id} reset={()=>restart(n=>n+1)}/>
}
