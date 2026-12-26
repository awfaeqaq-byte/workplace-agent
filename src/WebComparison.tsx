import {useId,useLayoutEffect,useRef,useState} from 'react'
import {Columns2,ChevronDown,ChevronUp} from 'lucide-react'
import type {Ref} from '../shared/chat.ts'
import type {ComparisonPair} from '../shared/web-comparison.ts'
import './web-comparison.css'

const timestamp=new Intl.DateTimeFormat('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false})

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

export function WebComparison({pair,refs}:{pair:ComparisonPair;refs:Ref[]}){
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
        {Number.isFinite(time.getTime())&&<time dateTime={time.toISOString()}>读取于 {timestamp.format(time)}</time>}
      </article>
    })}</div>
    <p>仅展示当时可见的片段，未重新访问网页{pair.some(p=>p.kind==='video')?'，未播放或转写视频':''}。</p>
  </section>
}
