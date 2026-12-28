import {ArrowUpRight,Check,Clock3,FileSpreadsheet,Pause,RefreshCw} from 'lucide-react'
import type {WatchDetail} from '../shared/studio-watch.ts'
import {Result} from './StudioReport.tsx'
import {timeLabel} from './studio-client.ts'
import {Confirm} from './ui.tsx'
import {useRuntimeRecord,type RecordSpec} from './useRuntimeRecord.ts'
import './studio.css'
import './home-calculation.css'

type Command={id:string;rev:number;op:'stopWatch'|'readWatch'}
const active=(w:WatchDetail)=>w.status==='waiting'||w.status==='running'
const calculation:RecordSpec<WatchDetail>={
  path:'/v1/studio/watch',identity:w=>w,readAfterWrite:true,canConfirm:w=>active(w)&&!w.awaitingSource,
  denied:'当前岗位已无法查看这项复算。',unavailable:'暂时无法读取复算记录，请刷新核对最新进度。'
}
const reasons={initial:'首次核算',interval:'定期复算',file:'文件更新',due:'到期复核'}
const statuses={running:'正在复算',waiting:'跟进中',paused:'已暂停',stopped:'已停止'}

export function HomeCalculation({id,sessionRev}:{id:string;sessionRev:number}){
  const {view:w,error,busy,review,confirm,read,stale}=useRuntimeRecord<WatchDetail,Command>(calculation,id,sessionRev)
  const latest=w?.history[0]
  if(stale)return <p role="alert">工作区已切换，请重新打开任务。</p>
  return <section className="hc-record" aria-label="复算详情" aria-busy={busy}>
    <div className="hc-heading">
      <strong>{w?.skillName??'核对复算记录'}</strong>
      <button className="text-button" type="button" onClick={()=>void read()} disabled={busy}>
        <RefreshCw size={14}/>刷新结果</button>
    </div>
    {error?<p role="alert">{error}</p>:!w?<p role="status">正在核对当前版本…</p>:<>
      <div className="hc-source"><FileSpreadsheet size={16}/><span>{w.name}</span>
        <b data-active={active(w)}>{statuses[w.status]}</b></div>
      {w.awaitingSource?<p className="hc-hint" role="status">底稿已更新或授权变化。已隐藏旧结果，等待后台核对。</p>:
        w.output&&latest?<div className="hc-value">
          <small>{timeLabel(latest.at)} · {reasons[latest.trigger]}{latest.changed?' · 结果有变化':''}</small>
          <Result text={w.output}/>
        </div>:active(w)?<p role="status">首次结果将在核对完成后显示。</p>:null}
      {w.issue&&<p className="hc-hint">{w.issue}</p>}
      <div className="hc-schedule">
        {active(w)&&!w.awaitingSource&&w.status!=='running'&&w.next&&<span><Clock3 size={14}/>下次检查 {timeLabel(w.next)}</span>}
        {w.due&&(active(w)||w.dueChecked)&&<span>{w.dueChecked?'已到期复核':'约定复核'} {timeLabel(w.dueChecked??w.due)}</span>}
      </div>
      {!!w.history.length&&<details>
        <summary>已核对 {w.checked} 次 · 变化 {w.changed} 次 · 静默 {w.quiet} 次</summary>
        <ol>{w.history.map((h,i)=><li key={h.at+i}>
          <time dateTime={h.at}>{timeLabel(h.at)}</time><span>{reasons[h.trigger]}{h.changed?' · 变化':''}</span>
        </li>)}</ol>
        <small>最多显示最近 12 次检查，只保留与当前底稿匹配的最新结果。</small>
      </details>}
      <footer>
        {w.unread&&!w.awaitingSource&&<button type="button" className="btn primary" disabled={busy}
          onClick={()=>void read({op:'readWatch',id,rev:w.rev})}><Check size={15}/>已查看</button>}
        <a href={'#/studio?watch='+id}>执行中心 <ArrowUpRight size={14}/></a>
        {active(w)&&<button type="button" className="text-button" disabled={busy}
          onClick={()=>confirm(w.rev)}><Pause size={14}/>停止复算</button>}
      </footer>
      {active(w)&&review===w.rev&&<Confirm title="停止这项持续复算？" ok="确认停止"
        copy={'将停止对「'+w.name+'」的检查并清除本项结果，保留工作文件和工具。'}
        close={()=>confirm(undefined)} onConfirm={()=>void read({op:'stopWatch',id,rev:w.rev})}/>}
    </>}
  </section>
}
