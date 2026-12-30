import type {CDPSession} from 'playwright'
import type {DesktopObservation} from '../../shared/desktop.ts'
import {displaySize} from './display.ts'
import type {LinkBox} from './vision.ts'

type Rect=Omit<LinkBox,'ref'>
export type Regions={content:Rect[];candidates:{index:number;images:string[]}[];x:number;y:number}
export type VisualPlan={content:Rect[];targets:LinkBox[]}
export type DesktopVisualFrame={
  image:Buffer
  targets:LinkBox[]
  recheck:(checkSignal?:AbortSignal)=>Promise<void>
  follow:(ref:string,signal:AbortSignal)=>Promise<DesktopObservation>
}

// Serialized into Chromium's isolated world along with visibleScreen. Only
// consider text already present in the observation and hit-tested anchors.
// Layout boxes are insufficient on their own (e.g. pointer-events:none).
export function visibleRegions(text:string,links:{box?:Rect;label:string}[],anchors:HTMLAnchorElement[]):Regions|undefined{
  const elements=document.querySelectorAll('*')
  if(elements.length>10000||devicePixelRatio!==1||visualViewport?.scale!==1)return
  const excluded='input,form,textarea,select,button,option,iframe,frame,canvas,video,audio,embed,object,svg,dialog,[aria-hidden=true],[hidden],[inert],[contenteditable],[role=textbox],[role=button],[role=dialog],[role=menu],[role=alert]'
  const privateArea=/profile|account|avatar|user[-_ ]?(?:info|name|menu|card|panel)|passport|login|sign[-_ ]?in|captcha|password|credential|cookie|secret|token|payment|checkout|wallet|inbox|private|个人(?:中心|资料)|账户|账号|头像|私信|登[录陆]|扫码|验证|支付|密码|余额/i
  const onScreen:{el:Element;box:DOMRect}[]=[]
  const unsafe=new Set<Element>()
  for(const el of elements){
    const box=el.getBoundingClientRect()
    const style=getComputedStyle(el)
    if(style.display==='none'||style.visibility==='hidden')continue
    if(el.matches(excluded)||el.shadowRoot||el.localName.includes('-')||
      privateArea.test([el.id,el.getAttribute('class'),el.getAttribute('aria-label'),el.getAttribute('data-testid')].join(' '))||
      style.content.startsWith('url(')||style.borderImageSource!=='none'||style.listStyleImage!=='none'||
      style.backgroundImage!=='none'||style.maskImage!=='none'||style.filter!=='none'||style.backdropFilter!=='none'||
      style.mixBlendMode!=='normal'||style.opacity!=='1'||el.getAnimations().length||
      ['::before','::after'].some(p=>{
        const s=getComputedStyle(el,p)
        return !['none','normal'].includes(s.content)&&(s.content!=='""'||s.backgroundImage!=='none')
      }))unsafe.add(el)
    if(box.width&&box.height&&box.bottom>0&&box.right>0&&box.top<innerHeight&&box.left<innerWidth)onScreen.push({el,box})
  }
  const clean=(el:Element,r:Rect,includeChildren:boolean)=>{
    for(let p:Element|null=el;p;p=p.parentElement)if(unsafe.has(p))return false
    for(const {el:other,box} of onScreen){
      if(box.right<=r.left||box.left>=r.right||box.bottom<=r.top||box.top>=r.bottom||other.contains(el))continue
      if(!includeChildren||!el.contains(other)||unsafe.has(other))return false
    }
    return true
  }
  const candidates:Regions['candidates']=[]
  const publicImage=(img:HTMLImageElement)=>{
    if(!img.complete||!img.naturalWidth||!img.alt||img.crossOrigin!==null||privateArea.test(img.alt+img.currentSrc)||
      img.currentSrc.length>2048||new URL(img.currentSrc,location.href).origin!==location.origin)return false
    // currentSrc can retain the initial URL of a cross-origin redirect.
    // A no-CORS image must also be origin-clean in the renderer.
    try{
      const probe=new OffscreenCanvas(1,1).getContext('2d')!
      probe.drawImage(img,0,0,1,1)
      probe.getImageData(0,0,1,1)
      return true
    }catch{return false}
  }
  for(const [index,a] of anchors.entries()){
    const {box,label}=links[index]
    if(!box||privateArea.test(label)||!clean(a,box,true)||Array.from(a.querySelectorAll('*')).some(el=>unsafe.has(el)))continue
    const imgs=Array.from(a.querySelectorAll('img'))
    if(imgs.length>1||!imgs.every(publicImage))continue
    candidates.push({index,images:imgs.map(img=>img.currentSrc)})
  }
  const content:Rect[]=[]
  const walk=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT)
  const range=document.createRange()
  for(let i=0;i<8000&&content.length<64;i++){
    const node=walk.nextNode()
    if(!node)break
    const p=node.parentElement,value=node.nodeValue?.trim()
    if(!p||!value||!text.slice(0,1800).includes(value)||privateArea.test(value)||/:\/\/|www\./i.test(value)||p.closest('a,script,style,template,noscript')||
      !(p===document.body||p.closest('h1,h2,h3,h4,h5,h6,p,article,main,li,blockquote,figcaption,[role=main],[role=heading]')))continue
    range.selectNodeContents(node)
    for(const r of range.getClientRects()){
      if(content.length>=64)break
      const left=Math.ceil(r.left),right=Math.floor(r.right),top=Math.ceil(r.top),bottom=Math.floor(r.bottom)
      if(left<0||top<0||right>innerWidth||bottom>innerHeight||right-left<4||bottom-top<6||bottom-top>96)continue
      const box={left,top,right,bottom}
      if(!clean(p,box,false))continue
      if([left+1,(left+right)/2,right-1].every(x=>document.elementFromPoint(x,(top+bottom)/2)===p))content.push(box)
    }
  }
  return {content,candidates,x:scrollX,y:scrollY}
}

// A transient overlay can mount and unmount between the two DOM reads.
// Keep a short-lived invalidation bit in a private world. Never collect the
// changed text/attributes. Also expire if the CDP session goes away mid-shot.
function watchDocument(){
  let dirty=false
  const invalidate=()=>{dirty=true}
  const observer=new MutationObserver(invalidate)
  observer.observe(document,{subtree:true,childList:true,attributes:true,characterData:true})
  // Scroll offsets can change and return to the same values without a DOM
  // mutation. Capture phase includes non-bubbling scrolls on nested lists.
  const events=new AbortController()
  for(const event of ['scroll','resize','visibilitychange','pagehide'])
    window.addEventListener(event,invalidate,{capture:true,passive:true,signal:events.signal})
  const stop=()=>{observer.disconnect();events.abort()}
  const timeout=setTimeout(()=>{dirty=true;stop()},5000)
  return ()=>{
    clearTimeout(timeout)
    dirty||=!!observer.takeRecords().length
    stop()
    return !dirty
  }
}

export async function guardCapture(session:CDPSession){
  const {frameTree:{frame}}=await session.send('Page.getFrameTree')
  const {executionContextId}=await session.send('Page.createIsolatedWorld',{frameId:frame.id})
  const {result:{objectId}}=await session.send('Runtime.evaluate',{
    contextId:executionContextId,expression:'('+watchDocument.toString()+')()'
  })
  if(!objectId)throw Error()
  return async()=>{
    const {result}=await session.send('Runtime.callFunctionOn',{objectId,functionDeclaration:'function(){return this()}'})
    return result.value===true
  }
}

// Decode the *lossless* capture inside an isolated JS world in this document.
// No DOM insertion, no page globals, no filesystem, and no JPEG bleed from
// neighbouring controls. Encode only after copying approved rectangles.
async function composite(png:string,plan:VisualPlan,size:{width:number;height:number}){
  const bytes=Uint8Array.from(atob(png),ch=>ch.charCodeAt(0))
  const source=await createImageBitmap(new Blob([bytes],{type:'image/png'}))
  const {width,height}=size
  if(source.width!==width||source.height!==height)throw Error()
  const canvas=new OffscreenCanvas(width,height)
  const paint=canvas.getContext('2d')!
  paint.fillStyle='#fff'
  paint.fillRect(0,0,width,height)
  for(const {left,top,right,bottom} of [...plan.content,...plan.targets]){
    if(![left,top,right,bottom].every(Number.isInteger)||left<0||top<0||right>width||bottom>height||left>=right||top>=bottom)throw Error()
    paint.drawImage(source,left,top,right-left,bottom-top,left,top,right-left,bottom-top)
  }
  source.close()
  paint.font='bold 14px sans-serif'
  for(const {ref,left,top,right,bottom} of plan.targets){
    const id=ref.slice(2),w=Math.ceil(paint.measureText(id).width)+10
    const x=Math.min(left,width-w),y=top>=20?top-20:Math.min(bottom,height-20)
    paint.fillStyle='#005d57'
    paint.fillRect(x,y,w,20)
    paint.fillStyle='#fff'
    paint.fillText(id,x+5,y+15)
    paint.strokeStyle='#005d57'
    paint.strokeRect(left+.5,top+.5,right-left-1,bottom-top-1)
  }
  const blob=await canvas.convertToBlob({type:'image/jpeg',quality:.88})
  if(blob.type!=='image/jpeg'||blob.size>2*1024*1024)throw Error()
  const encoded=new Uint8Array(await blob.arrayBuffer()) as Uint8Array&{toBase64:()=>string}
  return encoded.toBase64()
}

export async function captureRegions(session:CDPSession,plan:VisualPlan,signal:AbortSignal){
  const {frameTree:{frame}}=await session.send('Page.getFrameTree')
  const {executionContextId}=await session.send('Page.createIsolatedWorld',{frameId:frame.id})
  const {data}=await session.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false})
  signal.throwIfAborted()
  const {result,exceptionDetails}=await session.send('Runtime.callFunctionOn',{
    executionContextId,functionDeclaration:composite.toString(),awaitPromise:true,returnByValue:true,
    arguments:[{value:data},{value:plan},{value:displaySize}]
  })
  if(exceptionDetails||typeof result.value!=='string')throw Error()
  return Buffer.from(result.value,'base64')
}
