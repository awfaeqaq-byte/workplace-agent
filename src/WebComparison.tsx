import {useEffect,useId,useLayoutEffect,useRef,useState} from 'react'
import {Columns2,ChevronDown,ChevronUp,Radar} from 'lucide-react'
import type {Ref,Turn} from '../shared/chat.ts'
import type {ComparisonPair} from '../shared/web-comparison.ts'
import {comparisonSheet,type ComparisonSheet} from './web-comparison-sheet.ts'
import './web-comparison.css'

const timestamp=new Intl.DateTimeFormat('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false})

export function useComparisonSheet(turn?:Turn){
  const [ready,setReady]=useState<{turn:Turn;sheet?:ComparisonSheet}>()
  useEffect(()=>{
    if(!turn)return
    let active=true
    const finish=(sheet?:ComparisonSheet)=>{if(active)setReady({turn,sheet})}
    comparisonSheet(turn).then(finish,()=>finish())
    return ()=>{active=false}
  },[turn])
  // Never render an old sheet for a refreshed message or a different identity.
  return ready&&ready.turn===turn?ready.sheet??null:undefined
}

function Excerpt({text,rank}:{text:string;rank:number}){
  const id=useId()
  const quote=useRef<HTMLQuoteElement>(null)
  const [long,setLong]=useState(false)
  const [expanded,setExpanded]=useState(false)
  useLayoutEffect(()=>{
    const el=quote.current
    if(!el)return
    const measure=()=>{
      if(!el.clientWidth)return
      const style=getComputedStyle(el)
      const overflows=el.scrollHeight>parseFloat(style.lineHeight)*Number(style.getPropertyValue('--lines'))+1
      setLong(overflows)
      if(!overflows)setExpanded(false)
    }
    measure()
    const observer=new ResizeObserver(measure)
    observer.observe(el)
    return ()=>observer.disconnect()
  },[text])
  const label=expanded?'收起片段':'展开完整片段'
  const Arrow=expanded?ChevronUp:ChevronDown
  return <div className="nx-web-excerpt">
    <blockquote id={id} ref={quote} data-folded={!expanded||undefined}>{text}</blockquote>
    {long&&<button type="button" aria-controls={id} aria-expanded={expanded} aria-label={label+' · 第 '+rank+' 条'}
      onClick={()=>{
        setExpanded(!expanded)
        if(expanded)requestAnimationFrame(()=>quote.current?.scrollIntoView({block:'nearest'}))
      }}>{label}<Arrow size={14} aria-hidden="true"/></button>}
  </div>
}

export function WebComparison({pair,refs,ids,watch,disabled}:{
  pair:ComparisonPair;refs:Ref[];ids?:ComparisonSheet['ids'];watch?:()=>void;disabled:boolean
}){
  if(!Array.isArray(pair)||pair.length!==2||pair.some((entry,i)=>!entry||typeof refs[i]?.quote!=='string'||
    !Number.isInteger(entry.rank)||!['article','video'].includes(entry.kind)||!Number.isSafeInteger(entry.readAt)))
    return <p>两条网页的核对信息不完整，无法展示对照。</p>
  return <section className="nx-web-pair" aria-label="已读内容对照">
    <header><Columns2 size={17} aria-hidden="true"/><strong>已读内容对照</strong><span>同一批搜索中最近读过的两条</span></header>
    <div className="nx-web-pair-grid">{pair.map(({rank,kind,readAt},index)=>{
      const ref=refs[index]
      const [url,...excerpt]=ref.quote.split('\n')
      const site=URL.canParse(url)?new URL(url).hostname:'原网页地址'
      const time=new Date(readAt)
      return <article key={rank} aria-label={'第 '+rank+' 条搜索结果'}>
        <div className="nx-web-pair-source"><b>第 {rank} 条</b><span>{kind==='video'?'视频简介':'正文片段'}</span></div>
        <h4>{ref.title}</h4>
        <details>
          <summary title="查看读取时的网址">{site}<ChevronDown size={13} aria-hidden="true"/></summary>
          <code>{url}</code>
        </details>
        <Excerpt rank={rank} text={excerpt.join('\n')}/>
        <footer>
          {Number.isFinite(time.getTime())&&<time title={time.toISOString()} dateTime={time.toISOString()}>读取于 {timestamp.format(time)}</time>}
          {ids&&<span className="nx-web-pair-id">片段标识 <code>{ids[index]}</code></span>}
        </footer>
      </article>
    })}</div>
    <p>仅展示当时可见的片段，未重新访问网页{pair.some(p=>p.kind==='video')?'，未播放或转写视频':''}。</p>
    {watch&&<button type="button" className="nx-web-watch" aria-haspopup="dialog" disabled={disabled} onClick={watch}>
      <Radar size={16} aria-hidden="true"/>选择网址继续调查</button>}
  </section>
}
