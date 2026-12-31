import {useCallback,useLayoutEffect,useMemo,useRef,useState,type ReactNode} from 'react'
import {ArrowDown,ChevronDown,ChevronUp,CircleAlert,CircleCheck,Clock3,LoaderCircle,Monitor,Search,X} from 'lucide-react'
import type {Turn} from '../shared/chat.ts'
import type {DesktopDraft,DesktopTask} from '../shared/desktop.ts'
import type {WorkspaceState} from '../shared/workspace.ts'
import {webReview,webChoices} from '../shared/web-intent.ts'
import {ChatTurn,mark,type Live} from './ChatTurn.tsx'
import {desktopTaskName,desktopTaskText,needsAttention,needsReview} from './DesktopTask.tsx'
import {findRounds} from './chat-draft.ts'

function followUps(last:Turn){
  if(last.kind==='mail')return ['精简成三句','改成微信','有哪些依据？']
  if(last.kind==='document')return ['精简到三句','改成工作群通知']
  if(last.desk==='sales')return ['查询价，拟回访邮件','还缺哪些信息？']
  if(last.desk==='meeting')return ['按人整理待办清单','谁改过期限？']
  if(last.desk==='pricing')return ['整理成内部说明','核对计算过程']
  return ['再具体一点','用一句话总结']
}

function browserPrompts(last:Turn|undefined,browserOnly:boolean){
  const fallback=browserOnly?['概括当前网页','向下滚动网页并读取正文']:['列出工作区里的文件','概括当前网页']
  if(!last?.workspace)return fallback
  if(/需要核对网页|未能核对页面|网页操作未完成/.test(last.steps.at(-1)?.title??''))return ['重新读取当前页面']
  return fallback
}

// Local UI events stay out of the persisted transcript and provider context.
export type DesktopLine={id:string;tool?:string;anchor?:string;question:string;reply:string;task?:DesktopTask;draft?:DesktopDraft}

// The runtime retains only its last step. Keep the transitions this page
// actually observed, without reconstructing missed steps or saving a page.
function DesktopProgress({task,reopen}:{task:DesktopTask;reopen?:()=>void}){
  const [steps,record]=useState<DesktopTask[]>([])
  useLayoutEffect(()=>{
    if(task.state==='running')record(prev=>prev.at(-1)?.step===task.step?prev:[...prev.slice(-23),task])
  },[task])
  const waiting=needsAttention(task)
  const running=task.state==='running'
  const review=needsReview(task)
  const Icon=waiting?Clock3:running?LoaderCircle:task.state==='done'&&!review?CircleCheck:CircleAlert
  const state=waiting?'等你确认':review?'待核对':{
    running:'进行中',failed:'未完成',done:'已完成',interrupted:'已中断',stopped:'已停止'
  }[task.state]
  const summary=<><Icon size={15} className={running&&!waiting?'spin':''} aria-hidden/>{desktopTaskName(task)} · {state}</>
  return <div className="nx-notes ld-progress">
    {steps.length?<details className="nx-steps" key={running?'live':'result'}>
      <summary>{summary}<ChevronDown size={13} aria-hidden/></summary>
      <ol>{steps.map((step,i)=><li key={i}>
        <time dateTime={new Date(step.updatedAt).toISOString()}>{new Date(step.updatedAt).toLocaleTimeString('zh-CN',{hour12:false})}</time>
        {desktopTaskText(step)}
      </li>)}</ol>
    </details>:<span>{summary}</span>}
    {reopen&&<button type="button" onClick={reopen}><Monitor size={14} aria-hidden/>查看云电脑</button>}
  </div>
}
type Props={
  desktopLines?:DesktopLine[];desktopShown?:boolean;feedHere?:boolean;livePage?:boolean;openDesktop?:()=>void
  turns:Turn[];pending?:Live;activity?:ReactNode;disabled:boolean;edits:ReadonlyMap<string,string>
  find:boolean;closeFind:()=>void;computer:boolean;browserOnly:boolean;chatting:boolean
  edit:(key:string,value?:string)=>void;save:(turn:Turn,content:string)=>void
  fill:(text:string)=>void;useComputer:()=>void
  webState?:WorkspaceState|null;webReady?:boolean
  work?:{key:string;anchor?:string;afterDesktop?:string;content:ReactNode}
  openDesktopDraft?:(line:DesktopLine)=>void
  watch?:(turn:Turn)=>void
}

export function ChatHistory({
  turns,pending,activity,disabled,edits,find,closeFind,computer,browserOnly,chatting,
  edit,save,fill,useComputer,webState,webReady,watch,work,desktopLines,desktopShown,feedHere,livePage,openDesktop,openDesktopDraft,
}:Props){
  const list=useRef<HTMLDivElement>(null)
  const pinned=useRef(true)
  const sending=useRef(false)
  const [away,setAway]=useState(false)
  const [query,setQuery]=useState('')
  const term=find?query.trim():''
  const [index,setIndex]=useState(0)
  const matches=useMemo(()=>findRounds(turns,edits,term),[turns,edits,term])
  const cursor=Math.min(index,matches.length-1)
  const target=matches[cursor]
  const latestMail=turns.findLast(t=>t.kind==='mail'&&t.desk==='sales')
  const doc=turns.findLast(t=>t.kind!=='answer')
  const last=turns.at(-1)
  const web=last&&!pending&&chatting&&webReview(last)?webChoices(last,webState,!!webReady,computer):undefined
  const computerPrompts=browserPrompts(last,browserOnly)

  const measure=useCallback(()=>{
    const el=list.current
    if(!el||!el.clientHeight)return
    const gap=el.scrollHeight-el.scrollTop-el.clientHeight
    pinned.current=gap<36
    setAway(gap>95)
  },[])
  const bottom=useCallback(()=>{
    const el=list.current
    if(el)el.scrollTop=el.scrollHeight
    pinned.current=true
    setAway(false)
  },[])
  // New sends return to the live answer. For later tokens, follow only while
  // the reader stays at the end. Opening a source or scrolling back has priority.
  useLayoutEffect(()=>{
    if(!target&&(pinned.current||(!sending.current&&pending)))bottom()
    sending.current=!!pending
  },[pending,last?.key,target,bottom])
  useLayoutEffect(()=>{
    const el=list.current
    if(!el)return
    const observer=new ResizeObserver(()=>{
      if(!el.clientHeight)return
      if(pinned.current&&!target)bottom()
      else measure()
    })
    observer.observe(el)
    return ()=>observer.disconnect()
  },[measure,bottom,target])

  useLayoutEffect(()=>{
    if(!find){setQuery('');setIndex(0);return}
    const el=list.current
    const match=el?.querySelector('[data-current-hit]')
    if(!el||!match)return
    const at=match.querySelector('mark')??match
    el.scrollTop+=at.getBoundingClientRect().top-el.getBoundingClientRect().top-Math.min(93,el.clientHeight/3)
    measure()
  },[find,target,term,measure])

  // Keep an action where it was requested, even while a later answer streams.
  // A new action starts at its first field, not at the bottom of a long form.
  useLayoutEffect(()=>{
    const el=list.current
    if(!work?.key||!el)return
    const card=el.querySelector<HTMLElement>('[data-home-work]')
    if(card){
      el.scrollTop+=card.getBoundingClientRect().top-el.getBoundingClientRect().top-16
      card.focus({preventScroll:true})
    }
    measure()
  },[work?.key,measure])
  const recent=desktopLines?.at(-1)
  useLayoutEffect(()=>{if(recent&&!target)bottom()},[recent?.id,bottom])
  useLayoutEffect(()=>{if(recent&&pinned.current&&!target)bottom()},[recent?.reply,bottom])
  const insert=work?.anchor?turns.findIndex(t=>t.key===work.anchor):-1
  const messages:ReactNode[]=turns.map(t=><ChatTurn key={t.key} turn={t} disabled={disabled} canSave={latestMail?.key===t.key}
    onEdit={edit} edited={edits.get(t.key)} latest={doc?.key===t.key} reuse={fill}
    choices={t===last?web:undefined} watch={watch}
    needle={target===t.key?term:undefined} save={save}/>)
  const attached=work?.afterDesktop&&desktopLines?.some(line=>line.id===work.afterDesktop)
  if(work&&!attached)messages.splice(insert+1,0,work.content)
  // Insert newest first so multiple local actions at one chat turn stay ordered.
  if(desktopLines)for(const line of [...desktopLines].reverse()){
    const anchor=line.anchor?turns.findIndex(t=>t.key===line.anchor):-1
    const offset=work&&!attached&&insert<=anchor?1:0
    if(work?.afterDesktop===line.id)messages.splice(anchor+1,0,work.content)
    messages.splice(anchor+1+offset,0,<article key={line.id} className="nx-turn ld-turn">
      <div className="nx-question"><div className="nx-human">{line.question}</div></div>
      <div className="nx-bot">{mark(23)}<div className="nx-reply">
        <div className="nx-byline"><strong>Nexus 管家</strong>
          {(line.tool||line.task)&&<span className="ld-tool">云电脑{line.tool&&line.tool!=='云电脑'&&!line.task?' · '+line.tool:''}</span>}
        </div>
        {line.task&&<DesktopProgress task={line.task} reopen={!desktopShown&&!disabled&&(line.task.state==='running'||line===recent)?openDesktop:undefined}/>}
        <div role="status" style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{line.reply}</div>
        {line.draft&&openDesktopDraft&&work?.afterDesktop!==line.id&&<div className="nx-bottom">
          <button type="button" className="nx-save" disabled={disabled} onClick={()=>openDesktopDraft(line)}>
            {line.draft==='watch'?'打开跟进草稿':'打开分析草稿'}
          </button>
        </div>}
      </div></div>
    </article>)
  }
  const jump=(delta:number)=>{
    if(matches.length)setIndex((cursor+matches.length+delta)%matches.length)
  }
  return <>
    {find&&<div className="nx-search" role="search" aria-label="查找当前对话"
      onKeyDown={e=>{
        if(e.key==='Escape'&&!e.nativeEvent.isComposing&&e.nativeEvent.keyCode!==229){
          e.preventDefault();e.stopPropagation();closeFind()
        }
      }}>
      <Search size={16}/>
      <input aria-label="搜索提问和回复" placeholder="搜索提问和回复" type="search" value={query} maxLength={120} autoFocus
        onChange={e=>{setQuery(e.target.value);setIndex(0)}}
        onKeyDown={e=>{
          if(e.nativeEvent.isComposing||e.nativeEvent.keyCode===229)return
          if(e.key==='Enter'){e.preventDefault();jump(e.shiftKey?-1:1)}
        }}/>
      <span aria-live="polite">{term?matches.length?(cursor+1)+' / '+matches.length+' 轮':'未找到':''}</span>
      <button aria-label="上一条匹配" title="上一条匹配 · Shift + Enter" onClick={()=>jump(-1)} disabled={matches.length<2}><ChevronUp size={17}/></button>
      <button aria-label="下一条匹配" title="下一条匹配 · Enter" onClick={()=>jump(1)} disabled={matches.length<2}><ChevronDown size={17}/></button>
      <button aria-label="关闭查找" title="关闭查找 · Esc" onClick={closeFind}><X size={16}/></button>
    </div>}
    <div className="nx-history">
      <span className="nx-screen-reader" role="status" aria-atomic="true">
        {pending?'正在生成回复':last?'当前对话共 '+turns.length+' 轮，最新回复可在记录中查阅。':''}
      </span>
      <div className="nx-thread" role="region" aria-label="当前对话记录" tabIndex={0} ref={list} onScroll={measure}>
        <div className="nx-center">
          {messages}
          {desktopShown&&!pending&&!messages.length&&<div className="nx-bot ld-turn">
            {mark(23)}<div className="nx-reply"><div className="nx-byline"><strong>Nexus 管家</strong></div>
              {livePage?'告诉我想查看什么，或按页面上的链接名称让我打开。':'我的云电脑已展开。你可以在这里让我打开网页、处理文件或运行脚本。'}</div>
          </div>}
          {pending&&<ChatTurn turn={pending} key="active" disabled canSave={false} save={save} activity={activity}/>}
          {!pending&&desktopShown&&chatting&&!work&&recent?.anchor===last?.key&&recent?.task?.state!=='running'&&<div className="nx-prompts" aria-label="云电脑操作">
            {(feedHere?['上一条','下一条','现在在播放吗']:livePage?['看看当前网页','当前有哪些链接','总结这个页面的内容']:
              ['看看文件','用 Python 生成一个 hello.txt 文件']).map(q=><button key={q} disabled={disabled} onClick={()=>fill(q)}>{q}</button>)}
          </div>}
          {!pending&&last&&chatting&&!web&&work?.anchor!==last.key&&recent?.anchor!==last.key&&<div className="nx-prompts" aria-label="建议追问">
            {last.workspace&&!computer?<button disabled={disabled} onClick={useComputer}>继续使用电脑</button>:
              (computer?computerPrompts:followUps(last)).map(q=><button key={q} disabled={disabled} onClick={()=>fill(q)}>{q}</button>)}
          </div>}
        </div>
      </div>
      {away&&!find&&<button className="nx-jump" aria-label="回到最新" title="回到最新" onClick={bottom}><ArrowDown size={15}/><span>回到最新</span></button>}
    </div>
  </>
}
