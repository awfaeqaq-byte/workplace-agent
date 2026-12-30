import type {CDPSession,Page} from 'playwright'
import type {LinkBox} from './vision.ts'
import {captureRegions,guardCapture,visibleRegions,type Regions} from './visual-frame.ts'
import {visibleGate} from './handoff.ts'
import {sameDesktopSite} from './search.ts'
import type {DesktopObservation} from '../../shared/desktop.ts'
import {clipAtWord} from '../upstream/orca/browser.ts'
import {walkAXNodes,type AXNode,type SnapshotEntry} from '../upstream/orca/snapshot-ax-tree-walk.ts'

type TextReader=(labels?:Map<Element,string>)=>{title:string;text:string}|undefined
type Link={ref:string;label:string;node:number;href:string;image:boolean}
type VisibleLink=Pick<Link,'label'|'href'|'image'>&{box?:Omit<LinkBox,'ref'>}
type Reading={title:string;text:string;links:VisibleLink[];regions?:Regions}
type Screen={url:URL;title:string;text:string;links:Link[]}
type View=()=>Promise<string|undefined>
type Validate=(raw:string)=>URL
export type Visit=(url:string,label:string)=>void
export type ExternalRead=(url:URL)=>boolean
export type ReadRequest={target?:string;ref?:string;visited?:Visit;external?:ExternalRead}
const restricted=/登[录陆]|注册|退出|注销|授权|验证|支付|下单|购买|删除|下载|提交|发送|转账|充值|订阅|\b(?:log\s*(?:in|out)|sign\s*(?:in|out|up)|register|payment|pay|buy|download|delete|submit|subscribe|unsubscribe|send|approve|authorize)\b/i
const rawUrl=/(?:[a-z][\w+.-]*:\/\/|www\.)[^\s<>"'，。！？、]+/gi
const normalize=(s:string)=>s.normalize('NFC').replace(/\s+/g,' ').trim()
const identity=(s:string)=>normalize(s).toLowerCase()
const sameBox=(a:LinkBox,b:Omit<LinkBox,'ref'>)=>a.left===b.left&&a.top===b.top&&a.right===b.right&&a.bottom===b.bottom

export function unseen(state:'stale'|'blocked'):DesktopObservation{
  return {state,host:'',title:'',text:'',links:[]}
}

// Runs only in an isolated world. Match actual hit-tested glyphs, or the alt
// of an image whose on-screen portion is hit, not arbitrary page metadata.
function visibleScreen(read:TextReader,visual?:{x:number;y:number}|true,inspect?:typeof visibleRegions){
  if(document.visibilityState!=='visible')return
  const onscreen=(el:Element)=>{
    if(!el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))return false
    const r=el.getBoundingClientRect()
    return !!(r.width&&r.height&&r.bottom>0&&r.top<innerHeight&&r.right>0&&r.left<innerWidth)
  }
  const login='dialog,[aria-modal=true],[role=dialog],[role=alertdialog],input[autocomplete=username i],iframe[src*="login" i],iframe[src*="auth" i],iframe[src*="captcha" i],[class*="login-modal" i],[class*="login-popup" i],[class*="captcha" i]'
  if([...document.querySelectorAll(login)].some(onscreen))return
  for(const el of document.querySelectorAll<HTMLElement>('h1,h2,[role=alert],[class*="modal" i],[class*="popup" i]')){
    if(onscreen(el)&&/登[录陆]|扫码|验证|\b(?:sign in|log in|login|captcha)\b/i.test(el.innerText.slice(0,400)))return
  }
  const labels=new Map<Element,string>()
  const body=read(labels)
  if(!body||/请先登[录陆]|登[录陆]后(?:可|才|继续)|扫码登[录陆]|安全验证|人机验证|captcha|sign in to continue/i.test(body.text))return
  const anchors=document.querySelectorAll<HTMLAnchorElement>('a[href]')
  if(anchors.length>12000)return
  const links:VisibleLink[]=[],elements:HTMLAnchorElement[]=[]
  for(const a of anchors){
    if(a.matches('[download],[aria-disabled=true],[role]:not([role=link])')||
       a.closest('form,[hidden],[inert],[aria-hidden=true],[contenteditable],[role=button]')||
       a.querySelector('input,textarea,button,select,[contenteditable]')||!onscreen(a))continue
    const href=a.getAttribute('href')?.trim()
    if(!href||href.startsWith('#')||href.length>4096||a.href.length>4096)continue
    let alt=''
    for(const img of a.querySelectorAll<HTMLImageElement>('img[alt]')){
      if(img.closest('[aria-hidden=true],[hidden],[inert]')||!onscreen(img))continue
      const r=img.getBoundingClientRect()
      const x=(Math.max(0,r.left)+Math.min(innerWidth,r.right))/2
      const y=(Math.max(0,r.top)+Math.min(innerHeight,r.bottom))/2
      if(document.elementFromPoint(x,y)?.closest('a')===a){alt=img.alt.trim();break}
    }
    const label=labels.get(a)?.trim()||alt
    if(!label||label.length>120)continue
    const item:VisibleLink={label,href:a.href,image:!!alt}
    if(visual){
      const r=a.getBoundingClientRect()
      const left=Math.ceil(Math.max(0,r.left)),right=Math.floor(Math.min(innerWidth,r.right))
      const top=Math.ceil(Math.max(0,r.top)),bottom=Math.floor(Math.min(innerHeight,r.bottom))
      const hit=(x:number,y:number)=>document.elementFromPoint(x,y)?.closest('a')===a
      const xs=[left+2,(left+right)/2,right-2],ys=[top+2,(top+bottom)/2,bottom-2]
      if(right-left>=8&&bottom-top>=8&&(right-left)*(bottom-top)<innerWidth*innerHeight*.25&&
        !a.querySelector('iframe,video,canvas,[role=textbox]')&&xs.every(x=>ys.every(y=>hit(x,y)))&&
        (visual===true||hit(visual.x,visual.y)))item.box={left,top,right,bottom}
    }
    links.push(item)
    elements.push(a)
    if(links.length>1000)return
  }
  // CDP supplies the real node identity for each element in this very call.
  // Never correlate two separately fetched, possibly reordered DOM lists.
  const regions=inspect?.(body.text,links,elements)
  return [JSON.stringify({...body,links,regions}),...elements]
}

async function sample(session:CDPSession,read:TextReader,visual?:{x:number;y:number}|true,regions=false){
  const {frameTree:{frame}}=await session.send('Page.getFrameTree')
  const {executionContextId}=await session.send('Page.createIsolatedWorld',{frameId:frame.id})
  const {result,exceptionDetails}=await session.send('Runtime.evaluate',{
    expression:'!('+visibleGate.toString()+')()&&('+visibleScreen.toString()+')('+read.toString()+','+JSON.stringify(visual)+
      (regions?','+visibleRegions.toString():'')+')',
    contextId:executionContextId,serializationOptions:{serialization:'deep',maxDepth:2},timeout:1500
  })
  const values=result.deepSerializedValue?.value
  if(exceptionDetails||!Array.isArray(values)||values[0]?.type!=='string')throw Error()
  const content:Reading=JSON.parse(values[0].value)
  if(content.links.length+1!==values.length)throw Error()
  const links=content.links.map((item,i)=>{
    const element=values[i+1]
    if(element?.type!=='node'||element.value?.localName!=='a'||!Number.isInteger(element.value.backendNodeId))throw Error()
    return {...item,node:element.value.backendNodeId as number}
  })
  return {...content,links}
}

// Clicking a result can run arbitrary handlers or open a second tab. Use
// only the validated URL and guard each Document redirect before it is sent.
export async function navigateObserved(page:Page,href:string,valid:(session:CDPSession)=>Promise<boolean>,allow:Validate,signal?:AbortSignal){
  const session=await page.context().newCDPSession(page)
  const cancel=()=>{void session.send('Page.stopLoading').catch(()=>{})}
  const timer=setTimeout(()=>{cancel();void session.detach().catch(()=>{})},16000).unref()
  try{
    const {frameTree:{frame}}=await session.send('Page.getFrameTree')
    session.on('Fetch.requestPaused',({frameId,request,requestId})=>{
      let safe=!signal?.aborted
      if(frameId===frame.id){
        try{safe=safe&&request.method==='GET'&&allow(request.url).href===request.url}
        catch{safe=false}
      }
      void (safe?session.send('Fetch.continueRequest',{requestId}):
        session.send('Fetch.failRequest',{requestId,errorReason:'BlockedByClient'})).catch(()=>{})
    })
    await session.send('Fetch.enable',{patterns:[{resourceType:'Document'}]})
    if(!await valid(session)||signal?.aborted)return false
    signal?.addEventListener('abort',cancel,{once:true})
    const response=await page.goto(href,{waitUntil:'domcontentloaded',timeout:12000})
    const landed=allow(page.url()).href
    // Fragments stay in the renderer. The HTTP response does not include
    // one, and moving within the current document has no HTTP response.
    if(response?!response.ok()||landed.split('#',1)[0]!==response.url().split('#',1)[0]:landed!==href)throw Error()
    return true
  }finally{
    clearTimeout(timer)
    signal?.removeEventListener('abort',cancel)
    await session.detach().catch(()=>{})
  }
}

export class DesktopObserver{
  private read:TextReader
  private validate:Validate
  private sensitive:(value:string)=>boolean
  private next=0
  private last?:Screen&{view:string}

  constructor(read:TextReader,validate:Validate,sensitive:(value:string)=>boolean){
    this.read=read
    this.validate=validate
    this.sensitive=sensitive
  }
  clear(){this.last=undefined}
  destinationFor(view:string,ref:string){
    if(this.last?.view===view)return this.last.links.find(link=>link.ref===ref)?.href
  }
  async hitLink(page:Page,view:string,expected:LinkBox,point:{x:number;y:number}){
    const last=this.last
    const original=last?.links.find(link=>link.ref===expected.ref)
    if(last?.view!==view||!original)return false
    const session=await page.context().newCDPSession(page)
    try{
      const fresh=await sample(session,this.read,point)
      const hits=fresh.links.filter(link=>link.box)
      if(hits.length!==1||this.last!==last||page.url()!==last.url.href||this.sensitive(fresh.title+'\n'+fresh.text))return false
      const {node,href,label,box}=hits[0]
      return !!box&&sameBox(expected,box)&&node===original.node&&normalize(label)===original.label&&
        this.destination(last.url,href,u=>u.href===original.href).href===original.href
    }finally{await session.detach().catch(()=>{})}
  }

  async visualCapture(page:Page,view:string,requested:readonly string[]|'local',signal:AbortSignal){
    const last=this.last
    if(last?.view!==view)throw Error()
    const refs=requested==='local'?last.links.slice(0,24).map(link=>link.ref):requested
    if(refs.length>24||new Set(refs).size!==refs.length)throw Error()
    const session=await page.context().newCDPSession(page)
    const timer=setTimeout(()=>{void session.detach().catch(()=>{})},5000).unref()
    const inspect=async()=>{
      signal.throwIfAborted()
      const {title,text,links,regions}=await sample(session,this.read,true,true)
      if(this.last!==last||this.validate(page.url()).href!==last.url.href||
        this.sensitive(title+'\n'+text)||/\d{11,}|[\w.+-]+@[\w.-]+\.\w+|\p{Cf}/u.test(title+'\n'+text)||
        clipAtWord(title.replace(rawUrl,''),140)!==last.title||
        text.replace(rawUrl,'').slice(0,1800).toWellFormed()!==last.text)throw Error()
      const targets:LinkBox[]=[]
      for(const ref of refs){
        const original=last.links.find(x=>x.ref===ref)
        if(!original)throw Error()
        const index=links.findIndex(x=>x.node===original.node&&normalize(x.label)===original.label)
        const link=links[index]
        if(!link||this.destination(last.url,link.href,u=>u.href===original.href).href!==original.href)throw Error()
        const allowed=regions?.candidates.find(c=>c.index===index)
        if(!allowed||!link.box)continue
        try{
          if(allowed.images.some(src=>this.validate(src).origin!==last.url.origin))continue
        }catch{continue}
        targets.push({ref,...link.box})
      }
      if(regions)return {regions,targets}
    }
    let verify:Awaited<ReturnType<typeof guardCapture>>|undefined
    try{
      verify=await guardCapture(session)
      const before=await inspect()
      if(!before||!before.targets.length&&(requested==='local'||!before.regions.content.length))return
      const {targets,regions}=before
      // The local coordinate locator needs just the approved rectangles.
      // Do not copy body text or paint reference badges on its image.
      const plan=requested==='local'?{targets:[],content:targets}:{targets,content:regions.content}
      // A failed capture or short-lived ad invalidates the image. Always
      // check the original observation again before allowing text fallback.
      const image=await captureRegions(session,plan,signal).catch(()=>undefined)
      if(JSON.stringify(before)!==JSON.stringify(await inspect()))throw Error()
      const stable=await verify()
      verify=undefined
      signal.throwIfAborted()
      if(!image||!stable)return
      return {targets,image}
    }finally{
      clearTimeout(timer)
      await verify?.().catch(()=>{})
      await session.detach().catch(()=>{})
    }
  }

  // Only the desktop adapter supplies the URL, either from a previously
  // observed page in this task or a validated visible GET search form.
  async travel(page:Page,from:string,to:string,valid:()=>Promise<boolean>,signal:AbortSignal){
    const source=this.validate(from)
    const allow=(url:string)=>this.destination(source,url)
    const target=allow(to)
    const ready=async(session:CDPSession)=>{
      if(!await valid()||page.url()!==from)return false
      const fresh=await sample(session,this.read)
      return !this.sensitive(fresh.title+'\n'+fresh.text)&&await valid()&&page.url()===from
    }
    if(!await navigateObserved(page,target.href,ready,allow,signal))throw Error('页面已变化，未继续访问。')
  }

  private destination(from:URL,raw:string,external?:ExternalRead){
    const url=this.validate(raw)
    if(url.hostname===from.hostname&&from.protocol==='https:'&&url.protocol==='http:')url.protocol='https:'
    const path=decodeURIComponent(url.pathname+url.search+url.hash)
    if(!sameDesktopSite(from.href,url.href)&&!external?.(url)||url.origin===from.origin&&url.pathname===from.pathname&&url.search===from.search||
       restricted.test(path)||/\.(?:zip|rar|7z|exe|apk|msi|pkg|dmg|pdf|docx?|xlsx?|csv|tar|gz|bin)(?:$|[?#])/i.test(path))throw Error()
    return url
  }

  private async capture(page:Page,signal?:AbortSignal,external?:ExternalRead):Promise<Screen>{
    const url=this.validate(page.url())
    const session=await page.context().newCDPSession(page)
    const timer=setTimeout(()=>{void session.detach().catch(()=>{})},5000).unref()
    try{
      const read=async()=>{
        signal?.throwIfAborted()
        const content=await sample(session,this.read)
        if(signal?.aborted||page.url()!==url.href||
           this.sensitive(content.title+'\n'+content.text)||/登[录陆]|安全验证|\b(?:login|sign in|captcha)\b/i.test(content.title))throw Error()
        return content
      }
      // Screen for private pages first, then pair the AX tree with a fresh
      // hit test. Hydration may replace an entire result list during the read.
      let content=await read()
      await session.send('Accessibility.enable')
      let nodes:AXNode[]=[]
      for(let attempt=0;attempt<2;attempt++){
        const before=new Map(content.links.map(link=>[link.node,link]))
        signal?.throwIfAborted()
        nodes=(await session.send('Accessibility.getFullAXTree')).nodes as AXNode[]
        content=await read()
        const stable=content.links.filter(link=>{
          const prior=before.get(link.node)
          return prior?.href===link.href&&prior.label===link.label&&prior.image===link.image
        })
        if(stable.length===content.links.length)break
        // One refresh is enough. Keep a stable list usable alongside a
        // rotating banner, but do not issue refs for the changing items.
        if(attempt===1)content.links=stable
      }
      const entries:SnapshotEntry[]=[]
      // Orca treats headings as leaves in its text outline. For this
      // link-only index descend into headings, e.g. <h2><a>…</a></h2>.
      walkAXNodes(nodes.map(node=>node.role?.value==='heading'?{...node,ignored:true}:node),0,entries,()=>++this.next)
      const byId=new Map(entries.filter(e=>e.role==='link'&&e.backendDOMNodeId).map(e=>[e.backendDOMNodeId,e]))
      const links:Link[]=[]
      for(const item of content.links){
        const entry=byId.get(item.node)
        if(!entry)continue
        const label=normalize(item.label)
        const name=normalize(entry.name)
        // An image with an identical caption usually yields "alt caption".
        if(!label||name!==label&&!(item.image&&(name===label+' '+label||name===label+label)))continue
        if(restricted.test(label)||this.sensitive(label)||label.match(rawUrl)||/[\p{Cf}\p{Cc}]/u.test(label))continue
        try{
          const href=this.destination(url,item.href,external).href
          links.push({ref:entry.ref,label,node:entry.backendDOMNodeId,href,image:item.image})
        }catch{/* Not an eligible public navigation link. */}
      }
      return {url,title:clipAtWord(content.title.replace(rawUrl,''),140),
        text:content.text.replace(rawUrl,'').slice(0,1800).toWellFormed(),links}
    }finally{
      clearTimeout(timer)
      await session.detach().catch(()=>{})
    }
  }

  private result(view:string,screen:Screen,state:DesktopObservation['state'],target?:string):DesktopObservation{
    const {url,title,text}=screen
    const links=screen.links.sort((a,b)=>Number(b.image)-Number(a.image)).slice(0,80)
    this.last={view,url,title,text,links}
    return {state,host:url.hostname,title,text,links:links.map(({ref,label})=>({ref,label})),...(target?{target}:{})}
  }

  async run(page:Page,live:View,view:string,request:ReadRequest,signal?:AbortSignal,
    visual?:LinkBox):Promise<DesktopObservation>{
    const {target,ref}=request
    const valid=async()=>!signal?.aborted&&await live()===view
    try{
      if(!await valid())return unseen('stale')
      const saved=this.last?.view===view?this.last.links.find(link=>link.ref===ref):undefined
      if(ref!==undefined&&!saved)return unseen('stale')
      if(visual&&(!saved||saved.ref!==visual.ref))return unseen('stale')
      this.clear()
      // Only an agent observation may mint off-site references. A click
      // rechecks the exact original href, visible node and label again.
      const external=saved?(u:URL)=>u.href===saved.href:target===undefined?request.external:undefined
      const before=await this.capture(page,signal,external)
      if(!await valid()||page.url()!==before.url.href)return unseen('stale')
      if(!saved&&target===undefined)return this.result(view,before,'seen')
      const key=identity(saved?.label??target??'')
      // Only a just-revalidated numbered frame may disambiguate equal labels.
      const choices=before.links.filter(link=>identity(link.label)===key&&(!visual||link.node===saved?.node))
      if(saved&&!choices.some(link=>link.href===saved.href&&link.node===saved.node))return unseen('stale')
      if(choices.length!==1)return this.result(view,before,choices.length?'ambiguous':'missing')
      const link=choices[0]
      const cross=!sameDesktopSite(before.url.href,link.href)
      const allow=(raw:string)=>{
        const dest=this.destination(before.url,raw,external)
        if(cross&&dest.href!==link.href)throw Error()
        return dest
      }
      const stillVisible=async(session:CDPSession)=>{
        if(!await valid())return false
        const fresh=await sample(session,this.read,visual?true:undefined,!!visual)
        const matches=fresh.links.filter(item=>identity(item.label)===key&&(!visual||item.node===link.node))
        if(visual){
          const box=matches[0]?.box,index=fresh.links.indexOf(matches[0])
          if(!box||!sameBox(visual,box)||!fresh.regions?.candidates.some(c=>c.index===index))return false
        }
        return matches.length===1&&matches[0].node===link.node&&allow(matches[0].href).href===link.href&&
          page.url()===before.url.href&&!this.sensitive(fresh.title+'\n'+fresh.text)
      }
      if(!await navigateObserved(page,link.href,stillVisible,allow,signal))return unseen('stale')
      request.visited?.(page.url(),link.label)
      const nextView=await live()
      if(!nextView||nextView===view)return unseen('stale')
      const after=await this.capture(page,signal)
      if(await live()!==nextView||!sameDesktopSite(link.href,after.url.href)||after.url.href!==page.url())return unseen('stale')
      return this.result(nextView,after,'opened',link.label)
    }catch{
      return unseen(signal?.aborted||page.isClosed()?'stale':'blocked')
    }
  }
}
