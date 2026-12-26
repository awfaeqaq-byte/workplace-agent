import {useCallback,useLayoutEffect,useMemo,useRef,useState} from 'react'
import {ArrowDown,ChevronDown,ChevronUp,Search,X} from 'lucide-react'
import type {Turn} from '../shared/chat.ts'
import {localSearchSite} from '../shared/web-intent.ts'
import {ChatTurn,type Live} from './ChatTurn.tsx'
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
  const url=last.refs.at(-1)?.quote.split('\n')[0]
  if(!url||last.model!=='本机浏览器')return fallback
  // Suggestions are fixed local strings that only fill a draft. A page
  // title or model output can never supply a command or an address.
  if(localSearchSite(url)&&/^(?:已在.+?搜索「.+?」。)?当前可见的结果有\n/.test(last.output)){
    const listed=[1,2,3].filter(n=>last.output.includes('\n'+n+'. '))
    if(listed.length)return listed.map(n=>'打开第 '+n+' 条')
  }
  return ['总结当前页','往下翻一页','读取当前页的标题']
}

type Props={
  turns:Turn[];pending?:Live;disabled:boolean;edits:ReadonlyMap<string,string>
  find:boolean;closeFind:()=>void;computer:boolean;browserOnly:boolean;chatting:boolean
  edit:(key:string,value?:string)=>void;save:(turn:Turn,content:string)=>void
  fill:(text:string)=>void;useComputer:()=>void
}

export function ChatHistory({
  turns,pending,disabled,edits,find,closeFind,computer,browserOnly,chatting,
  edit,save,fill,useComputer,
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
          {turns.map(t=><ChatTurn key={t.key} turn={t} disabled={disabled} canSave={latestMail?.key===t.key}
            onEdit={edit} edited={edits.get(t.key)} latest={doc?.key===t.key} reuse={fill}
            needle={target===t.key?term:undefined} save={save}/>)}
          {pending&&<ChatTurn turn={pending} key="active" disabled canSave={false} save={save}/>}
          {!pending&&last&&chatting&&<div className="nx-prompts" aria-label="建议追问">
            {last.workspace&&!computer?<button disabled={disabled} onClick={useComputer}>继续使用电脑</button>:
              (computer?computerPrompts:followUps(last)).map(q=><button key={q} disabled={disabled} onClick={()=>fill(q)}>{q}</button>)}
          </div>}
        </div>
      </div>
      {away&&!find&&<button className="nx-jump" aria-label="回到最新" title="回到最新" onClick={bottom}><ArrowDown size={15}/><span>回到最新</span></button>}
    </div>
  </>
}
