import {useLayoutEffect,useRef,useState} from 'react'
import {LoaderCircle,MonitorPause,RefreshCw,X} from 'lucide-react'
import {desktopKeys,type DesktopInput} from '../shared/desktop.ts'
import {workspaceFetch,workspaceOwner} from './workspace-intent.ts'
import './desktop-screen.css'

export type ScreenState='loading'|'live'|'offline'|'paused'|'syncing'
type Props={
  revision:number
  active:boolean
  readOnly?:boolean
  natural:boolean
  onPending:(pending:boolean)=>void
  onStatus:(status:ScreenState,host:string,view:string)=>void
}
type Point={x:number;y:number}
const keys=new Set<string>(desktopKeys)
const clamp=(delta:number)=>Math.max(-2000,Math.min(2000,Math.round(delta)))

// Attach events only to the viewport and its transient IME field. A new
// document gets new listeners, a fresh queue and no pending keystrokes.
function controls(canvas:HTMLCanvasElement,ime:HTMLInputElement,enqueue:(input:DesktopInput)=>void,signal:AbortSignal){
  let start:(Point&{id:number;touch:boolean;points:Point[];rect:DOMRect})|undefined
  let hover=0,scroll=0,deltaX=0,deltaY=0,composing=false
  let anchor:Point|undefined
  const natural=()=>canvas.hasAttribute('data-natural')
  const point=(event:MouseEvent)=>{
    const box=canvas.getBoundingClientRect()
    const x=(event.clientX-box.left)/box.width,y=(event.clientY-box.top)/box.height
    if(x>=0&&x<=1&&y>=0&&y<=1)return {x,y}
  }
  // A later click, key or drag must never overtake a buffered wheel event.
  function flushWheel(){
    if(!anchor)return
    clearTimeout(scroll)
    const x=clamp(deltaX),y=clamp(deltaY)
    if(x||y)enqueue({kind:'wheel',...anchor,deltaX:x,deltaY:y})
    anchor=undefined
    scroll=deltaX=deltaY=0
  }
  function send(input:DesktopInput){
    clearTimeout(hover)
    flushWheel()
    enqueue(input)
  }
  function wheel(p:Point,dx:number,dy:number){
    clearTimeout(hover)
    deltaX+=dx
    deltaY+=dy
    anchor=p
    if(!scroll)scroll=window.setTimeout(flushWheel,40)
  }
  canvas.addEventListener('wheel',e=>{
    // At 1:1 scroll the local viewport, never the page behind it.
    if(natural()){clearTimeout(hover);return}
    const p=point(e)
    if(!p||e.altKey||e.ctrlKey||e.metaKey)return
    e.preventDefault()
    const unit=e.deltaMode===1?16:e.deltaMode===2?canvas.height:1
    wheel(p,e.deltaX*unit,e.deltaY*unit)
  },{passive:false,signal})
  canvas.addEventListener('pointerdown',e=>{
    clearTimeout(hover)
    const p=point(e)
    if(!p||!e.isPrimary||e.button!==0){start=undefined;return}
    e.preventDefault()
    start={...p,id:e.pointerId,touch:e.pointerType==='touch',points:[p],rect:canvas.getBoundingClientRect()}
    canvas.setPointerCapture(e.pointerId)
  },{signal})
  canvas.addEventListener('pointermove',e=>{
    if(start?.id===e.pointerId){
      const p=point(e)
      if(p){
        if(start.points.length>=127)start.points=start.points.filter((_,i)=>i%2===0)
        start.points.push(p)
      }
      return
    }
    if(e.pointerType!=='mouse'||start||e.buttons)return
    const p=point(e)
    clearTimeout(hover)
    if(p)hover=window.setTimeout(()=>send({kind:'move',...p}),100)
  },{signal})
  canvas.addEventListener('pointerleave',()=>clearTimeout(hover),{signal})
  canvas.addEventListener('pointercancel',()=>{start=undefined},{signal})
  canvas.addEventListener('lostpointercapture',()=>{start=undefined},{signal})
  canvas.addEventListener('pointerup',e=>{
    const p=point(e),origin=start
    start=undefined
    if(!origin||origin.id!==e.pointerId||!p)return
    const box=canvas.getBoundingClientRect()
    if(box.left!==origin.rect.left||box.top!==origin.rect.top||box.width!==origin.rect.width||box.height!==origin.rect.height)return
    const dx=origin.x-p.x,dy=origin.y-p.y
    if(Math.hypot(dx*canvas.clientWidth,dy*canvas.clientHeight)>(origin.touch?9:5)){
      if(origin.touch&&natural())return
      if(origin.touch&&Math.abs(dy)>Math.abs(dx))wheel({x:origin.x,y:origin.y},dx*canvas.width,dy*canvas.height)
      else send({kind:'drag',points:[...origin.points,p]})
      return
    }
    ime.style.left=canvas.offsetLeft+p.x*canvas.clientWidth+'px'
    ime.style.top=canvas.offsetTop+p.y*canvas.clientHeight+'px'
    ime.focus({preventScroll:true})
    send({kind:'click',...p})
  },{signal})
  canvas.addEventListener('focus',()=>ime.focus({preventScroll:true}),{signal})
  canvas.addEventListener('contextmenu',e=>e.preventDefault(),{signal})
  ime.addEventListener('keydown',e=>{
    e.stopPropagation()
    if(e.isComposing||composing||e.keyCode===229||e.key==='Tab')return
    if(e.metaKey||e.altKey||e.ctrlKey){e.preventDefault();return}
    const key=e.key===' '?'Space':e.key
    if(keys.has(key)){
      e.preventDefault()
      send({kind:'key',key})
    }
  },{signal})
  function commit(){
    const text=ime.value
    ime.value=''
    if(text&&text.length<=256&&!/\p{Cc}/u.test(text)&&document.activeElement===ime)send({kind:'text',text})
  }
  ime.addEventListener('compositionstart',()=>{composing=true},{signal})
  ime.addEventListener('compositionend',()=>{composing=false;commit()},{signal})
  ime.addEventListener('input',e=>{if(!composing&&!(e as InputEvent).isComposing)commit()},{signal})
  ime.addEventListener('paste',e=>e.preventDefault(),{signal})
  ime.addEventListener('drop',e=>e.preventDefault(),{signal})
  ime.addEventListener('blur',()=>{ime.value='';composing=false},{signal})
  signal.addEventListener('abort',()=>{
    clearTimeout(hover)
    clearTimeout(scroll)
    ime.value=''
    ime.blur()
  },{once:true})
}

export function DesktopScreen({revision,active,readOnly=false,natural,onPending,onStatus}:Props){
  const frame=useRef<HTMLCanvasElement>(null)
  const keyboard=useRef<HTMLInputElement>(null)
  const notify=useRef(onStatus)
  const writable=useRef(!readOnly)
  const switchInput=useRef<()=>void>(()=>{})
  const [status,setStatus]=useState<ScreenState>('loading')
  const [review,setReview]=useState(false)
  const [retry,setRetry]=useState(0)
  const owner=workspaceOwner()
  useLayoutEffect(()=>{notify.current=onStatus},[onStatus])
  useLayoutEffect(()=>{
    // Old keyboard coordinates must not extend the scrollable area after zooming out.
    const ime=keyboard.current!
    ime.style.left=ime.style.top=''
  },[natural])
  useLayoutEffect(()=>{
    writable.current=!readOnly
    switchInput.current()
  },[readOnly])
  useLayoutEffect(()=>{
    const canvas=frame.current!,ime=keyboard.current!,ctx=canvas.getContext('2d')!
    let stop=()=>{}
    function report(state:ScreenState,host='',view=''){
      setStatus(state)
      notify.current(state,host,view)
    }
    function start(conflict=false){
      stop()
      if(!conflict)setReview(false)
      if(!active||document.hidden){report('paused');return}
      const life=new AbortController()
      let inputs:AbortController|undefined
      let timer=0,view='',seq=-1
      let missingSince=Date.now()
      function clear(){
        inputs?.abort()
        ctx.clearRect(0,0,canvas.width,canvas.height)
        view=''
        seq=-1
      }
      stop=()=>{
        switchInput.current=()=>{}
        life.abort()
        clearTimeout(timer)
        clear()
      }
      function offline(){
        stop()
        report('offline')
      }
      function current(){
        if(life.signal.aborted)return false
        if(owner!==workspaceOwner()||document.hidden){offline();return false}
        return true
      }
      const post=(body:object,signal:AbortSignal)=>workspaceFetch('/v1/chat/desktop',{
        method:'POST',cache:'no-store',headers:{'content-type':'application/json','x-session-revision':String(revision)},
        body:JSON.stringify(body),signal:AbortSignal.any([signal,AbortSignal.timeout(5000)])
      })
      function bind(documentId:string){
        inputs?.abort()
        if(!documentId||!writable.current)return
        inputs=new AbortController()
        const {signal}=inputs
        const queue:DesktopInput[]=[]
        let busy=false
        signal.addEventListener('abort',()=>{queue.length=0;onPending(false)},{once:true})
        async function flush(){
          busy=true
          try{
            while(queue.length&&!signal.aborted&&current()){
              const input=queue.shift()!
              const response=await post({op:'input',view:documentId,input},signal)
              if(signal.aborted||!current())return
              if(response.status===409){
                // Revoke the chat target and all queued input together.
                // Only a full frame requested after the conflict may restore it.
                if(input.kind!=='move'||queue.some(item=>item.kind!=='move'))setReview(true)
                start(true)
                return
              }
              if(!response.ok)throw Error()
            }
          }catch{
            if(!signal.aborted&&current())offline()
          }finally{
            busy=false
            if(!signal.aborted)onPending(false)
          }
        }
        controls(canvas,ime,input=>{
          if(!current()||signal.aborted)return
          if(input.kind!=='move'){
            setReview(false)
            onPending(true)
          }
          const last=queue.at(-1)
          if(input.kind==='move'&&last?.kind==='move'){queue[queue.length-1]=input;return}
          if(input.kind==='wheel'&&last?.kind==='wheel'&&last.x===input.x&&last.y===input.y&&
            last.deltaX*input.deltaX>=0&&last.deltaY*input.deltaY>=0&&
            Math.abs(last.deltaX+input.deltaX)<=2000&&Math.abs(last.deltaY+input.deltaY)<=2000){
            last.deltaX+=input.deltaX
            last.deltaY+=input.deltaY
            return
          }
          if(queue.length>=32){offline();return}
          queue.push(input)
          if(!busy)void flush()
        },signal)
      }
      switchInput.current=()=>bind(view)
      async function poll(){
        if(!current())return
        const before=performance.now()
        let delay=100
        try{
          const res=await post(view?{op:'frame',view,seq}:{op:'frame'},life.signal)
          if(!current())return
          if(res.status===404){
            if(view){
              clear()
              report('loading')
              missingSince=Date.now()
            }
            if(Date.now()-missingSince>=12000)throw Error()
            delay=350
          }
          else if(res.status===200){
            const id=res.headers.get('x-desktop-view'),counter=res.headers.get('x-desktop-seq')
            const host=res.headers.get('x-desktop-host')??''
            if(!id||!counter||!Number.isSafeInteger(+counter)||+counter<0||res.headers.get('content-type')?.split(';')[0]!=='image/jpeg')throw Error()
            const bitmap=await createImageBitmap(await res.blob())
            try{
              if(!current())return
              if(canvas.width!==bitmap.width||canvas.height!==bitmap.height){
                canvas.width=bitmap.width
                canvas.height=bitmap.height
                canvas.style.setProperty('--ratio',String(bitmap.width/bitmap.height))
              }
              ctx.drawImage(bitmap,0,0)
              if(view!==id){
                canvas.parentElement?.scrollTo(0,0)
                view=id
                bind(id)
                report('live',host,view)
              }
              seq=+counter
            }finally{bitmap.close()}
          }else if(res.status!==204||!view)throw Error()
        }catch{
          if(current())offline()
          return
        }
        if(current())timer=window.setTimeout(poll,Math.max(10,delay-(performance.now()-before)))
      }
      report(conflict?'syncing':'loading')
      void poll()
    }
    const visibility=()=>start()
    start()
    document.addEventListener('visibilitychange',visibility)
    return ()=>{
      document.removeEventListener('visibilitychange',visibility)
      stop()
    }
  },[active,revision,retry,owner,onPending])
  const live=active&&status==='live'
  return <>
    <div className="ld-screen">
      <canvas aria-label="浏览器实时画面" tabIndex={-1} ref={frame} hidden={!live} data-natural={live&&natural||undefined}/>
      <input className="ld-screen-ime" ref={keyboard} aria-label="向专属浏览器输入" disabled={!live||readOnly}
        autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} maxLength={256}/>
      {!live&&<div className="ld-screen-note" role="status">
        {status==='offline'?<>画面已断开<button type="button" onClick={()=>setRetry(v=>v+1)}><RefreshCw size={14}/>重新连接</button></>:
          status==='paused'?<><MonitorPause size={17}/>画面已暂停</>:<><LoaderCircle size={17} className="spin"/>{status==='syncing'?'正在重新同步画面…':'正在连接浏览器…'}</>}
      </div>}
    </div>
    {live&&review&&<div className="ld-screen-review" role="status">上次操作未确认，请先核对网页。
      <button type="button" aria-label="关闭操作提示" onClick={()=>setReview(false)}><X size={14}/></button>
    </div>}
  </>
}
