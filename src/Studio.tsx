import {useCallback,useEffect,useLayoutEffect,useRef,useState} from 'react'
import {ArrowRight,ChevronRight,FileCode2,FolderOpen,History,Layers3,Library,Plus,RefreshCw,Trash2} from 'lucide-react'
import type {Actor} from '../shared/flows.ts'
import type {Intent,Skill,StudioCommand,StudioState} from '../shared/kernel.ts'
import {draft,examples,ongoing,studioApi,studioEntry} from './studio-client.ts'
import {useOpeningDraft} from './use-opening-draft.ts'
import {WatchList,Schedule} from './StudioWatch.tsx'
import {StudioForm} from './StudioForm.tsx'
import {StudioExamples} from './StudioExamples.tsx'
import {RunList} from './RunList.tsx'
import {editorMemory,workspaceOwner} from './workspace-intent.ts'
import type {Draft} from './studio-client.ts'
import {StudioReport,type Command} from './StudioReport.tsx'
import {Confirm,Loading} from './ui.tsx'
import './studio.css'

type LocalDraft=Pick<Draft,'goal'|'text'|'script'|'mode'|'samples'>
const unfinished=editorMemory<LocalDraft>()
const displaced=editorMemory<LocalDraft>()
function linkedRun(){
  const value=new URLSearchParams(location.hash.split('?')[1]).get('run')??''
  return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)?value:''
}

export function Studio({actor,sessionRev:rev}:{actor:Actor;sessionRev:number}){
  const [state,setState]=useState<StudioState>()
  const [owner]=useState(workspaceOwner)
  const entry=useOpeningDraft(studioEntry)
  const [initial]=useState(()=>draft(actor,rev,entry))
  const [peerDraft,setPeerDraft]=useState(!!entry?.peerNote&&!!initial.text)
  const [saved]=useState(()=>!initial.goal?unfinished.read(owner):undefined)
  const [restored,setRestored]=useState(!!saved)
  const [previousNote]=useState(()=>initial.kind==='job'?unfinished.read(owner):undefined)
  const [recoverable,recover]=useState(()=>!!previousNote||!!displaced.read(owner))
  useLayoutEffect(()=>{
    if(!previousNote)return
    displaced.save(owner,previousNote)
    unfinished.save(owner,undefined)
  },[owner,previousNote])
  const fromEntry=useRef(!!initial.goal&&!initial.text&&initial.kind==='note')
  const [revising,setRevising]=useState(false)
  const [input,setInput]=useState<Draft>(()=>({...initial,...saved}))
  // The report may show only its own, still-open input. No second copy, no
  // persistence and no fallback to a different draft with the same goal.
  const [submitted]=useState(()=>new WeakMap<Draft,string>())
  const update=(d:Draft)=>{
    fromEntry.current=false
    setInput(d);warn('');setRestored(false);setRevising(false)
    // Keep peer material ephemeral and leave the existing editor's undo slots intact.
    if(peerDraft)return
    const local=d.mode==='agent'||d.mode==='author'||d.mode==='custom'
    // Never revive a model/service selection, a file or a permission. Only the
    // local note editor can resume without asking the user to choose a source.
    const safe=local&&d.kind==='note'&&!d.lookup
    const next={goal:d.goal,text:safe?d.text:'',script:safe?d.script:'',mode:safe?d.mode:'agent' as const,samples:safe?d.samples:[]}
    unfinished.save(owner,next.goal||next.text||next.script?next:undefined)
  }
  const [selected,show]=useState(linkedRun)
  const [fetched,inspected]=useState('')
  const view=useRef({id:selected,tools:false})
  const select=(id:string)=>{
    view.current.id=id;show(id)
    if(location.hash.startsWith('#/studio')&&(id||linkedRun())) {
      history.replaceState(history.state,'',id?'#/studio?run='+id:'#/studio')
    }
  }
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
      const requested={...view.current}
      const result=await studioApi<StudioState>(rev,signal,undefined,requested)
      if(mine!==last.current||signal.aborted||result.actor!==actor)return
      setState(result);inspected(requested.id);setOffline('')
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
    const change=()=>{
      if(locked.current||!location.hash.startsWith('#/studio'))return
      select(linkedRun());warn('');tell('')
      void load()
    }
    window.addEventListener('hashchange',change)
    void load()
    return ()=>{controller.current.abort();window.removeEventListener('hashchange',change)}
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
        if(c.input.source.kind==='note'&&c.input.source.text===input.text)submitted.set(input,id)
        if(!peerDraft){
          unfinished.save(owner,undefined)
          displaced.save(owner,undefined);recover(false)
        }
        setRestored(false);setRevising(false);fromEntry.current=false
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
  // Put focus on the fresh form during the same commit. A later frame
  // could steal focus back from someone already editing their materials.
  const studio=useRef<HTMLDivElement>(null)
  const focusGoal=useRef(false)
  useLayoutEffect(()=>{
    if(!focusGoal.current)return
    focusGoal.current=false
    studio.current?.querySelector<HTMLTextAreaElement>('.st-goal')?.focus({preventScroll:true})
  },[input])
  const compose=(values:Partial<typeof input>={},fromReport=false,discard=false)=>{
    // An unrelated half-written request is never a source for a historical program.
    // Keep the text-only undo slot until the user starts editing the replacement.
    if(!fromReport){
      // Opening two examples in a row should still restore the user's text,
      // not an untouched example. The temporary slot has the same owner and
      // expiry as editor drafts. Never carry an engine or a scoped selection.
      const prior=unfinished.read(owner)??(fromEntry.current?{goal:initial.goal,text:'',mode:'agent' as const,script:'',samples:[]}:undefined)
      if(discard||prior){
        displaced.save(owner,discard?undefined:prior)
        recover(!discard&&!!prior)
      }
      unfinished.save(owner,undefined)
      fromEntry.current=false
    }
    setPeerDraft(false);setRestored(false);setRevising(fromReport)
    focusGoal.current=true
    setInput({...draft(),...values});select('');warn('');tell('');window.scrollTo({top:0})
  }
  const restoreDisplaced=()=>{
    const previous=displaced.read(owner)
    displaced.save(owner,undefined);recover(false)
    if(!previous){tell('上份草稿已过期，当前输入没有改变。');return}
    unfinished.save(owner,previous)
    focusGoal.current=true
    setInput({...draft(),...previous});setRestored(true);setRevising(false)
    warn('');tell('')
  }
  const undoRevision=()=>{
    const prior=unfinished.read(owner)
    if(!prior){tell('原草稿已过期，请重新输入。');return}
    setPeerDraft(false);setInput({...draft(),...prior});setRestored(true);setRevising(false)
  }
  const run=state?.runs.find(r=>r.id===selected)
  const model=!!state?.models.some(m=>m.available&&m.id!=='rules')
  return <div className="studio" ref={studio}>
    <div className="page-header">
      <div><h1>执行中心</h1><p className="st-muted">交代目标，检查过程，把有用的方法留下来。</p></div>
      <div className="actions-row">
        {state&&!selected&&<button className="btn st-jump" type="button" onClick={()=>{
          const first=document.querySelector<HTMLButtonElement>('.studio .st-starters button,.studio .st-tries button')
          first?.focus({preventScroll:true})
          first?.scrollIntoView({block:'center'})
        }}>查看示例</button>}
        <button className="btn" title="刷新进度" aria-label="刷新进度" disabled={busy} onClick={()=>void load()}><RefreshCw size={15}/></button>
        <button className="btn primary" onClick={()=>compose()} disabled={busy}><Plus size={16}/>新委托</button>
      </div>
    </div>
    {(offline||error||state?.setupIssue)&&<div className="st-issue" role="alert">{offline||error||state?.setupIssue}</div>}
    {notice&&<div className="st-notice" role="status">{notice}</div>}
    {!state?!offline&&<Loading/>:<div className="st-layout">
      {selected&&fetched!==selected&&!offline?<Loading/>:
       selected&&!run?<section className="panel no-access"><h2>当前岗位找不到这条委托</h2><p>记录可能已移除。可以从执行记录中重新选择。</p><button className="btn" onClick={()=>select('')}>返回委托</button></section>:
      run?.summaryOnly?<Loading/>:run?<StudioReport actor={actor} revision={rev} error={error||offline} key={run.id} r={run} command={cmd} busy={busy} back={()=>{select('');warn('')}} edit={script=>compose({mode:'custom',goal:run.goal,script},true)}
        catalog={state} online={!offline&&workspaceOwner()===owner}
        original={!offline&&workspaceOwner()===owner&&submitted.get(input)===run.id?input.text.trim():undefined}
        remove={()=>removeSet({name:'这条执行记录',cmd:{op:'delete',id:run.id,rev:run.rev}})}/>:
        <div className="st-stack">
          {peerDraft&&<div className="nx-draft-note" role="status">
            <span>已带入小组问答。请核对资料并选择引擎，提交后才会执行，结果不会回传给队友。离开本页不会保存这份草稿。</span>
            {unfinished.read(owner)&&<button type="button" disabled={busy} onClick={undoRevision}>恢复原草稿</button>}
          </div>}
          {revising&&<p className="nx-draft-note" role="status"><span>仅带入历史程序和目标。请重新选择资料、填写核对样例。</span>
            {unfinished.read(owner)&&<button type="button" onClick={undoRevision}>恢复原草稿</button>}</p>}
          {restored&&<p className="nx-draft-note" role="status"><span>已恢复未提交内容，请重新核对资料、引擎与授权。</span>
            <button type="button" disabled={busy} onClick={()=>compose({},false,true)}>清除草稿</button></p>}
          {recoverable&&!revising&&!restored&&!peerDraft&&<div className="nx-draft-note" role="status">
            <span>上份草稿暂存 15 分钟，只恢复文字和本机样例。</span>
            <button type="button" disabled={busy} onClick={restoreDisplaced}>恢复上份草稿</button>
          </div>}
          <StudioForm reload={load} state={state} d={input} set={update} rev={rev} busy={busy} start={start} warn={warn}
            tryShortfall={()=>compose(examples['核算交付缺口'])}/>
          {(!!state.runs.length||tab==='skills')&&<StudioExamples compact busy={busy} model={model} fill={compose}/>}
        </div>}
      <aside className="st-sidebar">
        <WatchList state={state} cmd={cmd} busy={busy} run={w=>{
          const f=state.files.find(v=>v.version===w.history[0]?.version)
          if(f)compose({mode:'skill',skill:w.skill+'@'+w.skillRev,goal:'复核「'+w.skillName+'」',kind:'file',file:f.version})
        }}/>
        <section className="panel">
          <div className="st-tabs st-library nx-segmented" data-segment-count={2} data-segment-index={tab==='runs'?0:1}>
            <button aria-pressed={tab==='runs'} onClick={()=>{setTab('runs');void load()}}><History size={16}/>执行记录{active>0&&<b>{active}</b>}</button>
            <button aria-pressed={tab==='skills'} onClick={()=>{setTab('skills');void load()}}><Library size={16}/>我的工具 <small>{state.skills.length}</small></button>
          </div>
          {tab==='runs'?(state.runs.length?<RunList runs={state.runs} selected={run?.id} busy={busy} open={r=>{
            select(r.id);void load();warn('');window.scrollTo({top:0})
          }}/>:<StudioExamples busy={busy} model={model} fill={compose}/>):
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
