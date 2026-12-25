import {useState,type ReactNode} from 'react'
import {ArrowUpRight,BookOpen,Check,CheckCheck,ChevronDown,Copy,Download,FileText,LoaderCircle,Mail,PenLine,Save} from 'lucide-react'
import type {Turn,Artifact,Ref,Step} from '../shared/chat.ts'
export type Live={text:string;steps:Step[];refs:Ref[];output:string;kind:Artifact;title:string;computer?:boolean}
export const mark=(size:number)=><img className="nx-mark" src="/nexus.svg" alt="" width={size} height={size}/>
function Notes({steps,refs,elapsed}:{steps:Step[];refs:Ref[];elapsed?:number}){
  const current=steps.at(-1)
  const working=elapsed===undefined
  if(!current&&!refs.length)return null
  return <div className="nx-notes">
    {current&&<details className="nx-steps" open={working&&steps.length>1}>
      <summary>{working?<LoaderCircle size={15} className="spin"/>:<CheckCheck size={15}/>}
        {working?current.title:`已完成 ${steps.length} 步 · ${(elapsed/1000).toFixed(1)} 秒`}<ChevronDown size={13}/>
      </summary>
      <ol>{steps.map((s,i)=><li key={i}>{working&&i===steps.length-1?<LoaderCircle size={14} className="spin"/>:<Check size={14}/>}<div>{s.title}<small>{s.detail}</small></div></li>)}</ol>
    </details>}
    {!!refs.length&&<details className="nx-evidence">
      <summary><BookOpen size={14}/>{refs.length} 条依据<ChevronDown size={13}/></summary>
      <div>{refs.map((r,i)=><section key={i}><strong><code>{r.id}</code>{r.title}</strong><p>{r.quote}</p></section>)}</div>
    </details>}
  </div>
}

function rich(s:string){
  return s.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/g).map((frag,i)=>{
    if(frag.startsWith('**')&&frag.endsWith('**')&&frag.length>4)return <strong key={i}>{frag.slice(2,-2)}</strong>
    if(frag.startsWith('`')&&frag.endsWith('`')&&frag.length>2)return <code key={i}>{frag.slice(1,-1)}</code>
    return frag
  })
}
function Prose({text,writing}:{text:string;writing:boolean}){
  return <div className={'nx-prose'+(writing?' nx-typing':'')}>{text.split('\n').map((line,i)=>{
    const header=line.match(/^#{1,5}\s+(.+)/)
    const bullet=line.match(/^\s*[-*]\s+(.+)/)
    let content:ReactNode=rich(line)
    if(header)content=<b>{rich(header[1])}</b>
    else if(bullet)content=<span className="nx-bullet">{rich(bullet[1])}</span>
    return <span key={i}>{i>0&&<br/>}{content}</span>
  })}</div>
}
function Tools({text,title}:{text:string;title:string}){
  const [copied,setCopied]=useState('')
  const copy=async()=>{
    try{await navigator.clipboard.writeText(text);setCopied('已复制')}
    catch{setCopied('请选中文字复制')}
    setTimeout(()=>setCopied(''),2200)
  }
  const download=()=>{
    const url=URL.createObjectURL(new Blob(['\ufeff',text],{type:'text/plain;charset=utf-8'}))
    const a=document.createElement('a')
    a.href=url;a.download=(title||'Nexus 对话')+'.txt'
    a.click()
    setTimeout(()=>URL.revokeObjectURL(url),2200)
  }
  return <div className="nx-tools">
    <button title="复制这段文字" onClick={copy}>{copied?<Check size={14}/>:<Copy size={14}/>}{copied||'复制'}</button>
    <button title="下载为文本文件" onClick={download}><Download size={14}/>下载</button>
  </div>
}
export function ChatTurn({turn,canSave,disabled,save,onEdit,latest}:{turn:Turn|Live;canSave:boolean;disabled:boolean;save:(t:Turn,content:string)=>void;onEdit?:(s:string)=>void;latest?:boolean}){
  const done='key' in turn?turn:undefined
  const computer='key' in turn?!!turn.workspace:turn.computer
  const [editing,setEditing]=useState(false)
  const [edit,setEdit]=useState<string>()
  const original=done?.saved?.content??turn.output
  const text=done&&!done.saved&&edit!==undefined?edit:original
  const isDoc=turn.kind!=='answer'
  const personal=canSave&&!!done&&!done.saved&&!!done.proposal
  const title=turn.title
  return <article className="nx-turn">
    <div className="nx-human">{turn.text}</div>
    <div className="nx-bot">
      {mark(23)}
      <div className="nx-reply">
        <div className="nx-byline"><strong>{computer?'电脑任务':'Nexus 管家'}</strong><Notes steps={turn.steps} refs={turn.refs} elapsed={done?.elapsed}/></div>
        {!turn.output&&!done&&turn.steps.length<=1&&<div className="nx-pending" role="status">{turn.steps.at(-1)?.detail||'正在接收你的任务'}<i/><i/><i/></div>}
        {turn.steps.some(s=>s.title==='等待演示员推进时钟')&&<a className="nx-saved" href="#/sales">查看跟进进度<ArrowUpRight size={14}/></a>}
        {(!!turn.output||done)&&<div className={isDoc?'nx-document':'nx-answer'}>
          {isDoc&&<header>{turn.kind==='mail'?<Mail size={17}/>:<FileText size={17}/>}<b>{title}</b>
            {done?.saved?<span>已存私稿 · 未发送</span>:done&&<span>{edit!==undefined&&text!==original?'已编辑 · ':''}{turn.kind==='mail'?(personal?'待确认':'已有更新稿'):latest?'可继续修改':'历史版本'}</span>}</header>}
          {editing&&done&&!done.saved?<textarea className="nx-edit" autoFocus value={text} maxLength={4000}
            aria-label="编辑文稿" rows={Math.min(17,Math.max(6,text.split('\n').length+2))}
            disabled={disabled} onChange={e=>{setEdit(e.target.value);onEdit?.(e.target.value)}}/>:<Prose text={text} writing={!done}/>}
          {done&&<div className="nx-bottom">
            {editing&&!done.saved?<div className="nx-tools">
              <button disabled={disabled} onClick={()=>{setEdit(undefined);setEditing(false);onEdit?.(original)}}>还原</button>
              <button onClick={()=>setEditing(false)} disabled={!text.trim()}><Check size={14}/>完成编辑</button>
            </div>:<>
              <Tools text={text} title={title}/>
              {isDoc&&!done.saved&&(latest||personal)&&<button className="nx-edit-button" onClick={()=>setEditing(true)} disabled={disabled}><PenLine size={14}/>编辑</button>}
            </>}
            {personal&&<button className="nx-save" disabled={disabled||!text.trim()} onClick={()=>save(done,text.trim())}><Save size={14}/>保存到客户跟进</button>}
            {done.saved&&<a className="nx-saved" href="#/sales">查看客户跟进 · v{done.saved.version}<ArrowUpRight size={14}/></a>}
          </div>}
        </div>}
        {edit!==undefined&&text!==original&&!done?.saved&&<small className="nx-edit-tip">{latest?'继续改稿会沿用你的编辑。':''}手动修改仅在本页保留，{personal?'确认后才保存到客户跟进。':'离开前请复制或下载。'}</small>}
      </div>
    </div>
  </article>
}
