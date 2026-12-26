import {useEffect,useRef,useState} from 'react'
import {ArrowRight,BarChart3,ChevronDown,ChevronUp,LoaderCircle} from 'lucide-react'
import type {Run,StudioState} from '../shared/kernel.ts'
import type {Actor} from '../shared/flows.ts'
import {compareRuns,grouped,type Compared} from './result-comparison.ts'
import {studioApi,timeLabel} from './studio-client.ts'
import './result-comparison.css'

type Props={run:Run;revision:number;actor:Actor}
const number=(v:number)=>v.toLocaleString('zh-CN',{maximumSignificantDigits:15})

function Comparison({value,at,id}:{value:Compared;at:string;id:string}){
  const [changes,onlyChanges]=useState(false)
  const [all,expand]=useState(false)
  const {rows,matched,metric,unchanged}=value
  const max=Math.max(...rows.map(v=>Math.abs(v.delta??0)))
  const subset=changes?rows.filter(r=>r.delta!==0):rows
  const hasOnly=rows.length-matched
  return <section className="compare-panel" aria-label="不同资料的结果对比">
    <header>
      <h4>{metric}变化</h4>
      <a href={'#/studio?run='+id}>查看前次结果 <ArrowRight size={14}/></a>
    </header>
    <p>与 {timeLabel(at)} 的结果对比。{matched} 组同名，{matched-unchanged} 组有变化。
      {hasOnly>0&&hasOnly+' 组只出现在一份资料里，未按零计算。'}</p>
    {unchanged>0&&<label><input type="checkbox" checked={changes} onChange={e=>onlyChanges(e.target.checked)}/>隐藏数值相同的组</label>}
    <ul>
      {subset.slice(0,all?undefined:8).map(r=>{
        const gain=(r.delta??0)>=0
        return <li key={r.label}>
          <div><b>{r.label}</b><small>{r.before===undefined?'仅本次':r.now===undefined?'仅前次':number(r.before)+' → '+number(r.now)}</small></div>
          <div className="compare-scale" aria-hidden="true">
            {r.delta!==undefined&&<i className={gain?'up':'down'} style={{width:(max?Math.abs(r.delta)/max*50:0)+'%'}}/>}
          </div>
          <span>{r.delta===undefined?number(r.now??r.before!):r.delta===0?'不变':(gain?'+':'−')+number(Math.abs(r.delta))}</span>
        </li>
      })}
    </ul>
    {!subset.length&&<p>所有同名组的数值都相同。</p>}
    {subset.length>8&&<button className="st-link" aria-expanded={all} onClick={()=>expand(!all)}>{all?'收起':'展开其余 '+(subset.length-8)+' 组'}</button>}
    <small>按原组名匹配。统计周期、单位和样本范围请对照原始资料核实。</small>
  </section>
}

// Fetch the prior result only after an explicit click, and never retain it
// outside this report. The authoritative link disappears on revoke or delete.
export function ResultComparison({run,revision,actor}:Props){
  const [value,set]=useState<Compared>()
  const [error,warn]=useState(false)
  const [loading,load]=useState(false)
  const request=useRef<AbortController|undefined>(undefined)
  const previous=run.previousTrial
  useEffect(()=>()=>request.current?.abort(),[])
  if(!previous||!grouped(run.computed))return null
  const compare=async()=>{
    if(value){set(undefined);return}
    if(request.current)return
    const ctl=new AbortController()
    request.current=ctl
    load(true);warn(false)
    try{
      const page=await studioApi<StudioState>(revision,ctl.signal,undefined,{id:previous.id,tools:false})
      if(ctl.signal.aborted)return
      const diff=page.actor===actor?compareRuns(run,page.runs.find(r=>r.id===previous.id)):undefined
      set(diff);warn(!diff)
    }catch{
      if(!ctl.signal.aborted)warn(true)
    }finally{
      request.current=undefined
      if(!ctl.signal.aborted)load(false)
    }
  }
  return <div className="compare-result">
    <button type="button" className="st-link" aria-expanded={!!value} disabled={loading} onClick={compare}>
      {loading?<LoaderCircle size={16} className="spin"/>:<BarChart3 size={16}/>}
      {value?'收起对比':'对比上次使用其他资料的结果'}{value?<ChevronUp size={15}/>:<ChevronDown size={15}/>}
    </button>
    {error&&<p className="st-muted" role="status">前次结果已变化、无法读取，或两次分组不同。请重新核对执行记录。</p>}
    {value&&<Comparison value={value} id={previous.id} at={previous.at}/>}
  </div>
}
