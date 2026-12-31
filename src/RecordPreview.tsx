import {useMemo,useState} from 'react'
import {ChevronDown,Table2} from 'lucide-react'
import {recordPreview} from './record-preview.ts'
import {NexusSelect,NexusOption} from './NexusSelect.tsx'

import './record-preview.css'

const operations=['汇总','平均值','最大值','最小值','记录数'] as const
function ColumnGoal({headers,apply}:{headers:string[];apply:(value:string)=>void}){
  const [group,groupBy]=useState('')
  const [field,measure]=useState('')
  const [op,operation]=useState('汇总')
  const counting=op==='记录数'
  const ready=counting||!!field&&field!==group
  const prefix=group?'按'+group:''
  const goal=prefix+(counting?'统计记录数':op==='汇总'?op+field:'计算'+field+'的'+op)
  const ambiguous=headers.some(h=>h!==group&&(counting||h!==field)&&goal.includes(h))
  const enabled=ready&&!ambiguous&&goal.length<=600
  return <div className="record-columns" role="group" aria-label="按列设置目标">
    <div>
      <label>分组<NexusSelect aria-label="分组" value={group} onChange={e=>{groupBy(e.target.value);if(e.target.value===field)measure('')}}>
        <NexusOption value="">全部记录</NexusOption>
        {headers.map(h=><NexusOption key={h} value={h}>{h}</NexusOption>)}
      </NexusSelect></label>
      <label>计算方式<NexusSelect aria-label="计算方式" value={op} onChange={e=>operation(e.target.value)}>
        {operations.map(name=><NexusOption key={name}>{name}</NexusOption>)}
      </NexusSelect></label>
      {!counting&&<label>数值列<NexusSelect aria-label="数值列" value={field} onChange={e=>measure(e.target.value)}>
        <NexusOption value="">请选择列</NexusOption>
        {headers.filter(h=>h!==group).map(h=><NexusOption key={h} value={h}>{h}</NexusOption>)}
      </NexusSelect></label>}
    </div>
    <footer><span aria-live="polite">{!ready?'选表头，填入一个本地试算目标。':enabled?goal:'列名有重叠或过长，请先调整表头。'}</span>
      <button type="button" className="st-link" disabled={!enabled} onClick={()=>apply(goal)}>填入目标</button>
    </footer>
  </div>
}

export function RecordPreview({text,onGoal}:{text:string;onGoal?:(value:string)=>void}){
  const table=useMemo(()=>recordPreview(text),[text])
  if(!table)return null
  return <details className="record-preview">
    <summary><Table2 size={15}/><span>{table.label} 预览</span>
      <small>{table.count.toLocaleString('zh-CN')} 行 · {table.headers.length} 列</small>
      <ChevronDown size={15}/></summary>
    <div className="record-window" role="region" aria-label="表格预览，可左右滚动" tabIndex={0}>
      <table aria-label="当前输入的前六行数据">
        <thead><tr>{table.headers.map(v=><th scope="col" key={v}>{v}</th>)}</tr></thead>
        <tbody>{table.rows.map((row,i)=><tr key={i}>
          {row.map((cell,k)=><td key={k} title={cell}>{cell.length>120?cell.slice(0,120)+'…':cell}</td>)}
        </tr>)}</tbody>
      </table>
    </div>
    <small>{table.count>6?'仅显示前 6 行。':''}预览不改写原始数据，提交后会按任务要求重新检查。</small>
    {onGoal&&<ColumnGoal key={JSON.stringify(table.headers)} headers={table.headers} apply={onGoal}/>}
  </details>
}
