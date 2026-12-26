import {useState} from 'react'
import {ArrowLeft,ArrowRight,CornerDownRight} from 'lucide-react'
import type {MeetingQuote} from '../shared/meeting-desk.ts'
import {revisionNames,type MinuteItem} from '../shared/meeting-minutes.ts'
import './minutes-checks.css'

export type View='all'|'changes'|'unlisted'
type Locate={locate?:(line:number)=>void}
type Controls={all:number;changes:number;unlisted:number;mode:View;select:(view:View)=>void}
export function Checks({all,changes,unlisted,mode,select}:Controls){
  if(!changes&&!unlisted)return null
  return <div className="mck" role="group" aria-label="核对纪要">
    <button aria-pressed={mode==='all'} onClick={()=>select('all')}>全部要点 <b>{all}</b></button>
    {!!changes&&<button aria-pressed={mode==='changes'} onClick={()=>select('changes')}>核对变更 <b>{changes}</b></button>}
    {!!unlisted&&<button aria-pressed={mode==='unlisted'} onClick={()=>select('unlisted')}>未列入 <b>{unlisted}</b></button>}
    <small>{mode==='all'?'可按原话检查遗漏和更正。':mode==='changes'?'点行号对照前后原话。尚未核实的改口不作为新决定。':'仅在本页核对。导出和保存仍使用完整纪要。'}</small>
  </div>
}

export function Unlisted({quotes,locate,byLine,lines}:{quotes:MeetingQuote[];byLine:boolean;lines:string[]}&Locate){
  const [page,go]=useState(0)
  const size=6,offset=page*size
  const stamp=(q:MeetingQuote)=>[q.speaker||'发言人未标注',q.time].filter(Boolean).join(' · ')
  return <section className="mck-missing" aria-label="未列入要点的发言">
    <p>{byLine?'这些原文行没有被引用。同一行里的其他句子还需另行核对。':
      '这些分句没有单独列入要点，可能与已引用的句子在同一行。包括重复或简短的发言。'}需要保留时可写入「我的补充」。</p>
    {quotes.slice(offset,offset+size).map(q=><div className="mck-entry" key={q.id}>
      <div className="meet-line"><small>{stamp(q)}</small>
        {locate?<button className="text-button" onClick={()=>locate(q.line)}>定位第 {q.line} 行<CornerDownRight size={14}/></button>:
          <small>第 {q.line} 行</small>}</div>
      <p>{q.text}</p>
      {!locate&&<details><summary>查看整行</summary>{lines[q.line-1]}</details>}
    </div>)}
    {quotes.length>size&&<div className="meet-line">
      <button className="text-button" disabled={!page} onClick={()=>go(page-1)}><ArrowLeft size={14}/>上一页</button>
      <small role="status">第 {page+1} / {Math.ceil(quotes.length/size)} 页</small>
      <button className="text-button" disabled={offset+size>=quotes.length} onClick={()=>go(page+1)}>下一页<ArrowRight size={14}/></button>
    </div>}
  </section>
}

// Retain the complete verbatim line. Mark only unambiguous matches, so that
// two sentences in a single subtitle cannot be confused with each other.
function Source({line,part}:{line:string;part?:string}){
  const at=part?line.indexOf(part):-1
  return !part||at<0||line.lastIndexOf(part)!==at||line===part?line:
    <>{line.slice(0,at)}<mark>{part}</mark>{line.slice(at+part.length)}</>
}
type Trail={item:MinuteItem;lines:string[];selected:number;evidence:Map<string,MeetingQuote>}
export function SourceTrail({item,lines,selected,evidence,locate}:Trail&Locate){
  const pieces=(item.fragmentIds??[]).map(id=>evidence.get(id)).filter((q):q is MeetingQuote=>!!q)
  const ordered=pieces.length>1
  const current=ordered?Math.max(0,pieces.findLastIndex(q=>q.line===selected)):0
  const list=ordered?pieces:[pieces[0]??{line:selected,text:''}]
  return <blockquote className="mck-source">
    {list.map((q,i)=>{
      if(list.length>4&&i!==0&&i!==current&&i!==list.length-1)return null
      const tag=!ordered?'原话':i===0?'最初说法':i<list.length-1?'后续发言':
        item.revision?revisionNames[item.revision]:'最后一次发言'
      return <div key={i} data-selected={current===i}>
        <div className="meet-line">
          <small>{tag} · 第 {q.line} 行</small>
          {locate&&(current===i||q.line!==selected)&&<button className="text-button" onClick={()=>locate(q.line)}>
            {current===i?'查看原文位置':'定位第 '+q.line+' 行'}</button>}
        </div>
        <p><Source line={lines[q.line-1]} part={q.text}/></p>
      </div>
    })}
    {list.length>4&&<small>这里对照首句、选中的原话和最后一句。可点其他行号切换。</small>}
  </blockquote>
}
