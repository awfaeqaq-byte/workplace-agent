import {useCallback,useLayoutEffect,useRef,useState,type PointerEvent,type ReactNode} from 'react'

type Orientation='horizontal'|'vertical'
type Props={
  index:number
  pages:ReactNode[]
  orientation:Orientation
  label:string
  disabled?:boolean
  onChange:(index:number)=>void
}
const contentHeight=(node:HTMLDivElement|null)=>{
  const child=node?.firstElementChild
  return child instanceof HTMLElement?child.scrollHeight:node?.scrollHeight??0
}

type Sample={at:number;value:number}
type Drag={
  id:number
  startX:number
  startY:number
  startIndex:number
  size:number
  delta:number
  locked:boolean
  samples:Sample[]
}

export function SwipeDeck({index,pages,orientation,label,disabled,onChange}:Props){
  const viewport=useRef<HTMLDivElement>(null)
  const nodes=useRef<(HTMLDivElement|null)[]>([])
  const drag=useRef<Drag>(undefined)
  const current=useRef(index)
  current.current=index
  const [size,setSize]=useState(0)
  const [height,setHeight]=useState(0)
  const [offset,setOffset]=useState(0)
  const [stretch,setStretch]=useState(0)
  const [dragging,setDragging]=useState(false)

  const paint=useCallback((position:number)=>{
    nodes.current.forEach((node,i)=>{
      if(!node)return
      const distance=Math.min(1,Math.abs(i-position))
      node.style.opacity=String(1-distance*.68)
      node.style.filter=distance>.01?'blur('+(distance*1.8).toFixed(2)+'px)':'none'
    })
  },[])

  useLayoutEffect(()=>{
    const el=viewport.current
    if(!el)return
    const measure=()=>{
      const next=orientation==='horizontal'?el.clientWidth:el.clientHeight
      setSize(previous=>previous===next?previous:next)
      const nextHeight=contentHeight(nodes.current[current.current])
      setHeight(previous=>previous===nextHeight?previous:nextHeight)
    }
    const observer=new ResizeObserver(measure)
    observer.observe(el)
    nodes.current.forEach(node=>{if(node)observer.observe(node)})
    measure()
    return ()=>observer.disconnect()
  },[orientation])

  useLayoutEffect(()=>{
    setOffset(0)
    setStretch(0)
    setHeight(contentHeight(nodes.current[index]))
    paint(index)
  },[index,orientation,paint])

  function begin(event:PointerEvent<HTMLDivElement>){
    const el=viewport.current
    if(disabled||pages.length<2||event.button!==0||event.target instanceof Element&&event.target.closest('input,textarea,select,button,a,label'))return
    if(!el)return
    const rect=el.getBoundingClientRect()
    const extent=orientation==='horizontal'?rect.width:rect.height
    if(!extent)return
    drag.current={
      id:event.pointerId,startX:event.clientX,startY:event.clientY,startIndex:index,size:extent,
      delta:0,locked:false,samples:[{at:performance.now(),value:0}],
    }
    el.setPointerCapture(event.pointerId)
  }

  function move(event:PointerEvent<HTMLDivElement>){
    const active=drag.current
    if(!active||active.id!==event.pointerId)return
    const x=event.clientX-active.startX,y=event.clientY-active.startY
    const delta=orientation==='horizontal'?x:y
    const cross=orientation==='horizontal'?y:x
    if(!active.locked){
      if(Math.abs(delta)<7)return
      if(Math.abs(delta)<Math.abs(cross)*1.1){
        drag.current=undefined
        if(viewport.current?.hasPointerCapture(event.pointerId))viewport.current.releasePointerCapture(event.pointerId)
        return
      }
      active.locked=true
      setDragging(true)
    }
    event.preventDefault()
    active.delta=delta
    const boundary=active.startIndex===0&&delta>0||active.startIndex===pages.length-1&&delta<0
    const visible=boundary?delta*.28:delta
    setOffset(visible)
    setStretch(boundary?Math.min(.35,Math.abs(delta)/active.size):0)
    paint(active.startIndex-visible/active.size)
    const at=performance.now()
    active.samples=[...active.samples.filter(sample=>at-sample.at<=100),{at,value:delta}]
  }

  function finish(event:PointerEvent<HTMLDivElement>,cancelled=false){
    const active=drag.current
    if(!active||active.id!==event.pointerId)return
    drag.current=undefined
    if(viewport.current?.hasPointerCapture(event.pointerId))viewport.current.releasePointerCapture(event.pointerId)
    if(!active.locked){setDragging(false);return}
    const at=performance.now()
    const samples=[...active.samples.filter(sample=>at-sample.at<=100),{at,value:active.delta}]
    const first=samples[0],last=samples.at(-1)!
    const elapsed=Math.max(1,last.at-first.at)
    const velocity=(last.value-first.value)/elapsed
    const projected=cancelled?0:active.delta+velocity*130
    const threshold=Math.max(42,active.size*.18)
    let steps=0
    if(Math.abs(active.delta)>=threshold){
      steps=Math.round(projected/active.size)
      if(!steps||Math.sign(projected)!==Math.sign(active.delta))steps=Math.sign(active.delta)
    }
    const next=cancelled?current.current:Math.max(0,Math.min(pages.length-1,active.startIndex-steps))
    setDragging(false)
    setOffset(0)
    setStretch(0)
    paint(next)
    if(next!==current.current)onChange(next)
  }

  const translation=-index*size+offset
  const scale=1+stretch*.035
  return <div className="nx-swipe-viewport" ref={viewport} role="group" aria-label={label}
    data-orientation={orientation} data-dragging={dragging} style={{height:height||undefined}}
    onPointerDown={begin} onPointerMove={move} onPointerUp={event=>finish(event)}
    onPointerCancel={event=>finish(event,true)} onLostPointerCapture={event=>finish(event,true)}>
    <div className="nx-swipe-track" style={{
      transform:orientation==='horizontal'?
        'translate3d('+translation+'px,0,0) scaleX('+scale+')':
        'translate3d(0,'+translation+'px,0) scaleY('+scale+')',
    }}>
      {pages.map((page,i)=><div className="nx-swipe-page" key={i} ref={node=>{nodes.current[i]=node}}
        aria-hidden={i!==index} inert={i!==index}>{page}</div>)}
    </div>
  </div>
}
