import {existsSync} from 'node:fs'
import {hash} from 'node:crypto'
import {chmod,lstat,mkdir,readdir,writeFile} from 'node:fs/promises'
import {once} from 'node:events'
import {createConnection,createServer,type Socket} from 'node:net'
import {isAbsolute,join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {chromium,type BrowserContext,type Page} from 'playwright'
import {home,publicAddress,resolvePublic} from '../agent/network.ts'
import {sensitive} from '../chat/content.ts'
import {linkCarriesCredential} from '../upstream/orca/support.ts'
import {desktopAddress,type DesktopInput,type DesktopObservation,type FeedResult} from '../../shared/desktop.ts'
import {DesktopObserver,navigateObserved,unseen,type Visit,type ReadRequest,type ExternalRead} from './observe.ts'
import {controlFeed,feedSequence} from './feed.ts'
import {visibleGate} from './handoff.ts'
import {publicSearchTarget,sameDesktopSite,SearchUnavailable,siteSearch} from './search.ts'
import {locateLink,type LinkBox} from './vision.ts'
import type {DesktopVisualFrame} from './visual-frame.ts'
import {BrowserDisplay,displaySize,type BrowserFrame} from './display.ts'

const invalid='请使用公开网页地址，不能访问本机、私网或保留域名。'
const unreadable='无法安全读取当前标签。请只保留一个浏览器窗口，切换到不含密码、验证码或其他凭证的公开网页。'
const privatePage=/(?:^|[./_#?&=-])(?:log-?in|sign-?(?:in|up)|auth|oauth2?|sso|password|passkey|otp|mfa|verify|verification|checkout|payment|reset|callback|token|ticket|session)(?:[./_#?&=-]|$)/i
const privateText=/验证码|动态码|密码|口令|密钥|令牌|\b(?:password|passcode|verification code|one.time code|otp|bearer)\b|(?:ticket|token|cookie|session(?:id)?|secret|api[_ -]?key)\s*[:：=]/i

function checkHost(host:string){
  // Reuse the read-only browser's host rules, excluding its synthetic homepage.
  // Login paths are allowed here because the user controls this browser.
  if(!/^[a-z0-9.-]{1,253}$/i.test(host)||host.includes('..')||'https://'+host+'/'===home)throw Error(invalid)
  publicAddress('https://'+host+'/')
}

function address(raw:string){
  let url:URL,decoded:string
  try{
    if(typeof raw!=='string'||raw.length>4096||!/^https?:\/\//i.test(raw)||/[\p{Cc}\\]/u.test(raw))throw Error()
    url=new URL(raw)
    decoded=decodeURIComponent(url.href)
  }catch{throw Error('网址格式不正确，请检查公开网页的地址。')}
  if(url.port)throw Error('公开网页仅支持 HTTP 和 HTTPS 的默认端口。')
  if(linkCarriesCredential(url.href)||sensitive(decoded)||/[?#&](?:code|ticket|key|sid|state)=/i.test(decoded))
    throw Error('请使用不含凭证或入会信息的公开网页地址。')
  try{checkHost(url.hostname)}catch{throw Error(invalid)}
  return url
}

async function prepareProfile(dir:string){
  const marker='.nexus-browser'
  if(!isAbsolute(dir))throw Error('请使用独立的专属浏览器目录。')
  await mkdir(dir,{recursive:true,mode:0o700})
  if(!(await lstat(dir)).isDirectory())throw Error('请使用独立的专属浏览器目录。')
  const files=await readdir(dir)
  if(!files.length)await writeFile(join(dir,marker),'Nexus\n',{flag:'wx',mode:0o600})
  else if(!files.includes(marker)||!(await lstat(join(dir,marker))).isFile())throw Error('请为专属浏览器提供空目录。')
  await chmod(dir,0o700)
}

// Chromium's SOCKS5 client sends an unauthenticated greeting followed by a
// domain-name CONNECT. Pin the socket to the validated address on every dial,
// including 30x hops that Playwright route handlers do not see. Chromium owns
// the TLS session. This tunnel does not parse or store requests or responses.
function tunnel(client:Socket){
  client.setTimeout(12000,()=>client.destroy())
  client.on('error',()=>client.destroy())
  let hello=true,pending=Buffer.alloc(0)
  client.on('data',handshake)
  function handshake(chunk:Buffer){
    pending=Buffer.concat([pending,chunk])
    if(hello){
      if(pending.length<3)return
      if(!pending.subarray(0,3).equals(Buffer.from([5,1,0])))return client.destroy()
      client.write(Buffer.from([5,0]))
      pending=pending.subarray(3)
      hello=false
    }
    if(pending.length<5)return
    const size=pending[4]
    if(pending.length<7+size)return
    client.pause()
    client.off('data',handshake)
    if(pending.length!==7+size||!pending.subarray(0,4).equals(Buffer.from([5,1,0,3])))return client.destroy()
    const host=pending.toString('latin1',5,5+size).toLowerCase()
    const port=pending.readUInt16BE(5+size)
    void connect(host,port).catch(()=>client.destroy())
  }
  async function connect(host:string,port:number){
    if(port!==80&&port!==443)throw Error(invalid)
    checkHost(host)
    const ip=await resolvePublic(host)
    if(client.destroyed)return
    const upstream=createConnection({host:ip,port,family:4})
    client.once('close',()=>upstream.destroy())
    upstream.on('error',()=>client.destroy())
    upstream.once('connect',()=>{
      client.setTimeout(0)
      client.write(Buffer.from([5,0,0,1,0,0,0,0,0,0]))
      client.pipe(upstream).pipe(client)
    })
  }
}

async function publicProxy(){
  const sockets=new Set<Socket>()
  const server=createServer(client=>{
    sockets.add(client)
    client.once('close',()=>sockets.delete(client))
    tunnel(client)
  })
  server.maxConnections=256
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const bound=server.address()
  if(!bound||typeof bound==='string')throw Error(invalid)
  return {
    server:'socks5://127.0.0.1:'+bound.port,
    stop(){
      server.close()
      for(const socket of sockets)socket.destroy()
    }
  }
}

async function start(dir:string,headless:boolean){
  await prepareProfile(dir)
  const proxy=await publicProxy()
  const env:Record<string,string>={}
  for(const key of ['PATH','HOME','LANG','LC_ALL','TMPDIR','TMP','TEMP','XDG_RUNTIME_DIR','DISPLAY','WAYLAND_DISPLAY']){
    if(process.env[key])env[key]=process.env[key]
  }
  try{
    const context=await chromium.launchPersistentContext(dir,{
      channel:existsSync(chromium.executablePath())?'chromium':'chrome',
      headless,chromiumSandbox:true,env,viewport:headless?displaySize:null,timeout:15000,
      acceptDownloads:false,serviceWorkers:'block',permissions:[],
      proxy:{server:proxy.server,bypass:'<-loopback>'},
      ignoreDefaultArgs:['--disable-popup-blocking','--disable-prompt-on-repost'],
      args:['--disable-background-networking','--disable-sync','--disable-component-update',
        '--disable-quic','--disable-notifications','--force-webrtc-ip-handling-policy=disable_non_proxied_udp']
    })
    context.once('close',proxy.stop)
    function guard(page:Page){
      page.once('close',()=>{
        if(!context.pages().length)void context.close().catch(()=>{})
      })
      page.on('popup',popup=>{void popup.close().catch(()=>{})})
      page.on('download',file=>{void file.cancel().catch(()=>{})})
      page.on('filechooser',()=>{/* Intercept native file input; never supply a file. */})
    }
    context.on('page',guard)
    context.pages().forEach(guard)
    return context
  }catch{
    proxy.stop()
    throw Error('专属浏览器启动失败，请确认已安装 Chrome，且专属资料目录未被占用。')
  }
}

// Run only on an explicit read, in an isolated world. Site scripts cannot
// replace our visibility checks or turn a form value into a DOM getter.
function visibleText(labels?:Map<Element,string>){
  if(!document.body||document.querySelector('input[type=password i],[autocomplete*="password" i],[autocomplete*="one-time-code" i],[autocomplete*="cc-" i]'))return
  const walk=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT)
  const range=document.createRange()
  const intersects=(box:DOMRect)=>box.width>0&&box.height>0&&box.bottom>0&&box.top<innerHeight&&box.right>0&&box.left<innerWidth
  let text='',checked=0
  for(let n=0;n<15000&&(labels||text.length<4000)&&checked<18000;n++){
    const node=walk.nextNode()
    if(!node)break
    const p=node.parentElement
    if(!p||p.closest('input,textarea,select,script,style,template,noscript,[contenteditable],[role=textbox],[hidden],[inert],[aria-hidden=true]'))continue
    const value=node.nodeValue
    if(!value?.trim()||!p.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))continue
    if(/^rgba\(.+, 0\)$/.test(getComputedStyle(p).color))continue
    // A whole article may be one text node. Skip offscreen ranges before
    // spending the glyph budget, keeping DOM offsets on code point boundaries.
    let part=''
    const visit=(start:number,end:number)=>{
      if(++checked>18000||!labels&&text.length+part.length>=4000)return
      range.setStart(node,start)
      range.setEnd(node,end)
      if(!intersects(range.getBoundingClientRect()))return
      if(end-start>256){
        let mid=Math.floor((start+end)/2)
        if(value.charCodeAt(mid)>=0xdc00&&value.charCodeAt(mid)<=0xdfff)mid++
        visit(start,mid)
        visit(mid,end)
        return
      }
      // Clipping and overlays still require a hit on each individual glyph.
      for(const char of value.slice(start,end)){
        if(++checked>18000||!labels&&text.length+part.length>=4000)break
        range.setStart(node,start)
        start+=char.length
        range.setEnd(node,start)
        const box=range.getBoundingClientRect()
        if(box.width&&box.height&&document.elementFromPoint(box.x+box.width/2,box.y+box.height/2)===p)part+=char
      }
    }
    visit(0,value.length)
    if(part.trim()){
      if(text.length<4000)text+=(text?'\n':'')+part.trim()
      if(labels){
        const link=p.closest('a[href]')
        if(link)labels.set(link,(labels.get(link)??'')+part)
      }
    }
  }
  return {title:document.title.slice(0,200),text:text.slice(0,4000)}
}

// Observe only one unobstructed, visible player. Never send media URLs,
// frame pixels or audio. A loaded element alone cannot prove playback.
async function playerState(){
  const current=()=>{
    if(document.visibilityState!=='visible')return
    const players=Array.from(document.querySelectorAll('video')).filter(video=>{
      if(!video.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))return false
      const box=video.getBoundingClientRect()
      const left=Math.max(0,box.left),top=Math.max(0,box.top)
      const width=Math.min(innerWidth,box.right)-left,height=Math.min(innerHeight,box.bottom)-top
      return width>=240&&height>=135&&width*height>=box.width*box.height*.5&&
        [.35,.65].every(x=>document.elementFromPoint(left+width*x,top+height*.45)===video)
    })
    if(players.length===1)return players[0]
  }
  const player=current()
  if(!player)return
  const src=player.currentSrc||player.srcObject
  const start=player.currentTime
  await new Promise(resolve=>setTimeout(resolve,300))
  if(player!==current()||!src||src!==(player.currentSrc||player.srcObject))return
  if(player.seeking||player.error||player.readyState<2||!player.videoWidth)return 'loading'
  return player.paused||player.ended?'paused':player.currentTime>start?'playing':'loading'
}

async function inspect(page:Page,expression:string,awaitPromise=false){
  const session=await page.context().newCDPSession(page)
  try{
    // Playwright otherwise reports every background tab as focused.
    await session.send('Emulation.setFocusEmulationEnabled',{enabled:false})
    const {frameTree:{frame}}=await session.send('Page.getFrameTree')
    const {executionContextId}=await session.send('Page.createIsolatedWorld',{frameId:frame.id})
    const {result,exceptionDetails}=await session.send('Runtime.evaluate',{
      expression,contextId:executionContextId,returnByValue:true,timeout:1200,awaitPromise
    })
    if(exceptionDetails)throw Error(unreadable)
    return result.value
  }finally{await session.detach().catch(()=>{})}
}

async function current(context:BrowserContext){
  const pages=context.pages()
  const states=await Promise.all(pages.map(page=>inspect(page,
    'document.visibilityState==="visible" ? (document.hasFocus()?2:1) : 0')))
  const active=pages.filter((_,i)=>states[i]===(states.includes(2)?2:1))
  if(active.length!==1)throw Error(unreadable)
  return active[0]
}

async function snapshot(context:BrowserContext){
  const page=await current(context)
  const raw=page.url()
  const url=address(raw)
  if(privatePage.test(decodeURIComponent(url.href)))throw Error(unreadable)
  // A login status heading alone can say "已登录" on a public page. Keep
  // manual reads available there, but never extract a verification challenge.
  const result=await inspect(page,'location.href==='+JSON.stringify(raw)+'&&('+visibleGate.toString()+
    ')()!=="verification"&&('+visibleText.toString()+')()')
  if(!result||page!==await current(context)||raw!==page.url())throw Error(unreadable)
  const content=result.title+'\n'+result.text
  if(sensitive(content)||privateText.test(content))throw Error(unreadable)
  return {title:result.title as string,url:url.origin+url.pathname,text:result.text as string}
}

// Waiting for goto to time out would keep the human's next gesture queued.
// Stop only this page's in-flight load and drain the CDP request before the
// browser lock is released, so a late cancellation cannot hit the next visit.
async function navigate(page:Page,url:string,signal?:AbortSignal){
  const session=signal?await page.context().newCDPSession(page):undefined
  let stopping:Promise<unknown>|undefined
  function stop(){stopping=session?.send('Page.stopLoading').catch(()=>{})}
  try{
    signal?.throwIfAborted()
    signal?.addEventListener('abort',stop,{once:true})
    await page.goto(url,{waitUntil:'domcontentloaded',timeout:18000})
    signal?.throwIfAborted()
  }finally{
    signal?.removeEventListener('abort',stop)
    await stopping
    await session?.detach().catch(()=>{})
  }
}

export class LocalDesktopBrowser{
  private profileDir:string
  private headless:boolean
  private context?:BrowserContext
  private pending=Promise.resolve()
  private display?:BrowserDisplay
  private observer=new DesktopObserver(visibleText,url=>{
    const checked=address(publicAddress(url))
    if(privatePage.test(decodeURIComponent(checked.href)))throw Error(unreadable)
    return checked
  },value=>sensitive(value)||privateText.test(value))
  private pulling?:Promise<BrowserFrame|undefined>
  private seq=0
  constructor(profileDir:string,headless=false){
    this.profileDir=profileDir
    this.headless=headless
  }
  get connected(){
    return !!this.context?.pages().some(page=>!page.isClosed())
  }
  private serialize<T>(task:()=>Promise<T>){
    const result=this.pending.then(task)
    this.pending=result.then(()=>{},()=>{})
    return result
  }
  private async visible(context:BrowserContext){
    const pages=context.pages()
    const page=pages.length===1?pages[0]:await current(context)
    if(!page||page.isClosed()||context!==this.context)throw Error(unreadable)
    return page
  }
  // Only the paired human viewer gets these pixels. This lane stays live
  // while navigation or a feed operation is waiting for the site to load.
  async frame():Promise<BrowserFrame|undefined>{
    if(this.pulling){
      // The viewer can start a pull just before navigation. Its obsolete
      // result belongs to that viewer, not to the newly loaded document.
      const shared=await this.pulling
      if(shared&&this.hasFrame(shared.view))return shared
    }
    this.pulling??=this.pull().finally(()=>{this.pulling=undefined})
    return this.pulling
  }
  private async pull(){
    const context=this.context
    if(!context||!this.connected||!this.headless)return
    try{
      const page=await this.visible(context)
      if(!this.display?.matches(page)){
        this.display?.stop()
        this.observer.clear()
        const url=new URL(page.url())
        if(url.href!=='about:blank'){
          if(!['http:','https:'].includes(url.protocol)||url.port||url.username||url.password)return
          checkHost(url.hostname)
        }
        if(await page.opener()||context!==this.context||page.isClosed()||page.url()!==url.href)return
        this.display=new BrowserDisplay(page,url.hostname,()=>++this.seq)
      }
      const display=this.display
      const frame=await display.frame()
      // In screenshot fallback mode Chromium sends no visibility events.
      // A tab switch during the capture must invalidate the old view too.
      if(context!==this.context||!display.matches(page))return
      if(context.pages().length>1&&page!==await this.visible(context)){
        display.stop()
        this.observer.clear()
        return
      }
      if(display.matches(page))return frame
    }catch{this.display?.stop()}
  }
  async input(view:string,input:DesktopInput,signal?:AbortSignal):Promise<void>{
    return this.serialize(async()=>{
      try{
        signal?.throwIfAborted()
        const context=this.context,display=this.display
        if(!context||!display||!this.headless||!display.matches(await this.visible(context)))throw Error()
        await display.input(view,input,signal)
      }catch{throw Error('画面已变化或操作未完成，请核对当前页面后重试。')}
    })
  }
  observe(view:string,target?:string,signal?:AbortSignal,visited?:Visit,external?:ExternalRead):Promise<DesktopObservation>{
    return this.inspectScreen(view,{target,visited,external},signal)
  }
  retainDocument(view:string){
    return this.display?.retain(view)
  }
  hasFrame(view:string){
    return !!this.display?.hasFrame(view)
  }
  private async bound(view:string,signal:AbortSignal,retained=false){
    signal.throwIfAborted()
    const context=this.context
    const valid=()=>this.hasFrame(view)||retained&&this.display?.holds(view)
    if(!context||!this.headless||!valid())throw Error(unreadable)
    const page=await this.visible(context)
    if(!this.display?.matches(page)||!valid())throw Error(unreadable)
    return page
  }
  // Raw addresses remain internal to the operation. The model receives the
  // public origin and the observer's filtered text, never search parameters.
  position(view:string,signal:AbortSignal){
    return this.serialize(async()=>{
      const page=await this.bound(view,signal)
      const url=address(publicAddress(page.url()))
      if(privatePage.test(decodeURIComponent(url.href)))throw Error(unreadable)
      return url.href
    })
  }
  travel(view:string,from:string,choice:{back:string}|{search:string},signal:AbortSignal){
    return this.serialize(async()=>{
      const page=await this.bound(view,signal)
      const target='back' in choice?choice.back:
        await inspect(page,'('+siteSearch.toString()+')('+JSON.stringify(choice.search)+','+
          JSON.stringify(publicSearchTarget(from,choice.search))+')')
      if(!target)throw new SearchUnavailable('当前页没有可确认的公开站内搜索框，未提交搜索词。')
      const valid=async()=>page===await this.bound(view,signal)&&!await inspect(page,'('+visibleGate.toString()+')()')
      await this.observer.travel(page,from,target,valid,signal)
    })
  }
  // Do not keep the browser lock while the human is in control. Pin the
  // original tab and destination, but allow a reload after verification.
  checkpoint(signal:AbortSignal,view?:string){
    return this.serialize(async()=>{
      signal.throwIfAborted()
      const context=this.context
      if(!context||!this.connected||!this.headless)return
      const page=await this.visible(context),url=page.url()
      if(view&&(!(this.hasFrame(view)||this.display?.holds(view))||!this.display?.matches(page)))throw Error('当前网页已经变化，请重新核对。')
      const gateOnPage=async()=>inspect(page,'('+visibleGate.toString()+')()') as Promise<ReturnType<typeof visibleGate>>
      const gate=await gateOnPage()
      if(!gate)return
      return {gate,cleared:(currentView:string)=>this.serialize(async()=>{
        const same=()=>!signal.aborted&&context===this.context&&!page.isClosed()&&page.url()===url&&
          this.display?.matches(page)&&this.hasFrame(currentView)
        return !!(same()&&page===await this.visible(context)&&!await gateOnPage()&&same())
      }).catch(()=>false)}
    })
  }
  follow(view:string,ref:string,signal?:AbortSignal,visited?:Visit):Promise<DesktopObservation>{
    return this.inspectScreen(view,{ref,visited},signal)
  }
  destinationFor(view:string,ref:string){
    return this.observer.destinationFor(view,ref)
  }
  visualFrame(view:string,refs:string[],signal:AbortSignal){
    return this.captureFrame(view,[...refs],signal)
  }
  private async captureFrame(view:string,requested:string[]|'local',signal:AbortSignal):Promise<DesktopVisualFrame|undefined>{
    const changed='网页或可见链接已经变化，已停止使用之前的画面。'
    const capture=async(active:AbortSignal)=>{
      try{
        const page=await this.bound(view,active,true)
        const frame=await this.observer.visualCapture(page,view,requested,active)
        if(page!==await this.bound(view,active,true))throw Error()
        active.throwIfAborted()
        return frame
      }catch{active.throwIfAborted();throw Error(changed)}
    }
    let frame=await this.serialize(()=>capture(signal))
    // Let one transient repaint settle before local inference. Never retry a
    // failed identity check, a model request or the verification of a choice.
    if(!frame&&requested==='local'){
      await wait(80,undefined,{signal})
      frame=await this.serialize(()=>capture(signal))
    }
    if(!frame)return
    const signature=hash('sha256',frame.image),targets=JSON.stringify(frame.targets)
    const checked=async(checkSignal:AbortSignal)=>{
      const fresh=await capture(checkSignal)
      if(!fresh||JSON.stringify(fresh.targets)!==targets||hash('sha256',fresh.image)!==signature)throw Error(changed)
      return fresh.targets
    }
    return {...frame,
      recheck:(active=signal)=>this.serialize(async()=>{await checked(active)}),
      // Revalidate inside inspectScreen's lock. Never trust a mutable ref or
      // rectangle returned to the planner, or a previous standalone recheck.
      follow:(ref,active)=>this.inspectScreen(view,{ref},active,async()=>{
        const target=(await checked(active)).find(box=>box.ref===ref)
        if(!target)throw Error(changed)
        return target
      })
    }
  }
  async locate(view:string,goal:string,signal:AbortSignal,check:()=>Promise<void>,bind?:(frame:DesktopVisualFrame)=>void){
    const frame=await this.captureFrame(view,'local',signal)
    if(!frame?.targets.length)throw Error('链接区域已经变化或无法安全定位。')
    await check()
    const target=await locateLink({boxes:frame.targets,jpeg:frame.image},goal,signal)
    await check()
    await frame.recheck()
    return this.serialize(async()=>{
      const page=await this.bound(view,signal,true)
      const original=frame.targets.find(box=>box.ref===target.ref)
      if(!original||!await this.observer.hitLink(page,view,original,target))throw Error('视觉定位后链接已变化，未打开。')
      signal.throwIfAborted()
      bind?.(frame)
      return target.ref
    })
  }
  private inspectScreen(view:string,request:ReadRequest,signal?:AbortSignal,
    visual?:()=>Promise<LinkBox>){
    return this.serialize(async()=>{
      const context=this.context
      if(!context||!this.headless||!view||signal?.aborted)return unseen('stale')
      try{
        const page=await this.visible(context)
        const liveView=async()=>{
          if(signal?.aborted||page.isClosed()||context!==this.context)return
          const frame=await this.frame()
          if(!signal?.aborted&&this.display?.matches(page))return frame?.view
        }
        return await this.observer.run(page,liveView,view,request,signal,await visual?.())
      }catch{return unseen('stale')}
    })
  }
  playback(view:string,signal:AbortSignal):Promise<FeedResult|undefined>{
    return this.serialize(async()=>{
      const page=await this.bound(view,signal)
      const state=await inspect(page,'!('+visibleGate.toString()+')()&&('+playerState.toString()+')()',true)
      if(page!==await this.bound(view,signal))throw Error(unreadable)
      if(state==='playing'||state==='paused'||state==='loading')return {state,changed:false}
    })
  }
  async feed(action:'inspect'|'next'|'previous',signal?:AbortSignal,resume?:()=>Promise<string|undefined>,
    view?:string,generic=false):Promise<FeedResult>{
    let sequence:ReturnType<typeof feedSequence>|undefined,pinned:Page|undefined
    const advance=()=>this.serialize(async():Promise<FeedResult>=>{
      signal?.throwIfAborted()
      const context=this.context
      if(!context||!this.connected)return {state:'wrongPage',changed:false}
      try{
        const page=await current(context)
        if(view&&(!this.hasFrame(view)||!this.display?.matches(page)))return {state:'wrongPage',changed:false}
        // Only a live agent turn can opt into a different site's feed.
        // Direct controls and the original feed route keep their scope.
        let genericOrigin:string|undefined
        if(!page.url().startsWith('https://www.douyin.com/')){
          if(!generic||!view||action==='inspect')return {state:'wrongPage',changed:false}
          const url=address(publicAddress(page.url()))
          if(privatePage.test(decodeURIComponent(url.href)))return {state:'wrongPage',changed:false}
          genericOrigin=url.origin
        }
        if(pinned&&pinned!==page)return {state:'wrongPage',changed:false}
        let result:FeedResult
        if((resume||genericOrigin)&&action!=='inspect'){
          pinned=page
          sequence??=feedSequence(page,action,signal,genericOrigin)
          const step=await sequence.next()
          if(step.done)sequence=undefined
          result=step.value
        }else result=await controlFeed(page,action,signal)
        signal?.throwIfAborted()
        if(page===await current(context))return result
      }catch{signal?.throwIfAborted()}
      return {state:'unavailable',changed:false}
    })
    try{
      const result=await advance()
      // Manual input and checkpoint reads also use serialize. Never wait
      // for the owner inside that critical section.
      if(sequence&&(result.state==='login'||result.state==='verification')&&await resume?.())return await advance()
      return result
    }finally{await sequence?.return({state:'unavailable',changed:false})}
  }
  async open(raw:string,{reuse=false,signal,agent=false}:{reuse?:boolean;signal?:AbortSignal;agent?:boolean}={}):Promise<void>{
    const target=desktopAddress(raw)
    const url=target?address(target).href:'about:blank'
    return this.serialize(async()=>{
      signal?.throwIfAborted()
      const existing=this.connected
      if(!existing){
        await this.context?.close().catch(()=>{})
        signal?.throwIfAborted()
        const context=await start(this.profileDir,this.headless)
        this.context=context
        context.once('close',()=>{
          if(this.context===context){this.display?.stop();this.observer.clear();this.context=undefined}
        })
      }
      const context=this.context!
      signal?.throwIfAborted()
      try{
        this.display?.stop()
        this.observer.clear()
        const page=existing&&reuse?await this.visible(context):
          existing?await context.newPage():context.pages()[0]??await context.newPage()
        signal?.throwIfAborted()
        await page.bringToFront()
        signal?.throwIfAborted()
        if(agent){
          // Agent-selected sites are independent navigations. Reuse the
          // observer's document checks for redirects, without a referrer.
          const allow=(raw:string)=>{
            const checked=address(publicAddress(raw))
            if(!sameDesktopSite(url,checked.href))throw Error(invalid)
            return checked
          }
          if(!await navigateObserved(page,url,async()=>true,allow,signal))throw Error(unreadable)
        }else if(url!==page.url()||existing&&reuse)await navigate(page,url,signal)
      }catch{
        signal?.throwIfAborted()
        throw Error('网页无法打开，请确认窗口仍然开启、地址可公开访问且不是下载链接。')
      }
    })
  }
  async read():Promise<{title:string;url:string;text:string}>{
    if(!this.context||!this.connected)throw Error('请先打开专属浏览器。')
    try{
      return await Promise.race([snapshot(this.context),wait(5000,null,{ref:false}).then(()=>{throw Error(unreadable)})])
    }catch{throw Error(unreadable)}
  }
  async close():Promise<void>{
    return this.serialize(async()=>{
      this.observer.clear()
      this.display?.stop()
      await this.context?.close()
      this.context=undefined
    })
  }
}
