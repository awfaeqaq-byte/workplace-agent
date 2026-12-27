import {useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react'
import {ArrowRight,Bookmark,ChevronDown,Download,LoaderCircle,NotebookPen,Quote,Sparkles} from 'lucide-react'
import {inspectMinutes,minuteCounts,localMinutes,minutesMarkdown,revisionNames,type MinuteBrief,type MinuteItem,type MinuteRecord} from '../shared/meeting-minutes.ts'
import {transcriptLimit} from '../shared/meeting-desk.ts'
import {meetingRequest} from './meeting-audio.ts'
import {Confirm} from './ui.tsx'
import ArchivePanel from './MinutesArchive.tsx'
import {Checks,SourceTrail,Unlisted,type View} from './MinutesChecks.tsx'
import {workspaceOwner} from './workspace-intent.ts'
import {useMeetingActivity} from './meeting-leave.tsx'
import {containsPrivateGoal} from './workbench-intent.ts'

type Options={codex:boolean;archive:boolean}
type Props={record:MinuteRecord;sessionRev:number;expanded:boolean;options?:Options;memory?:object;hidden?:boolean
  locate?:(line:number)=>void;review?:(item:MinuteItem)=>void;ongoing?:(item:MinuteItem)=>{id:string;progress?:string}|undefined
  dismiss?:()=>void;activate?:()=>void;removed?:Set<string>}
type StorageKey={id:string;key:string;linked?:boolean}
type Draft={raw:string;day:string;open:boolean;title:string;notes:string;generated?:MinuteBrief;useModel:boolean;saved?:StorageKey}
// A visit to the follow-up editor must not discard a hand-edited title,
// private annotations, or the result of a previous model call.
const drafts=new WeakMap<object,Draft>()
const issue=(e:unknown)=>e instanceof Error?e.message:'未能完成，请稍后再试。'
function download(filename:string,content:string,extension:'md'|'txt'='md'){
  const a=document.createElement('a')
  const type=extension==='txt'?'text/plain':'text/markdown'
  a.href=URL.createObjectURL(new Blob([content],{type:type+';charset=utf-8'}))
  a.download=filename.replace(/[^\p{L}\d ._-]/gu,'_').slice(0,65)+'.'+extension
  a.click()
  setTimeout(()=>URL.revokeObjectURL(a.href),5000)
}
export function useMinuteOptions(sessionRev:number){
  const [options,update]=useState<Options>()
  useEffect(()=>{
    const abort=new AbortController(),owner=workspaceOwner()
    let timer:number|undefined,waiting=false,done=false
    update(undefined)
    // A lost capability probe should not permanently hide the archive.
    // Retry only this read, never a save, delete or model invocation.
    async function check(){
      if(waiting||done||abort.signal.aborted||workspaceOwner()!==owner)return
      waiting=true
      try{
        const data=await meetingRequest<Options>(sessionRev,'chat/meeting-minutes',undefined,abort.signal)
        if(!abort.signal.aborted&&workspaceOwner()===owner){done=true;update(data)}
      }catch(e){
        const code=(e as {status?:number})?.status
        if(code&&code<500)done=true
        else if(!abort.signal.aborted&&timer===undefined)timer=window.setTimeout(check,900)
      }finally{waiting=false}
    }
    void check()
    window.addEventListener('online',check)
    return ()=>{abort.abort();clearTimeout(timer);window.removeEventListener('online',check)}
  },[sessionRev])
  return options
}

export function MinutesArchive({sessionRev,onRemoved,onDraft}:{sessionRev:number;onRemoved:(id:string)=>void;onDraft:(goal:string,notes:string,reviewAt?:string)=>void}){
  return <ArchivePanel sessionRev={sessionRev} onRemoved={onRemoved} onDraft={onDraft} download={download}/>
}

export function MeetingMinutes({record,sessionRev,expanded,options,locate,review,ongoing,dismiss,activate,removed,memory=record,hidden}:Props){
  const {raw,day,audio,autoCount}=record
  const existing=drafts.get(memory)
  const cached=existing?.raw===raw&&existing.day===day?existing:undefined
  const [open,setOpen]=useState(cached?.open??expanded)
  const [ask,confirm]=useState<'send'|'save'|'clear'>()
  const [busy,setBusy]=useState<'save'|'send'>()
  const [generated,setGenerated]=useState<MinuteBrief|undefined>(cached?.generated)
  const [notes,annotate]=useState(cached?.notes??'')
  const [title,rename]=useState(cached?.title??'')
  const [editing,edit]=useState(false)
  const [error,warn]=useState('')
  useMeetingActivity(busy==='send'?'summary':busy,error)
  const [saved,setSaved]=useState(cached?.saved)
  const [evidence,view]=useState<{key:string;line:number}>()
  const [showAll,expand]=useState(false)
  const [mode,filter]=useState<View>('all')
  const [useModel,setUseModel]=useState(cached?.useModel??false)
  const id=useRef<StorageKey|undefined>(undefined)
  const active=useRef<AbortController|undefined>(undefined)
  const local=useMemo(()=>open?localMinutes(raw,day):undefined,[open,raw,day])
  const brief=useModel&&generated?generated:local
  const checks=useMemo(()=>brief?inspectMinutes(raw,brief):undefined,[raw,brief])
  const groups=!brief||!checks?[]:mode==='changes'?[{
    kind:'change',label:'变更记录',items:checks.changes.toSorted((a,b)=>a.refs.at(-1)!-b.refs.at(-1)!)
  }]:minuteCounts(brief).filter(s=>s.items.length)
  const lines=useMemo(()=>open?raw.split('\n'):[],[open,raw])
  const subject=title.trim()||brief?.title||'会议记录'
  const md=useMemo(()=>brief?minutesMarkdown({...brief,title:subject},raw,day,notes,audio):'',[brief,subject,raw,day,notes,audio])
  const stored=saved?.key===md&&!removed?.has(saved.id)
  const label=brief?.method==='codex'?'Codex 整理':'本机提炼'
  const latest=useRef({raw,day,memory})
  useLayoutEffect(()=>{filter('all');view(undefined);expand(false)},[brief,record.id])
  useLayoutEffect(()=>{
    if(latest.current.memory!==memory){rename('');annotate('');edit(false)}
    if(latest.current.raw!==raw||latest.current.day!==day){
      setGenerated(undefined);setUseModel(false);warn('');view(undefined);confirm(undefined);setBusy(undefined);setSaved(undefined)
    }
    latest.current={raw,day,memory}
    return ()=>{active.current?.abort();active.current=undefined}
  },[raw,day,record.id,memory])
  useEffect(()=>{
    drafts.set(memory,{raw,day,open,title,notes,generated,useModel,saved})
  },[memory,raw,day,open,title,notes,generated,useModel,saved])
  function cancel(){
    active.current?.abort();active.current=undefined;setBusy(undefined)
  }
  async function perform(op:'send'|'save'){
    if(busy||!day||!raw.trim())return
    const task=new AbortController(),owner=workspaceOwner()
    active.current=task
    const current=()=>!task.signal.aborted&&active.current===task&&workspaceOwner()===owner
    confirm(undefined);warn('');setBusy(op)
    try{
      if(op==='send'){
        const data=await meetingRequest<MinuteBrief>(sessionRev,'chat/meeting-minutes',{confirmed:true,day,text:raw},task.signal,138_000)
        if(current()){setGenerated(data);setUseModel(true);view(undefined)}
      }else{
        if(id.current?.key!==md||removed?.has(id.current.id))id.current={key:md,id:crypto.randomUUID()}
        const result=await meetingRequest<{linked:boolean}>(sessionRev,'meetings/archive',{
          op:'save',confirmed:true,id:id.current.id,sourceId:record.id,day,title:subject,content:md
        },task.signal)
        if(current())setSaved({...id.current,linked:result.linked})
      }
    }catch(e){if(current())warn(issue(e))}
    finally{if(current()){setBusy(undefined);active.current=undefined}}
  }
  return <section className="panel mm" aria-label="会议纪要" id={'summary-'+record.id} hidden={hidden}>
    <div className="meet-line">
      <div className="mm-title"><span><NotebookPen size={19}/></span><div>
        <h2>{expanded?'本场会议纪要':'会议纪要'}</h2>
        <small>{day||'请先选择会议日期'} · {raw.length.toLocaleString()} 字　{open?label+' · 待核对':'决议、跟进和未决问题可回看原话'}</small>
      </div></div>
      <div className="actions-row">
        {activate&&<button className="btn" disabled={!!busy} onClick={activate}>切到本场核对 <ArrowRight size={14}/></button>}
        {dismiss&&<button className="text-button" disabled={!!busy} onClick={()=>confirm('clear')}>移除本场记录</button>}
        <button className={open?'text-button':'btn primary'} aria-expanded={open} disabled={!!busy} onClick={()=>setOpen(!open)}>
          {open?'收起纪要':'生成会议纪要'}<ChevronDown size={14}/>
        </button>
      </div>
    </div>
    {open&&brief&&checks&&<>
      <div className="mm-summary">
        <div className="meet-line"><h3>{subject}</h3>
          <button className="text-button" disabled={!!busy} onClick={()=>edit(!editing)}>{editing?'收起编辑':'改标题和补充'}</button>
        </div>
        {editing?<div className="mm-edit">
          <label>纪要标题<input value={title} maxLength={60} placeholder={brief.title} onChange={e=>rename(e.target.value)}/></label>
          <label>我的补充<textarea rows={3} value={notes} maxLength={3000} placeholder="核对时发现的更正和遗漏，随纪要一起保存" onChange={e=>annotate(e.target.value)}/></label>
        </div>:notes&&<p className="mm-notes">{notes}</p>}
        {containsPrivateGoal(title+'\n'+notes)&&<p className="meet-warning" role="status">标题或补充可能含有会议链接或访问资料。保存或导出前，请先检查并移除敏感内容。</p>}
        {!!autoCount&&<small>本场曾自动建立 {autoCount} 项提醒。可查看已有职责，其他问题仍可逐条核对。</small>}
        {audio&&<small>含机器转写，请先核对人名、数字和时间。独立入会的姓名由参会者填写。多人共用麦克风或混合音轨时，无法区分发言人。</small>}
        {brief.limited&&<small>内容较多，当前展示部分要点。请同时保留完整原文。</small>}
        {!!checks.clipped.size&&<small>有 {checks.clipped.size} 行引用较长。存档和 Markdown 只保留每行开头的摘录，请另行导出原文。</small>}
      </div>
      <Checks mode={mode} select={v=>{filter(v);view(undefined);expand(false)}} all={brief.items.length}
        changes={checks.changes.length} unlisted={checks.unlisted.length}/>
      {mode==='unlisted'?<Unlisted quotes={checks.unlisted} locate={locate} lines={lines} byLine={brief.method==='codex'}/>:
        !groups.length?<p>还没有可整理的有效发言，请补充原话。</p>:<div className={'mm-groups'+(mode==='changes'?' mck-review':'')}>
        {groups.map(g=><div className="mm-group" key={g.kind} data-kind={g.kind}>
          <h4>{g.label} <span>{g.items.length}</span></h4>
          {g.items.slice(0,showAll||mode==='changes'?undefined:4).map((item,i)=>{
            const existing=ongoing?.(item)
            return <div key={i} className="mm-item">
            {(item.owner||item.speaker||item.deadline||item.revision)&&<small className="mck-what">
              {item.revision&&<span>{revisionNames[item.revision]}</span>}
              {[item.owner||item.speaker&&'发言人 '+item.speaker,item.deadline].filter(Boolean).join('　')}
              {item.kind==='open'&&!item.revision&&' · 待核对'}</small>}
            <p>{item.text}</p>
            {item.refs.some(ref=>checks.clipped.has(ref))&&<small>长引用会截短，点行号可看完整原话。</small>}
            {existing?.progress&&<small>{existing.progress}</small>}
            <div className="actions-row">
              {item.refs.map(ref=><button key={ref} className="mm-ref" aria-expanded={evidence?.key===g.kind+i&&evidence.line===ref}
                onClick={()=>view(evidence?.key===g.kind+i&&evidence.line===ref?undefined:{key:g.kind+i,line:ref})}>
                <Quote size={11}/>第 {ref} 行</button>)}
              {(item.fragmentIds?.length??0)>1&&<button className="text-button" aria-expanded={evidence?.key===g.kind+i}
                onClick={()=>view(evidence?.key===g.kind+i?undefined:{key:g.kind+i,line:item.refs.at(-1)!})}>
                {evidence?.key===g.kind+i?'收起对照':'对照前后'}</button>}
              {existing?<a className="text-button" href={'#/live?job='+encodeURIComponent(existing.id)}>查看已有职责 <ArrowRight size={13}/></a>:
                review&&(item.kind==='action'||item.kind==='open')&&<button className="text-button" disabled={!!busy} onClick={()=>review(item)}>核对跟进 <ArrowRight size={13}/></button>}
            </div>
            {evidence?.key===g.kind+i&&item.refs.includes(evidence.line)&&<SourceTrail item={item} selected={evidence.line}
              lines={lines} locate={locate} evidence={checks.evidence}/>}
          </div>})}
        </div>)}
      </div>}
      {mode==='all'&&groups.some(g=>g.items.length>4)&&<button className="text-button" onClick={()=>expand(!showAll)}>{showAll?'收起更多条目':'展开全部要点'}</button>}
      <div className="meet-line mm-tools">
        <div className="actions-row">
          {generated&&<button className="text-button" onClick={()=>{setUseModel(!useModel);view(undefined)}}>{useModel?'对照本机提炼':'查看 Codex 版'}</button>}
          {options?.codex&&raw.length<=transcriptLimit&&<button className="btn" disabled={!!busy||!day} onClick={()=>confirm('send')}>
            {busy==='send'?<LoaderCircle size={15}/>:<Sparkles size={15}/>}{busy==='send'?'正在整理…':'用 Codex 整理'}</button>}
          {busy==='send'&&<button className="text-button" onClick={cancel}>停止整理</button>}
        </div>
        <div className="actions-row">
          {options?.archive&&<button className="btn" disabled={!!busy||!day||stored||!brief.items.length&&!notes.trim()} onClick={()=>confirm('save')}>
            <Bookmark size={15}/>{stored?'已保存到本机':busy==='save'?'正在保存':'保存到本机'}</button>}
          <button className="btn primary" disabled={!!busy} onClick={()=>download(day+' '+subject,md)}><Download size={15}/>导出 Markdown</button>
          <button className="text-button" onClick={()=>download(day+' 会议原文',raw,'txt')}>导出原文</button>
        </div>
      </div>
      {stored?<small role="status">{saved?.linked?'可在已存纪要中核对原话和跟进进度。保存不会新增职责。':'已保存可查阅的副本。未核实原会议来源，请在本页核对跟进。'}</small>:
        <small>只在本标签页暂存。{raw.length>transcriptLimit?'长记录使用本机提炼，联网整理请分成三万字以内的片段。':'保存和导出包含引用原话，不含音频。'}</small>}
      {error&&<p className="meet-warning" role="alert">{error}</p>}
    </>}
    {ask==='send'&&<Confirm title="仅这一次交给 Codex 整理" copy={'将会议日期和当前 '+raw.length.toLocaleString()+' 字原文发给联网 Codex，使用当前账号额度。请确认你有权分享这些发言。不会发送录音、私人补充或其他岗位资料。'}
      ok="确认发送本次原文" close={()=>confirm(undefined)} onConfirm={()=>void perform('send')}/>}
    {ask==='save'&&<Confirm title="保存这份纪要到本机" copy="本机仅为当前岗位保存纪要、引用原话和你的补充，直至手动删除。能核实原会议时，也会保存场次编号、是否含音频转写和已有提醒数，方便以后查看跟进。不会新增职责或通知他人。"
      ok="确认保存纪要" close={()=>confirm(undefined)} onConfirm={()=>void perform('save')}/>}
    {ask==='clear'&&<Confirm title="移除本场记录" copy="当前标签页里的本场转写和未保存纪要会一并清除。已保存的纪要和职责不受影响。"
      ok="移除记录" close={()=>confirm(undefined)} onConfirm={()=>{confirm(undefined);dismiss?.()}}/>}
  </section>
}
