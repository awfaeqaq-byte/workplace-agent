import {useState} from 'react'
import {ChevronRight,Search,X} from 'lucide-react'
import type {Run} from '../shared/kernel.ts'
import {statusLabel,timeLabel} from './studio-client.ts'

type Props={runs:Run[];selected?:string;busy:boolean;open:(run:Run)=>void}
const normalize=(s:string)=>s.normalize('NFKC').trim().toLowerCase()
function displayTime(r:Run,precise:boolean){
  return precise?new Date(r.started).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}):timeLabel(r.started)
}
export function RunList({runs,selected,busy,open}:Props){
  const [query,setQuery]=useState('')
  const [watch,setWatch]=useState(false)
  const counts=new Map<string,number>()
  for(const r of runs)counts.set(r.goal,(counts.get(r.goal)??0)+1)
  const visible=runs.filter(r=>(!watch||['approval','unknown','failed'].includes(r.status))&&
    normalize([r.goal,statusLabel[r.status],r.id.slice(0,8),timeLabel(r.started)].join(' ')).includes(normalize(query)))
  return <>
    {(runs.length>4||query||watch)&&<div className="st-find-runs">
      <label><Search size={15}/><input type="text" value={query} maxLength={100} aria-label="搜索执行记录"
        onChange={e=>setQuery(e.target.value)} placeholder="标题、编号或进度"/></label>
      {query&&<button className="icon" aria-label="清空记录搜索" onClick={()=>setQuery('')}><X size={14}/></button>}
      <button type="button" aria-pressed={watch} onClick={()=>setWatch(v=>!v)}>待处理</button>
    </div>}
    <div className="st-list" aria-label="执行记录列表">
      {visible.map(r=>{
        const repeat=(counts.get(r.goal)??0)>1
        return <button type="button" key={r.id} aria-current={selected===r.id?'true':undefined} className="st-item"
          title={r.goal+' · '+r.id.slice(0,8)} disabled={busy} onClick={()=>open(r)}>
          <div><b>{r.goal}</b><ChevronRight size={15}/></div>
          <div><span className={'st-state '+r.status}>{statusLabel[r.status]}</span>
            {repeat&&<code className="st-batch">#{r.id.slice(0,6)}</code>}
            <small>{displayTime(r,repeat)}</small>
          </div>
        </button>
      })}
      {!visible.length&&<div className="st-empty">
        <b>{query?'没有找到对应记录':'暂无需要处理的记录'}</b>
        <button className="st-link" type="button" onClick={()=>{setWatch(false);setQuery('')}}>显示全部记录</button>
      </div>}
    </div>
  </>
}
