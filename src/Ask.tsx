import {useEffect,useState} from 'react'
import {ArrowUpRight,MessagesSquare,SendHorizontal,ShieldCheck} from 'lucide-react'
import {Overlay} from './ui.tsx'
import type {FlowProps} from '../shared/flows.ts'
import './ask.css'

type Result={answer:string;basis:string[];options?:string[]}
export function Ask({ask,desk='sales',stamp,chatHref}:{ask:FlowProps['ask'];desk?:'sales'|'personal';stamp:string;chatHref?:string}){
  const [open,setOpen]=useState(false)
  const [text,edit]=useState('')
  const [query,setQuery]=useState('')
  const [turn,bump]=useState(0)
  const [data,show]=useState<{value:Result;stamp:string;turn:number}>()
  const result=data?.stamp===stamp&&data.turn===turn?data.value:undefined
  const personal=desk==='personal'
  const questions=personal?['帮我接着昨天那件事。','每天的限期委托呢？']:['最近客户跟进情况怎么样？','依据是什么？','什么时候复查？']
  useEffect(()=>{
    let alive=true
    show(undefined)
    if(open&&query&&ask)ask(desk,query).then(value=>{if(alive)show({value,stamp,turn})}).catch(()=>{if(alive)show({stamp,turn,value:{answer:'进度已变化，请刷新后再查询。',basis:[]}})})
    return ()=>{alive=false}
  },[query,stamp,open,desk,ask,turn])
  const submit=(s:string)=>{if(s.trim()){setQuery(s.trim());bump(v=>v+1);edit('')}}
  if(!ask)return null
  return <><button className="text-button ask-link" onClick={()=>setOpen(true)}><MessagesSquare size={16}/>问管家</button>
    {open&&<Overlay close={()=>{setOpen(false);edit('');setQuery('')}} sub={(personal?'个人':'销售')+'管家 · 本地规则'} title="查询进度">
      <p className="hint">只查看当前身份获准的进度。提问不会触发调查或更改下次复查。</p>
      {chatHref&&<a className="text-button" href={chatHref} style={{marginTop:12}}>进入管家对话<ArrowUpRight size={15}/></a>}
      <div className="ask-options">{questions.map(x=><button key={x} onClick={()=>submit(x)}>{x}</button>)}</div>
      {query&&<div className="ask-conversation" key={stamp} aria-live="polite">
        <div>{query}</div>
        <p>{result?.answer??'正在核对权限与进度…'}</p>
        {!!result?.basis.length&&<section>{result.basis.map(src=><span key={src}>{src}</span>)}</section>}
        {result?.options&&<div className="ask-options">{result.options.map(x=><button key={x} onClick={()=>submit(x)}>{x}</button>)}</div>}
      </div>}
      <form className="ask-entry" onSubmit={e=>{e.preventDefault();submit(text)}}>
        <input autoComplete="off" type="text" placeholder={personal?'接着昨天的事…':'还缺什么依据？'} maxLength={128} value={text} aria-label="向管家查询" onChange={e=>edit(e.target.value)}/>
        <button className="btn primary" type="submit" disabled={!text.trim()} aria-label="查询"><SendHorizontal size={16}/></button>
      </form>
      <p className="ask-foot"><ShieldCheck size={14}/>本轮问答仅在当前弹窗显示</p>
    </Overlay>}</>
}
