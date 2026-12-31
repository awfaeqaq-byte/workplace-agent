import {useEffect,useRef,useState} from 'react'
import {BellRing,Clock3,Pause,RefreshCw,Trash2} from 'lucide-react'
import type {Skill,StudioState} from '../shared/kernel.ts'
import type {StudioWatch} from '../shared/studio-watch.ts'
import {Overlay,Confirm} from './ui.tsx'
import {timeLabel} from './studio-client.ts'
import {checkedFromLink} from './review-link.ts'
import {Result,type Command} from './StudioReport.tsx'
import {NexusSelect,NexusOption} from './NexusSelect.tsx'


export function Schedule({skill,state,cmd,close,busy,error}:{error:string;skill:Skill;state:StudioState;cmd:Command;close:()=>void;busy:boolean}){
  const [file,setFile]=useState('')
  const [interval,setInterval]=useState(1440)
  const [due,setDue]=useState('')
  const [grant,setGrant]=useState(false)
  const [key]=useState(()=>crypto.randomUUID())
  const target=state.files.find(f=>f.version===file)
  return <Overlay title={'持续运行「'+skill.title+'」'} close={close}>
    <form className="st-consent" onSubmit={async e=>{
      e.preventDefault()
      if(grant&&target&&await cmd({op:'track',key,skill:skill.id,skillRev:skill.rev,name:target.name,version:target.version,interval,
        due:due?new Date(due).toISOString():undefined,confirmed:true},'开始跟踪。首次运行作为比较基准。'))close()
    }}>
      {error&&<div role="alert" className="st-issue">{error}</div>}
      <p>首次计算建立基准。文件有新版本时立即复算，结果没变就保持安静。到期仍会提醒你核实。</p>
      <label>工作区文件<NexusSelect value={file} required onChange={e=>{setGrant(false);setFile(e.target.value)}}>
        <NexusOption value="">选择可持续更新的文件</NexusOption>
        {state.files.map(f=><NexusOption key={f.version} value={f.version}>{f.name}</NexusOption>)}
      </NexusSelect></label>
      {!state.files.length&&<a className="st-link" href="#/assistant?computer=1">先将原始数据放进管家电脑</a>}
      <label>定期复算<NexusSelect value={interval} onChange={e=>{setGrant(false);setInterval(Number(e.target.value))}}>
        {[[15,'每 15 分钟'],[60,'每小时'],[360,'每 6 小时'],[1440,'每天'],[10080,'每周']].map(([n,v])=><NexusOption key={n} value={n}>{v}</NexusOption>)}
      </NexusSelect></label>
      <label>额外复核时间（可选）<input type="datetime-local" value={due} onChange={e=>{setGrant(false);setDue(e.target.value)}}/></label>
      <p>已用字段 · {skill.columns.join('、')||'文本'}<br/>仅在本机计算。停用工具、撤销设备或删除文件会停止这项跟踪。恢复文件后需重新授权。</p>
      <label className="st-check"><input type="checkbox" required checked={grant} onChange={e=>setGrant(e.target.checked)}/>允许此版本的程序持续读取上述同名文件，包括后续更新。</label>
      <div className="actions-row end">
        <button type="button" className="btn" onClick={close}>取消</button>
        <button className="btn primary" disabled={busy||!grant||!target}>开始持续复算</button>
      </div>
    </form>
  </Overlay>
}
const triggerLabels={file:'文件更新',interval:'定期复算',due:'到期核实',initial:'首轮基准'}
export function WatchList({state,cmd,busy,run}:{state:StudioState;cmd:Command;busy:boolean;run:(w:StudioWatch)=>void}){
  const [removing,setRemoving]=useState<StudioWatch>()
  const [watch,selectWatch]=useState(()=>new URLSearchParams(location.hash.split('?')[1]).get('watch'))
  const [checked,selectCheck]=useState(checkedFromLink)
  const requested=useRef<HTMLDetailsElement>(null)
  const visible=!!watch&&state.watches.some(w=>w.id===watch)
  useEffect(()=>{
    const changed=()=>{
      selectWatch(new URLSearchParams(location.hash.split('?')[1]).get('watch'))
      selectCheck(checkedFromLink())
    }
    window.addEventListener('hashchange',changed)
    return ()=>window.removeEventListener('hashchange',changed)
  },[])
  useEffect(()=>{
    if(!visible||!requested.current)return
    requested.current.open=true
    requested.current.querySelector('summary')?.focus({preventScroll:true})
    requested.current.scrollIntoView({block:'nearest'})
  },[watch,visible,checked])
  if(!state.watches.length&&!watch)return null
  return <section className="panel st-watches">
    <h3><RefreshCw size={16}/>持续复算 <small>{state.watches.filter(w=>w.status==='running'||w.status==='waiting').length} 项开启</small></h3>
    {watch&&!visible&&<p className="st-muted" role="status">当前岗位无法显示这项复算记录。</p>}
    {state.watches.map(w=>{
      const on=w.status==='running'||w.status==='waiting'
      const looking=watch===w.id&&!!checked
      const selected=looking&&on?w.history.find(item=>item.at===checked):undefined
      return <details key={w.id} ref={watch===w.id?requested:undefined} aria-current={watch===w.id?'true':undefined}>
        <summary>{w.unread&&<BellRing size={14}/>}{w.name} · {w.skillName}</summary>
        <div className="st-stack">
          <p>{w.status==='running'?'正在复算':w.next?'下次检查 '+timeLabel(w.next):w.status==='paused'?'已暂停':'已停止'}<br/>
            已核对 {w.checked} 次 · 变化 {w.changed} 次 · 静默 {w.quiet} 次</p>
          {w.due&&<p><Clock3 size={13}/> {timeLabel(w.due)} {w.dueChecked?'已到期复核':'到期再核实'}</p>}
          {w.issue&&<p>{w.issue}</p>}
          {looking&&<p className="st-observation" role="status">{selected?
            <>已定位 {timeLabel(selected.at)} 的{triggerLabels[selected.trigger]}。{selected.changed?'本次结果有变化。':''}</>:
            '这次复算已不在可查看的记录中。'}
            {w.output&&'表格只保留最近一次结果。'}</p>}
          {w.output&&<Result text={w.output}/>}
          {w.history.length>0&&<ol>{w.history.slice(0,looking?w.history.length:5).map(item=><li key={item.at} aria-current={item===selected?'true':undefined}>{timeLabel(item.at)} · {triggerLabels[item.trigger]}{item.changed?' · 结果变化':''}</li>)}</ol>}
          <div className="actions-row">
            {w.unread&&<button className="btn" disabled={busy} onClick={()=>void cmd({op:'readWatch',id:w.id,rev:w.rev})}>已查看</button>}
            {on&&w.output&&<button className="st-link" onClick={()=>run(w)}>生成本次报告</button>}
            <button className="st-link st-danger" disabled={busy} onClick={()=>setRemoving(w)}>{on?<><Pause size={12}/>停止</>:<><Trash2 size={12}/>移除记录</>}</button>
          </div>
        </div>
      </details>
    })}
    {removing&&<Confirm title={removing.next?'停止这项持续复算？':'移除跟踪记录？'} ok={removing.next?'停止复算':'移除记录'}
      copy="停止后将移除本项计算结果，工作区文件和保存的工具不会改变。" close={()=>setRemoving(undefined)}
      onConfirm={()=>{void cmd({op:removing.next?'stopWatch':'forgetWatch',id:removing.id,rev:removing.rev});setRemoving(undefined)}}/>}
  </section>
}
