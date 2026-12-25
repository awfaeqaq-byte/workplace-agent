import {useCallback,useEffect,useRef,useState} from 'react'
import {ArrowRight,ChevronRight,Clock3,FileCode2,FolderOpen,History,Layers3,Library,Plus,RefreshCw,Trash2} from 'lucide-react'
import type {Actor} from '../shared/flows.ts'
import type {Intent,Skill,StudioCommand,StudioState} from '../shared/kernel.ts'
import {draft,examples,ongoing,statusLabel,studioApi,timeLabel} from './studio-client.ts'
import {WatchList,Schedule} from './StudioWatch.tsx'
import {StudioForm} from './StudioForm.tsx'
import {StudioReport,type Command} from './StudioReport.tsx'
import {Confirm,Loading} from './ui.tsx'
import './studio.css'

export function Studio({actor,sessionRev:rev}:{actor:Actor;sessionRev:number}){
  const [state,setState]=useState<StudioState>()
  const [input,setInput]=useState(()=>draft(actor,rev))
  const [selected,show]=useState(()=>{
    const value=new URLSearchParams(location.hash.split('?')[1]).get('run')??''
    return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)?value:''
  })
  const view=useRef({id:selected,tools:false})
  const select=(id:string)=>{view.current.id=id;show(id)}
  const [schedule,setSchedule]=useState<Skill>()
  const [tab,openTab]=useState<'runs'|'skills'>('runs')
  const setTab=(t:'runs'|'skills')=>{view.current.tools=t==='skills';openTab(t)}
  const [busy,setBusy]=useState(false)
  const [error,warn]=useState('')
  const [notice,tell]=useState('')
  const [remove,removeSet]=useState<{name:string;cmd:StudioCommand}>()
  const [offline,setOffline]=useState('')
  const controller=useRef(new AbortController())
  const last=useRef(0)
  const locked=useRef(false)
  const retry=useRef<{key:string;input:Intent}|undefined>(undefined)
  const load=useCallback(async()=>{
    const mine=++last.current,signal=controller.current.signal
    try{
      const result=await studioApi<StudioState>(rev,signal,undefined,view.current)
      if(mine!==last.current||signal.aborted||result.actor!==actor)return
      setState(result);setOffline('')
    }catch(e){
      if(signal.aborted||mine!==last.current)return
      if([401,403,409].includes((e as {status?:number}).status??0))setState(undefined)
      setOffline(e instanceof TypeError?'连接中断，显示的进度可能已过期。':(e as Error).message)
    }
  },[rev,actor])
  const active=state?.runs.filter(r=>ongoing(r.status)).length??0
  const tracking=!!state?.watches.some(w=>w.next)
  useEffect(()=>{
    controller.current=new AbortController()
    void load()
    return ()=>controller.current.abort()
  },[load])
  useEffect(()=>{
    const update=()=>{if(!document.hidden&&!locked.current)void load()}
    const t=setInterval(update,active?1400:tracking?4500:17000)
    document.addEventListener('visibilitychange',update)
    return ()=>{clearInterval(t);document.removeEventListener('visibilitychange',update)}
  },[load,active,tracking])
  useEffect(()=>{
    if(!notice)return
    const timer=setTimeout(()=>tell(''),4800)
    return ()=>clearTimeout(timer)
  },[notice])
  const cmd:Command=async(c,message)=>{
    if(locked.current)return false
    locked.current=true;setBusy(true);warn('');tell('')
    try{
      const {id}=await studioApi<{id:string}>(rev,controller.current.signal,c)
      if(c.op==='create'){
        retry.current=undefined
        select(id);setTab('runs')
        window.scrollTo({top:0})
      }
      if(c.op==='delete')select('')
      if(c.op==='save')setTab('skills')
      window.dispatchEvent(new Event('studio-changed'))
      if(message)tell(message)
      await load()
      return true
    }catch(e){
      if(!controller.current.signal.aborted){
        warn(e instanceof TypeError||e instanceof DOMException?'网络中断，请保留本页，重连后先核对执行记录。在原表单重试相同委托会沿用原操作号。':(e as Error).message)
        await load()
      }
      return false
    }finally{locked.current=false;setBusy(false)}
  }
  const start=(intent:Intent)=>{
    if(!retry.current||JSON.stringify(retry.current.input)!==JSON.stringify(intent))
      retry.current={key:crypto.randomUUID(),input:intent}
    void cmd({op:'create',...retry.current})
  }
  const compose=(values:Partial<typeof input>={})=>{
    setInput({...draft(),...values});select('');warn('');tell('');window.scrollTo({top:0})
  }
  const run=state?.runs.find(r=>r.id===selected)
  return <div className="studio">
    <div className="page-header">
      <div><h1>执行中心</h1><p className="st-muted">交代目标，检查过程，把有用的方法留下来。</p></div>
      <div className="actions-row">
        <button className="btn" title="刷新进度" aria-label="刷新进度" disabled={busy} onClick={()=>void load()}><RefreshCw size={15}/></button>
        <button className="btn primary" onClick={()=>compose()} disabled={busy}><Plus size={16}/>新委托</button>
      </div>
    </div>
    {(offline||error||state?.setupIssue)&&<div className="st-issue" role="alert">{offline||error||state?.setupIssue}</div>}
    {notice&&<div className="st-notice" role="status">{notice}</div>}
    {!state?!offline&&<Loading/>:<div className="st-layout">
      {run?.summaryOnly?<Loading/>:run?<StudioReport error={error||offline} key={run.id} r={run} command={cmd} busy={busy} back={()=>{select('');warn('')}} edit={script=>compose({...input,mode:'custom',goal:run.goal,script})}
        remove={()=>removeSet({name:'这条执行记录',cmd:{op:'delete',id:run.id,rev:run.rev}})}/>:
        <div className="st-stack">
          <StudioForm reload={load} state={state} d={input} set={v=>{setInput(v);warn('')}} rev={rev} busy={busy} start={start} warn={warn}/>
          <div className="st-tries">
            <span>填入示例</span>
            {Object.entries(examples).map(([name,sample])=><button key={name} disabled={busy} onClick={()=>compose(sample)}>{name}<ArrowRight size={13}/></button>)}
          </div>
        </div>}
      <aside className="st-sidebar">
        <WatchList state={state} cmd={cmd} busy={busy} run={w=>{
          const f=state.files.find(v=>v.version===w.history[0]?.version)
          if(f)compose({mode:'skill',skill:w.skill+'@'+w.skillRev,goal:'复核「'+w.skillName+'」',kind:'file',file:f.version})
        }}/>
        <section className="panel">
          <div className="st-tabs st-library">
            <button aria-pressed={tab==='runs'} onClick={()=>{setTab('runs');void load()}}><History size={16}/>执行记录{active>0&&<b>{active}</b>}</button>
            <button aria-pressed={tab==='skills'} onClick={()=>{setTab('skills');void load()}}><Library size={16}/>我的工具 <small>{state.skills.length}</small></button>
          </div>
          {tab==='runs'?(state.runs.length?<div className="st-list">
            {state.runs.map(r=><button type="button" key={r.id} aria-current={run?.id===r.id?'true':undefined} className="st-item" onClick={()=>{select(r.id);void load();warn('');window.scrollTo({top:0})}}>
              <div><b>{r.goal}</b><ChevronRight size={15}/></div>
              <div><span className={'st-state '+r.status}>{statusLabel[r.status]}</span><small>{timeLabel(r.started)}</small></div>
            </button>)}
          </div>:<div className="st-empty"><Clock3 size={22}/><b>还没有执行记录</b><p>提交后可以关掉网页，稍后回来查进度。运行服务需要保持在线。</p></div>):
          (state.skills.length?<div className="st-list">
            {state.skills.map(s=><div key={s.id} className="st-item st-skill">
              <div><b>{s.title}</b><span className={'st-state '+(s.enabled?'done':'cancelled')}>{s.enabled?'已启用':'已停用'}</span></div>
              {s.description&&<p>{s.description}</p>}
              <p>已用字段 · {s.columns.join('、')||'文本'}</p>
              <details><summary>查看工具 · {s.version.slice(0,8)}</summary><pre>{s.body}</pre>
                {!!s.examples?.length&&<pre>{JSON.stringify(s.examples,null,2)}</pre>}
              </details>
              <div className="actions-row">
                {s.enabled&&<button type="button" className="btn primary" onClick={()=>compose({mode:'skill',goal:'使用「'+s.title+'」核对新资料',skill:s.id+'@'+s.rev})}>换资料运行</button>}
                {s.enabled&&<button className="st-link" disabled={busy} onClick={()=>{warn('');setSchedule(s)}}>持续复算</button>}
                <button className="st-link" disabled={busy} onClick={()=>void cmd({op:'toggle',id:s.id,rev:s.rev,enabled:!s.enabled})}>{s.enabled?'停用':'重新启用'}</button>
                {!s.enabled&&<button className="st-link st-danger" aria-label={'删除工具 '+s.title} disabled={busy}
                  onClick={()=>removeSet({name:'工具「'+s.title+'」',cmd:{op:'deleteSkill',id:s.id,rev:s.rev}})}><Trash2 size={15}/></button>}
              </div>
            </div>)}
          </div>:<div className="st-empty"><FileCode2 size={22}/><b>把一次试算变成常用工具</b><p>运行、检查并保存程序后，就可以换一批资料继续使用。</p><button className="st-link" onClick={()=>compose({mode:'author'})}>生成分析工具 <ArrowRight size={14}/></button></div>)}
        </section>
        <div className="panel st-links">
          <a href="#/assistant?computer=1"><FolderOpen size={17}/>管家电脑<span>{state.files.length} 份文件</span><ChevronRight size={14}/></a>
          <a href="#/live"><Layers3 size={17}/>主动调查<span>{state.jobs.length} 份可用</span><ChevronRight size={14}/></a>
        </div>
      </aside>
    </div>}
    {schedule&&state&&<Schedule error={error||offline} state={state} cmd={cmd} busy={busy} skill={schedule} close={()=>setSchedule(undefined)}/>}
    {remove&&<Confirm title={'删除'+remove.name+'？'} copy="删除后不能恢复。单独保存过的文件、工具及已经发生的外部操作不会改变。" ok="确认删除"
      close={()=>removeSet(undefined)} onConfirm={()=>{void cmd(remove.cmd);removeSet(undefined)}}/>}
  </div>
}
