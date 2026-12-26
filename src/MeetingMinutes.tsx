import {useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react'
import {Archive,ArrowRight,Bookmark,ChevronDown,Download,FileText,LoaderCircle,NotebookPen,Quote,Sparkles,Trash2} from 'lucide-react'
import {minuteCounts,localMinutes,minutesMarkdown,type MinuteBrief,type MinuteItem,type MinuteRecord,type StoredMinutes} from '../shared/meeting-minutes.ts'
import {transcriptLimit} from '../shared/meeting-desk.ts'
import {meetingRequest} from './meeting-audio.ts'
import {Confirm,Overlay} from './ui.tsx'
import {workspaceOwner} from './workspace-intent.ts'

type Options={codex:boolean;archive:boolean}
type Props={record:MinuteRecord;sessionRev:number;expanded:boolean;options?:Options;memory?:object
  locate?:(line:number)=>void;review?:(item:MinuteItem)=>void;ongoing?:(item:MinuteItem)=>string|undefined
  dismiss?:()=>void;activate?:()=>void;removed?:Set<string>}
type StorageKey={id:string;key:string}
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
    const abort=new AbortController()
    meetingRequest<Options>(sessionRev,'chat/meeting-minutes',undefined,abort.signal)
      .then(res=>{if(!abort.signal.aborted)update(res)}).catch(()=>{})
    return ()=>abort.abort()
  },[sessionRev])
  return options
}

export function MinutesArchive({sessionRev,onRemoved}:{sessionRev:number;onRemoved:(id:string)=>void}){
  const [open,show]=useState(false)
  const [records,list]=useState<Omit<StoredMinutes,'content'>[]>()
  const [selected,select]=useState<StoredMinutes>()
  const [confirm,ask]=useState(false)
  const [pending,setPending]=useState(false)
  const [error,warn]=useState('')
  const current=useRef(0)
  const path='meetings/archive'
  async function read(id?:string){
    const token=++current.current
    setPending(true);warn('')
    try{
      const data=id?await meetingRequest<StoredMinutes>(sessionRev,path+'/'+id):
        await meetingRequest<{records:Omit<StoredMinutes,'content'>[]}>(sessionRev,path)
      if(token!==current.current)return
      if('records' in data){select(undefined);list(data.records)}
      else select(data)
    }catch(e){if(token===current.current)warn(issue(e))}
    finally{if(token===current.current)setPending(false)}
  }
  function close(){
    current.current++
    ask(false);show(false);select(undefined);list(undefined);warn('')
  }
  async function del(){
    if(!selected||pending)return
    setPending(true);warn('');ask(false)
    const token=++current.current
    try{
      await meetingRequest(sessionRev,path,{op:'remove',id:selected.id,confirmed:true})
      onRemoved(selected.id)
      if(token===current.current)void read()
    }catch(e){if(token===current.current){warn(issue(e));setPending(false)}}
  }
  return <>
    <button className="btn" onClick={()=>{show(true);void read()}}><Archive size={15}/>已存纪要</button>
    {open&&<Overlay title={selected?.title||'已存纪要'} sub="当前岗位 · 本机工作区" close={close} wide>
      <div className="mm-library">
        {selected?<><div className="meet-line">
          <button className="text-button" onClick={()=>void read()}>返回全部纪要</button>
          <div className="actions-row">
            <button className="btn" onClick={()=>download(selected.day+' '+selected.title,selected.content)}><Download size={15}/>导出 Markdown</button>
            <button className="btn" disabled={pending} onClick={()=>ask(true)}><Trash2 size={15}/>删除</button>
          </div>
        </div><pre>{selected.content}</pre>
        {confirm&&<div className="meet-warning">只删除这一份本机纪要，已创建的跟进和已导出的文件保持不变。
          <div className="actions-row"><button className="btn" onClick={()=>ask(false)}>返回</button>
            <button className="btn" onClick={()=>void del()}>确认删除纪要</button></div>
        </div>}</>:records?.map(item=><button className="mm-saved" key={item.id} disabled={pending} onClick={()=>void read(item.id)}>
          <FileText size={17}/><span>{item.title}<small>{item.day}　保存于 {new Date(item.at).toLocaleString('zh-CN')}</small></span><ArrowRight size={16}/>
        </button>)}
        {!pending&&!selected&&!records?.length&&!error&&<p>暂无已保存的纪要。会后点「保存到本机」可在这里找回。</p>}
        {pending&&<p role="status">正在读取…</p>}
        {error&&<p role="alert">{error}</p>}
      </div>
    </Overlay>}
  </>
}

export function MeetingMinutes({record,sessionRev,expanded,options,locate,review,ongoing,dismiss,activate,removed,memory=record}:Props){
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
  const [saved,setSaved]=useState(cached?.saved)
  const [evidence,view]=useState<{key:string;line:number}>()
  const [showAll,expand]=useState(false)
  const [useModel,setUseModel]=useState(cached?.useModel??false)
  const id=useRef<StorageKey|undefined>(undefined)
  const active=useRef<AbortController|undefined>(undefined)
  const local=useMemo(()=>open?localMinutes(raw,day):undefined,[open,raw,day])
  const brief=useModel&&generated?generated:local
  const groups=brief?minuteCounts(brief).filter(s=>s.items.length):[]
  const lines=useMemo(()=>open?raw.split('\n'):[],[open,raw])
  const subject=title.trim()||brief?.title||'会议记录'
  const md=useMemo(()=>brief?minutesMarkdown({...brief,title:subject},raw,day,notes,audio):'',[brief,subject,raw,day,notes,audio])
  const stored=saved?.key===md&&!removed?.has(saved.id)
  const label=brief?.method==='codex'?'Codex 整理':'本机提炼'
  const latest=useRef({raw,day,memory})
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
        await meetingRequest(sessionRev,'meetings/archive',{op:'save',confirmed:true,id:id.current.id,day,title:subject,content:md},task.signal)
        if(current())setSaved(id.current)
      }
    }catch(e){if(current())warn(issue(e))}
    finally{if(current()){setBusy(undefined);active.current=undefined}}
  }
  return <section className="panel mm" aria-label="会议纪要" id={'summary-'+record.id}>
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
    {open&&brief&&<>
      <div className="mm-summary">
        <div className="meet-line"><h3>{subject}</h3>
          <button className="text-button" disabled={!!busy} onClick={()=>edit(!editing)}>{editing?'收起编辑':'改标题和补充'}</button>
        </div>
        {editing?<div className="mm-edit">
          <label>纪要标题<input value={title} maxLength={60} placeholder={brief.title} onChange={e=>rename(e.target.value)}/></label>
          <label>我的补充<textarea rows={3} value={notes} maxLength={3000} placeholder="核对时发现的更正和遗漏，随纪要一起保存" onChange={e=>annotate(e.target.value)}/></label>
        </div>:notes&&<p className="mm-notes">{notes}</p>}
        {!!autoCount&&<small>本场曾自动建立 {autoCount} 项提醒。可查看已有职责，其他问题仍可逐条核对。</small>}
        {audio&&<small>含机器转写，请先核对人名、数字和时间。混合音轨没有身份信息。</small>}
        {brief.limited&&<small>内容较多，当前展示部分要点。请同时保留完整原文。</small>}
      </div>
      {!groups.length?<p>还没有可整理的有效发言，请补充原话。</p>:<div className="mm-groups">
        {groups.map(g=><div className="mm-group" key={g.kind} data-kind={g.kind}>
          <h4>{g.label} <span>{g.items.length}</span></h4>
          {g.items.slice(0,showAll?undefined:4).map((item,i)=>{
            const existing=ongoing?.(item)
            return <div key={i} className="mm-item">
            {(item.owner||item.deadline)&&<small>{[item.owner,item.deadline].filter(Boolean).join('　')}{item.kind==='open'&&' · 待核对'}</small>}
            <p>{item.text}</p>
            <div className="actions-row">
              {item.refs.map(ref=><button key={ref} className="mm-ref" aria-expanded={evidence?.key===g.kind+i&&evidence.line===ref}
                onClick={()=>view(evidence?.key===g.kind+i&&evidence.line===ref?undefined:{key:g.kind+i,line:ref})}>
                <Quote size={11}/>第 {ref} 行</button>)}
              {existing?<a className="text-button" href={'#/live?job='+encodeURIComponent(existing)}>查看已有职责 <ArrowRight size={13}/></a>:
                review&&(g.kind==='action'||g.kind==='open')&&<button className="text-button" disabled={!!busy} onClick={()=>review(item)}>核对跟进 <ArrowRight size={13}/></button>}
            </div>
            {evidence?.key===g.kind+i&&item.refs.includes(evidence.line)&&<blockquote>{lines[evidence.line-1]}
              {locate&&<button className="text-button" onClick={()=>locate(evidence.line)}>查看原文位置</button>}</blockquote>}
          </div>})}
        </div>)}
      </div>}
      {groups.some(g=>g.items.length>4)&&<button className="text-button" onClick={()=>expand(!showAll)}>{showAll?'收起更多条目':'展开全部要点'}</button>}
      <div className="meet-line mm-tools">
        <div className="actions-row">
          {generated&&<button className="text-button" onClick={()=>{setUseModel(!useModel);view(undefined)}}>{useModel?'对照本机提炼':'查看 Codex 版'}</button>}
          {options?.codex&&raw.length<=transcriptLimit&&<button className="btn" disabled={!!busy||!day} onClick={()=>confirm('send')}>
            {busy==='send'?<LoaderCircle size={15}/>:<Sparkles size={15}/>}{busy==='send'?'正在整理…':'用 Codex 整理'}</button>}
          {busy==='send'&&<button className="text-button" onClick={cancel}>停止整理</button>}
        </div>
        <div className="actions-row">
          {options?.archive&&<button className="btn" disabled={!!busy||!day||stored||!groups.length&&!notes.trim()} onClick={()=>confirm('save')}>
            <Bookmark size={15}/>{stored?'已保存到本机':busy==='save'?'正在保存':'保存到本机'}</button>}
          <button className="btn primary" disabled={!!busy} onClick={()=>download(day+' '+subject,md)}><Download size={15}/>导出 Markdown</button>
          <button className="text-button" onClick={()=>download(day+' 会议原文',raw,'txt')}>导出原文</button>
        </div>
      </div>
      <small>只在本标签页暂存。{raw.length>transcriptLimit?'长记录使用本机提炼，联网整理请分成三万字以内的片段。':'保存和导出包含引用原话，不含音频。'}</small>
      {error&&<p className="meet-warning" role="alert">{error}</p>}
    </>}
    {ask==='send'&&<Confirm title="仅这一次交给 Codex 整理" copy={'将会议日期和当前 '+raw.length.toLocaleString()+' 字原文发给联网 Codex，使用当前账号额度。请确认你有权分享这些发言。不会发送录音、私人补充或其他岗位资料。'}
      ok="确认发送本次原文" close={()=>confirm(undefined)} onConfirm={()=>void perform('send')}/>}
    {ask==='save'&&<Confirm title="保存这份纪要到本机" copy="纪要、引用的原话和你的补充将保存在当前工作区的本机数据库。切回本岗位可以查看，直至手动删除。"
      ok="确认保存纪要" close={()=>confirm(undefined)} onConfirm={()=>void perform('save')}/>}
    {ask==='clear'&&<Confirm title="移除本场记录" copy="当前标签页里的本场转写和未保存纪要会一并清除。已保存的纪要和职责不受影响。"
      ok="移除记录" close={()=>confirm(undefined)} onConfirm={()=>{confirm(undefined);dismiss?.()}}/>}
  </section>
}
