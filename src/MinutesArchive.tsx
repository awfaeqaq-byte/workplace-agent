import {lazy,Suspense,useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react'
import {Archive,ArrowLeft,ChevronDown,ChevronRight,ChevronUp,Download,FileText,ListChecks,RefreshCw,Search,Trash2} from 'lucide-react'
import {minuteReferences,type StoredMinutes} from '../shared/meeting-minutes.ts'
import {meetingRequest} from './meeting-audio.ts'
import {Overlay} from './ui.tsx'
import {workspaceOwner} from './workspace-intent.ts'
import {NexusSelect,NexusOption} from './NexusSelect.tsx'

import './minutes-archive.css'

const MinutesFollowup=lazy(()=>import('./MinutesFollowup.tsx'))
type Entry=Omit<StoredMinutes,'content'|'source'>
type Props={sessionRev:number;onRemoved:(id:string)=>void;download:(filename:string,content:string)=>void
  onDraft:(goal:string,notes:string,reviewAt?:string)=>void}
type Action='list'|'detail'|'remove'|'verify'
type Failure={text:string;retry:Exclude<Action,'remove'>}
const path='meetings/archive'
const code=(item:Entry)=>item.id.slice(0,8).toUpperCase()
function validEntry(item:Entry){
  return item&&typeof item.id==='string'&&/^[a-f\d-]{36}$/i.test(item.id)&&typeof item.title==='string'&&
    typeof item.day==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(item.day)&&Number.isFinite(Date.parse(item.at))
}
const two=(n:number)=>String(n).padStart(2,'0')
function savedAt(item:Entry){
  const time=new Date(item.at)
  return time.getFullYear()+'-'+two(time.getMonth()+1)+'-'+two(time.getDate())+' '+
    two(time.getHours())+':'+two(time.getMinutes())+':'+two(time.getSeconds())
}
const fold=(s:string)=>s.normalize('NFKC').toLowerCase().trim()
function datesForSearch(day:string){
  const [year,month,date]=day.split('-')
  return [day,day.replaceAll('-','/'),day.replaceAll('-',''),year+'年'+Number(month)+'月'+Number(date)+'日'].join(' ')
}
const message={list:'正在读取列表…',detail:'正在读取纪要…',remove:'正在删除…',verify:'正在核对删除结果…'}
const retryTitle={list:'重新读取列表',detail:'重新读取纪要',verify:'核对删除结果'}

function Reader({content,follow,disabled,hidden}:{content:string;follow?:(line:string)=>void;disabled:boolean;hidden:boolean}){
  const [text,find]=useState('')
  const [quotesOnly,toggle]=useState(false)
  const [line,locate]=useState('')
  const [position,seek]=useState(0)
  const paper=useRef<HTMLPreElement>(null),mark=useRef<HTMLElement>(null)
  const quotes=useMemo(()=>minuteReferences(content),[content])
  const view=useMemo(()=>quotesOnly?[...quotes].filter(([n])=>!line||n===line)
    .map(([n,value])=>'第 '+n+' 行　'+value).join('\n\n'):content,[quotes,quotesOnly,line,content])
  const query=text.trim()
  const matches=useMemo(()=>{
    if(!query)return []
    const pattern=new RegExp(query.replace(/[.*+?^$(){}|[\]\\]/g,'\\$&'),'giu')
    return Array.from(view.matchAll(pattern),m=>m.index)
  },[query,view])
  const active=matches[position]
  const step=(by:number)=>{if(matches.length)seek(i=>(i+by+matches.length)%matches.length)}
  useLayoutEffect(()=>{
    const pane=paper.current,hit=mark.current
    if(!pane)return
    pane.scrollTop=hit?pane.scrollTop+hit.getBoundingClientRect().top-pane.getBoundingClientRect().top-pane.clientHeight/3:0
  },[view,active,query,hidden])
  if(hidden)return null
  return <>
    <div className="ma-reader-controls">
      <div className="ma-search-row">
        <label className="ma-search"><Search size={16}/><input type="search" aria-label="在这份纪要中查找"
          placeholder="在这份纪要中查找" value={text} maxLength={120} autoComplete="off"
          onChange={e=>{find(e.target.value);seek(0)}} onKeyDown={e=>{
            if(e.key==='Enter'&&!e.nativeEvent.isComposing){e.preventDefault();step(e.shiftKey?-1:1)}
          }}/></label>
        {query&&<div className="ma-hits">
          <span role="status">{matches.length?position+1+' / '+matches.length:'未找到'}</span>
          <button className="icon" aria-label="上一处" title="上一处" disabled={matches.length<2} onClick={()=>step(-1)}><ChevronUp size={16}/></button>
          <button className="icon" aria-label="下一处" title="下一处" disabled={matches.length<2} onClick={()=>step(1)}><ChevronDown size={16}/></button>
        </div>}
      </div>
      <div className="ma-inline">
        {quotes.size>0?<button className="ma-scope" aria-pressed={quotesOnly} onClick={()=>{toggle(!quotesOnly);locate('');seek(0)}}>
          {quotesOnly?'查看完整纪要':'只看引用原话 · '+quotes.size}</button>:<small>这份纪要没有可定位的引用。</small>}
        {quotesOnly&&<NexusSelect aria-label="定位原文行号" value={line} onChange={e=>{locate(e.target.value);seek(0)}}>
          <NexusOption value="">全部引用</NexusOption>{[...quotes.keys()].map(n=><NexusOption key={n} value={n}>第 {n} 行</NexusOption>)}
        </NexusSelect>}
        {follow&&quotes.size>0&&<button className="btn primary ma-open" disabled={disabled} onClick={()=>follow(line)}>
          <ListChecks size={16}/>{line?'核对第 '+line+' 行':'会后跟进'}</button>}
        {quotes.size>0&&<small>存档仅含原话摘录，长句可能省略。</small>}
        {!follow&&quotes.size>0&&<small>这份纪要未关联可核实的会议，仅供查阅。</small>}
      </div>
    </div>
    <pre className="ma-document" ref={paper} tabIndex={0} aria-label={quotesOnly?'已存原话摘录':'已存纪要正文'}>{active===undefined?view:<>
      {view.slice(0,active)}<mark ref={mark}>{view.slice(active,active+query.length)}</mark>{view.slice(active+query.length)}
    </>}</pre>
  </>
}

function ArchiveSession({sessionRev,onRemoved,onDraft,download,close}:Props&{close:()=>void}){
  const [owner]=useState(()=>workspaceOwner())
  const [records,list]=useState<Entry[]>([])
  const [target,select]=useState<Entry>()
  const [selected,show]=useState<StoredMinutes>()
  const [following,follow]=useState<string>()
  const [confirm,ask]=useState(false)
  const [pending,busy]=useState<Action>()
  const [failure,warn]=useState<Failure>()
  const [notice,note]=useState('')
  const [query,search]=useState('')
  const [day,date]=useState('')
  const [sort,order]=useState('saved')
  const task=useRef<AbortController|undefined>(undefined)
  const panel=useRef<HTMLDivElement>(null)
  const backButton=useRef<HTMLButtonElement>(null)
  const scroll=useRef(0),focused=useRef('')
  const dates=[...new Set(records.map(r=>r.day).concat(day?[day]:[]))].sort().reverse()
  const terms=fold(query).split(/\s+/)
  const identifier=(item:Entry)=>records.some(row=>row.id!==item.id&&code(row)===code(item))?item.id.toUpperCase():code(item)
  const filtered=records.filter(r=>{
    if(day&&day!==r.day)return false
    const stamp=savedAt(r)
    const haystack=fold([r.title,datesForSearch(r.day),stamp,datesForSearch(stamp.slice(0,10)),'#'+r.id].join(' '))
    return terms.every(q=>haystack.includes(q))
  })
  if(sort==='day')filtered.sort((a,b)=>b.day.localeCompare(a.day))
  const clearing=!!query||!!day
  const blocked=pending==='remove'||pending==='verify'||failure?.retry==='verify'

  function abort(){
    task.current?.abort()
    task.current=undefined
  }
  function resetPosition(){
    scroll.current=0;focused.current=''
    if(panel.current)panel.current.scrollTop=0
  }
  function clear(){
    search('');date('');resetPosition()
  }
  function back(){
    abort();busy(undefined);select(undefined);show(undefined);ask(false);warn(undefined);note('');follow(undefined)
  }
  function lost(status:number){
    back()
    if(status===404&&selected){
      deleted(selected.id)
      note('这份纪要已从其他窗口删除，未创建跟进。')
    }else{
      clear();order('saved');list([])
      warn({text:'本岗位的访问权限已改变。已清空窗口，未创建跟进。',retry:'list'})
    }
  }
  function deleted(id:string){
    if(workspaceOwner()!==owner)return
    onRemoved(id)
    list(rows=>rows.filter(r=>r.id!==id))
    select(undefined);show(undefined);ask(false)
  }
  function cancel(){
    if(pending==='remove')return
    if(confirm){ask(false);note('已取消删除，这份纪要仍保留在本机。');return}
    abort();close()
  }
  async function run(op:Action,entry?:Entry){
    if(workspaceOwner()!==owner){close();return}
    if(op!=='list'&&!entry)return
    abort()
    const request=new AbortController()
    task.current=request
    const current=()=>task.current===request&&!request.signal.aborted&&workspaceOwner()===owner
    busy(op);warn(undefined);note('');ask(false)
    if(op==='list'&&panel.current)scroll.current=panel.current.scrollTop
    if(op==='detail'&&entry){
      scroll.current=panel.current?.scrollTop??scroll.current
      focused.current=entry.id
      select(entry);show(undefined)
    }
    try{
      if(op==='detail'&&entry){
        const data=await meetingRequest<StoredMinutes>(sessionRev,path+'/'+encodeURIComponent(entry.id),undefined,request.signal)
        if(data.id!==entry.id||data.day!==entry.day||data.title!==entry.title||typeof data.content!=='string'||data.content.length>80000)throw Error()
        if(current())show(data)
      }else if(op==='remove'&&entry){
        const response=await meetingRequest<{removed:true}>(sessionRev,path,{op:'remove',id:entry.id,confirmed:true},request.signal)
        if(!response.removed)throw Error()
        if(current()){deleted(entry.id);note('已删除这份本机纪要。已有跟进和导出文件不受影响。')}
      }else{
        const {records:rows}=await meetingRequest<{records:Entry[]}>(sessionRev,path,undefined,request.signal)
        if(!current())return
        if(!Array.isArray(rows)||rows.length>50||!rows.every(validEntry)||new Set(rows.map(row=>row.id)).size!==rows.length)throw Error()
        list(rows.map(({id,title,day,at})=>({id,title,day,at})))
        if(op==='verify'&&entry){
          if(rows.some(row=>row.id===entry.id)){
            select(undefined);show(undefined)
            note('已核对，这份纪要仍在列表中。如需删除，请重新打开并确认。')
          }else{deleted(entry.id);note('已核对，这份纪要已不在本机列表中。')}
        }
      }
    }catch(e){
      if(!current())return
      const status=(e as {status?:number})?.status
      if(status===401||status===403||status===409){
        clear();order('saved');list([]);show(undefined);select(undefined)
        warn({text:'当前岗位无法读取已存纪要。已清空本窗口，请确认工作区和岗位后重试。',retry:'list'})
      }else if(status===404&&entry&&op!=='verify'){
        deleted(entry.id)
        note('这份纪要已不在本机列表中，可能已从其他窗口删除。')
      }else if(op==='remove'||op==='verify'){
        warn({text:'暂时无法确认删除结果。请先核对列表，不会再次提交删除。',retry:'verify'})
      }else if(op==='detail')warn({text:'暂时无法读取这份纪要。请重试或返回列表。',retry:'detail'})
      else warn({text:'暂时无法读取列表。请检查本机工作区是否在线。',retry:'list'})
    }finally{
      if(current()){task.current=undefined;busy(undefined)}
    }
  }
  useEffect(()=>{
    void run('list')
    const leave=()=>{abort();close()}
    window.addEventListener('nexus-session-stale',leave)
    window.addEventListener('pagehide',leave)
    return ()=>{
      abort()
      window.removeEventListener('nexus-session-stale',leave)
      window.removeEventListener('pagehide',leave)
    }
  },[])
  useLayoutEffect(()=>{
    if(target){backButton.current?.focus({preventScroll:true});return}
    if(!panel.current)return
    panel.current.scrollTop=scroll.current
    const previous=Array.from(panel.current.querySelectorAll('button')).find(b=>b.dataset.entry===focused.current)
    previous?.focus({preventScroll:true})
  },[target,records])
  return <Overlay title={target?.title||'已存纪要'} sub="当前岗位 · 本机工作区" close={cancel} wide>
    <div className="mm-library ma-archive">
      {target?<div className="ma-detail">
        <div className="ma-inline ma-navigation">
          <button className="text-button" ref={backButton} disabled={blocked} onClick={()=>following===undefined?back():follow(undefined)}>
            <ArrowLeft size={15}/>{following===undefined?'返回全部纪要':'返回纪要'}</button>
          {selected&&!confirm&&following===undefined&&<div className="actions-row">
            <button className="btn" disabled={!!pending||blocked} onClick={()=>{
              if(workspaceOwner()===owner)download(selected.day+' '+selected.title,selected.content)
            }}><Download size={15}/>导出 Markdown</button>
            <button className="btn" disabled={!!pending||blocked} onClick={()=>{note('');ask(true)}}><Trash2 size={15}/>删除</button>
          </div>}
        </div>
        <div className="ma-meta"><span>会议日期 {target.day}</span><span>保存于 {savedAt(target)}</span><code>#{identifier(target)}</code></div>
        {confirm&&<div className="ma-confirm" role="group" aria-label="核对要删除的纪要">
          <strong>删除这份纪要？</strong><p>只删除上方编号的本机存档。已经创建的跟进、当前页记录和导出文件保持不变。</p>
          <div className="actions-row end"><button className="btn" onClick={cancel}>取消删除</button>
            <button className="btn" onClick={()=>void run('remove',target)}>确认删除纪要</button></div>
        </div>}
      </div>:records.length>0&&<>
        <div className="ma-filters">
          <label className="ma-search"><Search size={16}/><input type="search" autoComplete="off" aria-label="筛选已存纪要"
            placeholder="搜索标题、日期或编号" value={query} maxLength={100} onChange={e=>{search(e.target.value);resetPosition()}}/></label>
          <NexusSelect aria-label="按会议日期筛选" value={day} onChange={e=>{date(e.target.value);resetPosition()}}>
            <NexusOption value="">全部会议日期</NexusOption>{dates.map(value=><NexusOption key={value}>{value}</NexusOption>)}
          </NexusSelect>
        </div>
        <div className="ma-inline ma-facts">
          <small role="status">{clearing?'找到 '+filtered.length+' 份，共 '+records.length+' 份':'已保存 '+records.length+' / 50 份'}</small>
          {clearing&&<button className="text-button" onClick={clear}>清空筛选</button>}
          <NexusSelect aria-label="纪要排序" value={sort} onChange={e=>{order(e.target.value);resetPosition()}}>
            <NexusOption value="saved">最近保存</NexusOption><NexusOption value="day">最近开会</NexusOption>
          </NexusSelect>
          <button className="icon" aria-label="刷新列表" title="刷新列表" disabled={!!pending} onClick={()=>void run('list')}><RefreshCw size={15}/></button>
        </div>
      </>}
      {pending&&<p role="status" className="ma-notice">{message[pending]}</p>}
      {notice&&<p role="status" className="ma-notice">{notice}</p>}
      {failure&&<div className="ma-error" role="alert"><p>{failure.text}</p>
        <button className="text-button" onClick={()=>void run(failure.retry,target)}><RefreshCw size={14}/>{retryTitle[failure.retry]}</button>
      </div>}
      {!target&&records.length>0&&<div className="ma-list" ref={panel}>
        {filtered.map(entry=><button type="button" className="mm-saved ma-record" key={entry.id} data-entry={entry.id}
          disabled={!!pending} onClick={()=>void run('detail',entry)}>
          <span className="ma-date"><small>{entry.day.slice(0,4)}</small>{entry.day.slice(5).replace('-',' / ')}</span>
          <span className="ma-title"><b>{entry.title}</b><small>保存于 {savedAt(entry)}　<code>#{identifier(entry)}</code></small></span><ChevronRight size={16}/>
        </button>)}
        {!filtered.length&&<p className="ma-empty">没有符合条件的纪要。可换个标题、日期或编号。</p>}
      </div>}
      {!target&&!pending&&!records.length&&!failure&&<div className="ma-empty"><FileText size={23}/><p>暂无已保存的纪要。会后点「保存到本机」可在这里找回。</p></div>}
      {selected&&<Reader content={selected.content} hidden={following!==undefined} follow={selected.source?follow:undefined} disabled={!!pending||confirm||blocked}/>}
      {selected?.source&&following!==undefined&&<Suspense fallback={<p role="status">正在打开会后跟进…</p>}>
        <MinutesFollowup record={selected} source={selected.source} sessionRev={sessionRev} line={following}
          onDraft={onDraft} lost={lost}/>
      </Suspense>}
    </div>
  </Overlay>
}

export default function MinutesArchive(props:Props){
  const [open,show]=useState(false)
  return <>
    <button className="btn" onClick={()=>show(true)}><Archive size={15}/>已存纪要</button>
    {open&&<ArchiveSession key={props.sessionRev} {...props} close={()=>show(false)}/>}
  </>
}
