import type {ReactNode} from 'react'
import {referencePattern,type Reference} from '../shared/report-references.ts'

const marks=new RegExp('('+referencePattern.source+')','g')
const listItem=/^\s{0,3}(?:([-*•])|(\d{1,6})[.)、])\s+(.+)$/
function cells(line=''){
  if(!line.startsWith('|')||!line.endsWith('|')||line.includes('\\|'))return
  const columns=line.slice(1,-1).split('|').map(s=>s.trim())
  if(columns.length>1&&columns.length<=12)return columns
}

// Only local typography. Never treat model output as HTML, an image, a URL
// or a tool invocation. Only server-verified citations become controls.
export function StudioAnswer({text,references,open}:{text:string;references:Reference[];open:(key:string)=>void}){
  const refs=new Map(references.map(r=>[r.key,r]))
  function cite(value:string){
    return value.split(marks).map((part,i)=>{
      const ref=refs.get(part)
      return ref?<button key={i} type="button" className="st-cite" aria-haspopup="dialog"
        aria-label={'核对依据 · '+ref.label} onClick={()=>open(ref.key)}>{ref.label}</button>:part
    })
  }
  function inline(value:string){
    return value.split(/(\*\*[^*\n]+\*\*|\x60[^\x60\n]+\x60)/g).map((part,i)=>
      i%2===0?cite(part):part.startsWith('**')?<strong key={i}>{cite(part.slice(2,-2))}</strong>:
        <code key={i}>{cite(part.slice(1,-1))}</code>)
  }
  const rows=text.replace(/\r\n?/g,'\n').split('\n')
  const blocks:ReactNode[]=[]
  for(let i=0;i<rows.length;){
    const key=i,line=rows[i++].trim()
    if(!line)continue
    const title=/^#{1,5}\s+(.+)$/.exec(line)?.[1]??/^\*\*([^*]{1,60})\*\*$/.exec(line)?.[1]
    if(title){blocks.push(<h4 key={key}>{inline(title)}</h4>);continue}
    const first=line.match(listItem)
    if(first){
      const ordered=!!first[2]
      const items=[first]
      while(i<rows.length){
        const next=rows[i].match(listItem)
        if(!next||!!next[2]!==ordered)break
        items.push(next);i++
      }
      const List=ordered?'ol':'ul'
      blocks.push(<List key={key}>{items.map((item,j)=>
        <li key={j} value={ordered?Number(item[2]):undefined}>{inline(item[3])}</li>)}</List>)
      continue
    }
    const head=cells(line)
    if(head){
      const rule=cells(rows[i]?.trim())
      if(rule?.length===head.length&&rule.every(v=>/^:?-{2,}:?$/.test(v))){
        const body:string[][]=[]
        for(let n=i+1;n<rows.length;n++){
          const row=cells(rows[n].trim())
          if(row?.length!==head.length)break
          body.push(row)
        }
        if(body.length){
          i+=body.length+1
          blocks.push(<div key={key} className="st-answer-table" role="region" aria-label="分析结果表" tabIndex={0}>
            <table><thead><tr>{head.map((v,j)=><th scope="col" key={j}>{inline(v)}</th>)}</tr></thead>
            <tbody>{body.map((r,k)=><tr key={k}>{r.map((v,j)=><td key={j}>{inline(v)}</td>)}</tr>)}</tbody></table>
          </div>)
          continue
        }
      }
    }
    blocks.push(<p key={key}>{inline(line)}</p>)
  }
  return <div className="st-response st-answer">{blocks}</div>
}
