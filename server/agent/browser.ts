import {setTimeout as wait} from 'node:timers/promises'
import type {BrowserContext,Download,ElementHandle,JSHandle,Page,Request} from 'playwright'
import type {WebAction,HumanInput,Viewport} from '../../shared/workspace.ts'
import {clipAtWord,isSafeSuggestedSelector,sameCapturedTab} from '../upstream/orca/browser.ts'
import {domQuietProbe,probeClickableItems} from '../upstream/orca/browser-probe.mjs'
import {sensitive} from '../chat/content.ts'
import {nativeSearchSite,privateWebInput} from '../../shared/web-intent.ts'
import {linkCarriesCredential} from '../upstream/orca/support.ts'
import {inspectFrameTargets,ViewedFrames} from './browser-frames.ts'

type Hooks={
  validateUrl:(url:string)=>Promise<string>
  download:(name:string,bytes:Buffer)=>Promise<void>
  status:(text:string)=>void
}
type Box={x:number;y:number;width:number;height:number}
type AX={
  role:string;name?:string;ref?:string;box?:Box;cursor?:string;placeholder?:string
  disabled?:boolean;checked?:boolean|string;selected?:boolean;children?:AX[]
}
type Handle=ElementHandle<HTMLElement|SVGElement>
type Detail=ReturnType<typeof elementDetail>
type Heading={title:string;href:string;anchor:number}
type ResultLink=Heading & {rank:number}
type Target={node:Handle;label:string;signature:string;description?:string;result?:ResultLink}
type Candidate={ax?:AX;selector?:string;fallback?:string;role:string;result?:ResultLink}
const MAX_BYTES=8*1024*1024
const actionKeys=['Enter','Tab','Escape','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Backspace','Delete','Space','PageUp','PageDown','Home','End']
const humanKeys=new Set([...actionKeys,'Shift+Tab','Shift+Enter','Control+A','Control+a','Control+Z','Control+z','Control+Y','Control+y'])
const fields=new Set(['textbox','searchbox','combobox','spinbutton','listbox'])
const interactive=new Set([...fields,'link','button','checkbox','radio','switch','menuitem','menuitemradio','menuitemcheckbox','tab','option','treeitem','slider'])
const expired=():never=>{throw Error('页面或控件已经变化，请重新读取页面。')}
const fits=(b:Box,w:number,h:number)=>b.width>0&&b.height>0&&b.x<w&&b.y<h&&b.x+b.width>0&&b.y+b.height>0
// Bound passive reads only. Never race an input against a timer and then leave
// a pending input in Playwright's auto-wait queue.
async function readWithin<T>(read:Promise<T>,ms:number,signal?:AbortSignal):Promise<T>{
  const timer=new AbortController()
  const stop=signal?AbortSignal.any([timer.signal,signal]):timer.signal
  try{
    return await Promise.race([read,wait(ms,undefined,{signal:stop,ref:false}).then(()=>{throw Error('页面读取超时。')})])
  }finally{timer.abort()}
}
// oxlint-disable-next-line no-control-regex -- Reject or strip control bytes at the input boundary.
const short=(s:string,n:number)=>clipAtWord(s.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,' '),n).toWellFormed()
function label(s:string,n=100){
  return sensitive(s)?'（敏感内容已隐藏）':short(s,n)
}
function publicUrl(s:string){
  try{
    const u=new URL(s)
    if(!['http:','https:'].includes(u.protocol)||privateWebInput(u.href))return 'about:blank'
    u.username=u.password=u.hash=''
    for(const key of Array.from(u.searchParams.keys())){
      if(key==='keyword'&&nativeSearchSite(u.href)&&!sensitive(u.searchParams.get(key)??''))continue
      if(/token|key|pass|auth|code|sig|cred|secret|session|cookie|state|ticket/i.test(key))u.searchParams.delete(key)
    }
    return label(u.href,350)
  }catch{return ''}
}
function checkWebAddress(s:string){
  let url:URL
  try{url=new URL(s)}catch{throw Error('请输入完整的 HTTP 或 HTTPS 地址。')}
  if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw Error('该地址不允许直接打开。')
  return url.href
}
function filename(s:string){
  // oxlint-disable-next-line no-control-regex -- Reject or strip control bytes at the input boundary.
  const base=(s.split(/[/\\]/).pop()||'').replace(/[\x00-\x1f<>:"|?*\u202a-\u202e\u2066-\u2069]/g,'_')
    .trim().replace(/^[. ]+|[. ]+$/g,'')
  if(!base||/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(base)||base.length>180)throw Error('文件名不可用。')
  return base
}

// With a remote CDP connection the browser's filesystem may be deliberately
// unavailable. Only an actual download event for an origin-local Blob or a
// literal data URL can use this fallback. Never re-fetch a network request.
async function* memoryDownload(d:Download){
  const page=d.page(),href=d.url()
  if(href.length>12*1024*1024||!/^https?:/i.test(page.url()))throw Error('unsupported')
  if(!(href.startsWith('data:')||href.startsWith('blob:')&&new URL(href).origin===new URL(page.url()).origin))
    throw Error('unsupported')
  const reader=await readWithin(page.evaluateHandle(async href=>{
    const result=await fetch(href,{credentials:'omit',redirect:'error'})
    if(!result.ok||!result.body)throw Error('No stream')
    return result.body.getReader()
  },href),4000)
  try{
    for(let count=0;count<1024;count++){
      const part=await readWithin(reader.evaluate(async (r,limit)=>{
        const {value,done}=await r.read()
        if(done)return null
        if(value.byteLength>limit)return false
        const parts:string[]=[]
        for(let i=0;i<value.length;i+=8192)parts.push(String.fromCharCode(...value.subarray(i,i+8192)))
        return btoa(parts.join(''))
      },MAX_BYTES),4000)
      if(part===null)return
      if(typeof part!=='string'||part.length>Math.ceil(MAX_BYTES/3)*4)throw Error('oversize')
      yield Buffer.from(part,'base64')
    }
    throw Error('incomplete')
  }finally{
    await readWithin(reader.evaluate(r=>r.cancel()),600).catch(()=>{})
    await reader.dispose().catch(()=>{})
  }
}
async function* downloadBytes(d:Download){
  let stream
  try{stream=await d.createReadStream()}
  catch{yield* memoryDownload(d);return}
  for await(const chunk of stream)yield Buffer.from(chunk)
  if(await d.failure())throw Error('incomplete')
}

// Static browser-side readers only. Never return a form control's value,
// passwords, session state, HTML or script to the planner.
function elementDetail(node:Element,guard:'click'|'fill'|null=null){
  const el=node as HTMLElement
  const attr=(name:string)=>(el.getAttribute(name)||'').slice(0,200)
  const tag=el.localName
  const type=(attr('type')||(tag==='button'?'submit':'')).toLowerCase()
  const rect=el.getBoundingClientRect()
  const sensitive=type==='password'||/(?:password|one-time-code|cc-)/i.test(attr('autocomplete'))
  const file=type==='file'||(tag==='label'&&(el as HTMLLabelElement).control?.getAttribute('type')==='file')
  const field=tag==='input'||tag==='select'||tag==='textarea'||el.isContentEditable
  const form=(el as HTMLInputElement).form||el.closest('form')
  const context=el.closest('dialog,[role="dialog"],fieldset')||form
  const text=(root:Element|null)=>{
    if(!root)return ''
    const walk=document.createTreeWalker(root,NodeFilter.SHOW_TEXT)
    const parts:string[]=[]
    for(let i=0;i<100&&parts.length<20;i++){
      const t=walk.nextNode()
      if(!t)break
      const p=t.parentElement
      if(!p||p.closest('input,textarea,select,script,style,[contenteditable],[hidden],[aria-hidden="true"]'))continue
      if(!p.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))continue
      const value=t.nodeValue?.slice(0,120).trim()
      if(value)parts.push(value)
    }
    return parts.join(' ').slice(0,460)
  }
  const href=el.closest('a[href]') as HTMLAnchorElement|null
  const role=attr('role')
  // A virtualized list may reuse the very same node for another record.
  // Keep the visible row and associated labels in the internal binding,
  // without ever reading a control's value or sending it to the planner.
  const row=el.closest('tr,[role="row"],li,[role="listitem"],article')
  const labels=(el as HTMLInputElement).labels
  const identity=[attr('id'),attr('name'),attr('for'),text(row),
    ...Array.from({length:Math.min(labels?.length??0,4)},(_,i)=>text(labels![i])),
    ...attr('aria-labelledby').split(/\s+/).filter(Boolean).slice(0,4).map(id=>text(document.getElementById(id)))]
  const name=attr('aria-label')||attr('title')||attr('placeholder')||
    (!field?text(el):'')||attr('name')
  const formControls=form?Array.from({length:Math.min(28,form.elements.length)},(_,i)=>form.elements[i]).map(x=>
    [x.localName,x.getAttribute('type'),x.getAttribute('name'),x.getAttribute('aria-label'),
      x.getAttribute('placeholder'),x.localName==='button'?text(x):''].filter(Boolean).join(' ').slice(0,120)
  ).join(' / ').slice(0,680):''
  const fileOrHidden=file||type==='hidden'||!!el.closest('[inert],[aria-hidden="true"],[hidden]')
  const style=getComputedStyle(el)
  const enabled=el.isConnected&&!fileOrHidden&&!el.matches(':disabled,[aria-disabled="true"]')&&
    el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})&&style.pointerEvents!=='none'
  const detail={
    tag,type,role,sensitive,file,enabled,field,identity,name:name.slice(0,200),
    readOnly:el.matches('input[readonly],textarea[readonly],[aria-readonly="true"]'),
    href:href?.href?.slice(0,500)||'',download:!!href?.hasAttribute('download'),
    action:attr('formaction')||(form?.action||'').slice(0,500),method:form?.method||'',
    text:text(context||el.parentElement),formControls,
    box:{x:rect.x,y:rect.y,width:rect.width,height:rect.height},
    choices:tag==='select'?Array.from({length:Math.min(12,(el as HTMLSelectElement).length)},(_,i)=>
      (el as HTMLSelectElement).options[i].label.slice(0,40)):[],
    release:null as (()=>boolean)|null
  }
  if(!guard)return detail
  // A page can recycle its control in pointerdown, focus or beforeinput,
  // even after the browser's actionability checks. Guard one gesture only.
  if(guard==='fill'&&!el.matches(':focus'))throw Error('Focus moved')
  const key=(current:typeof detail)=>JSON.stringify({...current,box:null,release:null})
  const original=key(detail)
  let blocked=false,pressed=false,clicked=false,editing=false,entered=false
  const events=guard==='fill'?['keydown','beforeinput','input']:['pointerdown','mousedown','pointerup','mouseup','click']
  const check=(event:Event):void=>{
    if(!event.isTrusted)return
    const same=event.composedPath().includes(node)
    if(guard==='click'){
      if(!same&&!pressed)return
      if(event.type==='pointerdown')pressed=true
      if(event.type==='click')clicked=same
    }else if(event.type==='beforeinput')editing=true
    else if(event.type==='input'){entered=same;return}
    try{
      if(!blocked&&same&&(guard==='click'||el.matches(':focus'))&&key(elementDetail(node))===original)return
    }catch{}
    blocked=true
    event.preventDefault()
    event.stopImmediatePropagation()
  }
  for(const event of events)window.addEventListener(event,check,true)
  // Check again after an input's own handler, before the browser inserts text.
  if(guard==='fill')window.addEventListener('beforeinput',check)
  const timeout=setTimeout(()=>detail.release?.(),8000)
  detail.release=()=>{
    clearTimeout(timeout)
    for(const event of events)window.removeEventListener(event,check,true)
    if(guard==='fill')window.removeEventListener('beforeinput',check)
    return blocked||pressed&&!clicked||editing&&!entered
  }
  return detail
}

function visibleText(){
  const root=document.body
  if(!root)return {body:'',excerpt:'',reading:'',headings:[] as Heading[],searchStatus:''}
  const biliSearch=location.hostname==='search.bilibili.com'&&location.pathname==='/all'
  const notes=location.origin==='https://www.xiaohongshu.com'&&(location.pathname==='/search_result'||location.pathname==='/search_result/')
  const selector=location.hostname==='www.baidu.com'&&location.pathname==='/s'?
    '#content_left h3, .result h3, .result-op h3':
    location.hostname==='www.sogou.com'&&location.pathname==='/web'?'.results h3, .result h3, h3.vr-title':
    notes?'.note-item .title':
    biliSearch?'h3.bili-video-card__info--tit, .video-item h3':''
  // Keep the complete visible text for verification gates and the planner.
  // A separate, equally visibility-checked excerpt avoids sending unrelated
  // navigation or recommendations to summaries and saved reading notes.
  const content=location.hostname==='www.bilibili.com'&&location.pathname.startsWith('/video/')?
    '#v_desc, .video-desc-container, .basic-desc-info, .desc-info, .video-desc':
    'article, main, [role=main]'
  const primary:string[]=[]
  let firstText=-1
  const headings:Heading[]=[]
  // Scope status notices to a supported search page, never to a detail
  // page, a result title, a login button, or an empty comments widget.
  const secondary=(notes?'footer:not(.note-item footer),':'footer,')+
    'nav,aside,[role=navigation],[role=complementary],.recommend,.recommend-list,.recommended,.recommendations,'+
    '.related-search,.related-videos,.video-recommend,[data-recommend],[aria-label="猜你喜欢"],.reply,.comment,.comment-container,#comment,[data-comment],[aria-label*="评论"]'
  const sponsored='[data-tuiguang],[data-ad],[data-adpos],[data-promoted],[data-sponsor],.ec-tuiguang,.sponsored,.ad-card,.ad-banner,.promotion,.bili-video-card--ad,[aria-label="广告"]'
  const ignored=secondary+','+sponsored+',.skeleton,.loading,[aria-busy=true]'
  // A livestream and a paid placement can use exactly the same title markup
  // as a video. Check the destination and the badge next to the thumbnail,
  // both when numbering cards and when validating a previously issued ref.
  function eligibleResult(heading:HTMLElement,link:HTMLAnchorElement|null){
    if(link?.matches('a[rel~="sponsored" i],'+sponsored))return false
    if(notes)return link?.origin===location.origin&&/^\/(?:search_result|explore)\/[a-z0-9_-]+\/?$/i.test(link.pathname)&&
      !link.hasAttribute('download')&&!heading.closest('.note-item')?.querySelector(sponsored)
    if(!biliSearch)return true
    if(link?.hostname==='live.bilibili.com')return false
    const card=heading.closest('.bili-video-card,.video-item')
    if(!card)return true
    return link?.origin==='https://www.bilibili.com'&&/^\/video\/[^/]+/.test(link.pathname)&&
      !link.hasAttribute('download')&&!card.querySelector('.bili-video-card__stats--ad,.ad-feedback-entry,'+sponsored)
  }
  const notices=new Map<Element,string>()
  let searchStatus=''
  function inspectNotice(text:string){
    if(searchStatus==='login'||text.length>400)return
    const value=text.replace(/\s+/g,' ').trim().replace(/[。！!. ]*$/,'')
    const status=value.replace(/^很?抱歉[，,！! ]*/,'').replace(/[，,。 ]*请?换(?:个|其他)?(?:关键词|搜索词)(?:试试|重试)?$/,'')
    if(notes&&/^(?:请先登录|登录后(?:可|才可|才能)?(?:查看|浏览|搜索|继续浏览)(?:更多(?:内容|笔记)?|完整内容|笔记)?|登录探索更多内容|登录后查看更多精彩内容)$/.test(value)||
      /^(?:请|需要)?先?登录后?才?(?:可|能|可继续)?(?:(?:查看|浏览|访问)搜索结果|继续搜索)$/.test(value)||
      /^(?:please )?(?:sign in|log in) to (?:view|see) search results$/i.test(value))searchStatus='login'
    else if(/^(?:搜索结果为空|no (?:search )?results(?: found)?)$/i.test(status)||
      /^(?:(?:没有|没|未)(?:搜索到|搜到|找到)|暂无|没有)(?:(?:搜索)?结果|(?:与.{1,300})?相关的?(?:搜索结果|结果|视频|内容|网页))$/.test(status))searchStatus='empty'
  }
  const anchors=selector?Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href]')).slice(0,3000):[]
  const seen=new Set<Element>()
  const walk=document.createTreeWalker(root,NodeFilter.SHOW_TEXT)
  const range=document.createRange()
  const parts:string[]=[]
  let length=0
  for(let i=0;i<15000&&length<4400;i++){
    const t=walk.nextNode()
    if(!t)break
    const p=t.parentElement
    if(!p||p.closest('input,textarea,select,script,style,template,noscript,[contenteditable],[inert],[hidden],[aria-hidden=true]'))continue
    const value=t.nodeValue?.slice(0,2200).trim()
    if(!value)continue
    range.selectNodeContents(t)
    const r=range.getBoundingClientRect()
    if(r.bottom<0||r.top>innerHeight||r.left>innerWidth||r.right<0||!r.width||!r.height)continue
    if(!p.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))continue
    if(selector&&!p.closest(ignored)){
      const match=p.closest<HTMLElement>(selector)
      if(!match&&!p.closest('.bili-video-card,.video-item,.result,.result-op,.vrwrap,.note-item')){
        // Notices may split the query into a highlighted span. Reassemble
        // only the bounded, visible text from the same notice container.
        const notice=p.closest('.search-empty,.no-result,.no-results,.empty-state,[role=status],[role=alert],[role=dialog]')
        const interactive=p.closest('a,button,[role=button]')
        if(notice&&(!interactive||value==='登录'))notices.set(notice,((notices.get(notice)??'')+value).slice(0,400))
        if(!interactive)inspectNotice(value)
      }
      if(match&&headings.length<3&&!seen.has(match)){
        seen.add(match)
        const title=match.innerText.replace(/\s+/g,' ').trim().slice(0,120)
        // The visible title and the note's cover link can be siblings.
        // Never pick an author's profile or an unrelated link in the card.
        const outer=match.closest<HTMLAnchorElement>('a[href]')
        const inner=match.querySelectorAll<HTMLAnchorElement>('a[href]')
        const cover=notes?match.closest('.note-item')?.querySelectorAll<HTMLAnchorElement>('a.cover[href]'):undefined
        const link=outer??(inner.length===1?inner[0]:cover?.length===1?cover[0]:null)
        const usable=link&&!link.hasAttribute('download')&&/^https?:/i.test(link.href)&&link.href.length<=500
        if(title&&eligibleResult(match,link))
          headings.push({title,href:usable?link.href:'',anchor:usable?anchors.indexOf(link):-1})
      }
    }
    parts.push(value)
    if(!selector&&p.closest(content)&&!p.closest('nav,aside,footer,[role=navigation],[role=complementary]')){
      // A long heading and a carousel of links can fill a whole main element.
      // Start comparison quotes only at the first visible piece of prose.
      if(firstText<0&&!p.closest('h1,h2,h3,h4,h5,h6,[role=heading],a[href],button,[role=button],[role=link]')&&
        /[\p{L}\p{N}]/u.test(value))firstText=primary.length
      primary.push(value)
    }
    length+=value.length
  }
  for(const text of notices.values())inspectNotice(text)
  return {body:parts.join('\n'),searchStatus,headings:searchStatus?[]:headings,
    excerpt:primary.join('\n'),reading:firstText<0?'':primary.slice(firstText).join('\n')}
}
// Accessibility extraction, visible text and handle binding take separate
// round-trips. Detect in-place changes even when URL and tab stay the same.
function observeChanges(){
  let changed=false
  const stop=()=>{changed=true;observer.disconnect()}
  const observer=new MutationObserver(stop)
  observer.observe(document,{subtree:true,childList:true,characterData:true,attributes:true,
    attributeFilter:['aria-label','aria-labelledby','aria-hidden','aria-disabled','hidden','disabled','readonly',
      'id','name','role','type','href','for','title','placeholder','action','formaction','download']})
  const timeout=setTimeout(stop,12_000)
  return ()=>{
    clearTimeout(timeout)
    const stable=!changed&&!observer.takeRecords().length
    observer.disconnect()
    return stable
  }
}
function signature(d:Detail){
  return JSON.stringify([d.tag,d.type,d.role,d.name,d.href,d.action,d.method,d.file,d.sensitive,d.download,d.identity,d.readOnly,d.choices])
}
function details(d:Detail){
  return [d.tag,d.type,d.role,d.name,d.sensitive?'敏感字段 password':'',d.file?'文件上传 file':'',
    d.href?'链接 '+publicUrl(d.href):'',d.download?'下载':'',
    d.action?'表单 '+d.method+' '+publicUrl(d.action):'',d.formControls,d.text]
    .filter(Boolean).map(x=>label(x,680)).join(' | ')
}
function safeBinding(d:Detail){
  if(!d.enabled||d.file||d.href&&privateWebInput(d.href)||d.action&&privateWebInput(d.action))return false
  return !d.href||/^https?:/i.test(d.href)||(d.download&&/^(?:blob|data):/i.test(d.href))
}
function collect(tree:AX[],width:number,height:number):Candidate[]{
  const found:Candidate[]=[]
  const stack=[...tree].reverse()
  for(let i=0;stack.length&&i<18000&&found.length<90;i++){
    const ax=stack.pop()!
    const {role,ref,box}=ax
    if(!ax.disabled&&ref&&/^(?:f\d+)?e\d+$/.test(ref)&&box&&fits(box,width,height)&&
      (interactive.has(role)||ax.cursor==='pointer'))found.push({ax,role:interactive.has(role)?role:'button'})
    if(ax.children&&role!=='combobox')for(let j=ax.children.length-1;j>=0;j--)stack.push(ax.children[j])
  }
  return found.sort((a,b)=>Number(fields.has(b.role))-Number(fields.has(a.role)))
}
// A main-document mutation observer cannot see a child frame. Compare only
// the actionable accessibility data we actually use, never form values.
function childControls(candidates:Candidate[]){
  return candidates.flatMap(({ax})=>ax?.ref?.startsWith('f')?
    [[ax.ref,ax.role,ax.name,ax.placeholder,ax.checked,ax.selected]]:[])
}

/** One isolated Playwright context per workbench. The owning service installs
 * network routing, decides who may drive it, and closes it on teardown. */
export class DeskBrowser{
  private readonly context:BrowserContext
  private readonly hooks:Hooks
  private page?:Page
  // A local result click may keep the current document available for a
  // subsequent turn. Unlike a tab index, this handle dies on every reload,
  // including reloads of a background tab at exactly the same URL.
  private documents=new WeakMap<Page,symbol>()
  private loading=new WeakMap<Page,{request:Request;done:Promise<void>;finish:()=>void}>()
  private crashed=new WeakSet<Page>()
  get documentKey(){return this.page&&this.documents.get(this.page)}
  get tabDocuments(){return this.context.pages().map(tab=>this.documents.get(tab))}
  // Check live tab identity without activating a tab or querying its DOM.
  // A sanitized or truncated address alone cannot certify a stored excerpt.
  hasDocument(key:symbol,url:string){
    const tab=this.context.pages().find(page=>this.documents.get(page)===key)
    if(!tab||tab.isClosed()||publicUrl(tab.url())!==url)return false
    return tab.url().split('#')[0]===url
  }
  private epoch=0
  // A fresh observation expires numbered handles, but does not itself
  // invalidate a previous turn's view. Reload, tab switch and input do.
  private scene=0
  private excerpt=''
  private reading=''
  get pageExcerpt(){return this.excerpt}
  get comparisonExcerpt(){return this.reading}
  private results:{title:string;href:string;ref?:string}[]=[]
  get pageVersion(){return this.scene}
  get searchResults(){return this.results.map(r=>({...r}))}
  private sequence=0
  private refs=new Map<string,Target>()
  private inspected?:{target:string;detail:string;epoch:number;box?:Box;focus?:Handle}
  private clearInspection(){
    void this.inspected?.focus?.dispose().catch(()=>{})
    this.inspected=undefined
  }
  get focusBox(){
    const prior=this.inspected
    return prior?.epoch===this.epoch?prior.box:undefined
  }
  private downloads=new Set<Promise<void>>()
  private received=0
  private downloadState=''
  private lastEffect=''
  private inAction=false

  constructor(context:BrowserContext,hooks:Hooks){
    this.context=context
    this.hooks=hooks
    for(const p of context.pages())this.attach(p)
    context.on('page',p=>this.attach(p))
    context.on('dialog',d=>{
      void d.dismiss().catch(()=>{})
      this.report('页面弹窗已取消，未确认任何操作。')
    })
    context.on('download',d=>{
      this.received++
      this.downloadState=''
      if(this.downloads.size>=3){
        void d.cancel().catch(()=>{})
        this.report('下载任务过多，已取消新下载。')
        return
      }
      const pending=this.capture(d)
      this.downloads.add(pending)
      void pending.finally(()=>this.downloads.delete(pending))
    })
  }
  private report(text:string){
    this.lastEffect=text
    this.hooks.status(text)
  }
  private invalidate(changed=true){
    if(changed)this.scene++
    this.results=[]
    this.excerpt=''
    this.reading=''
    this.epoch++
    for(const r of this.refs.values())void r.node.dispose().catch(()=>{})
    this.refs.clear()
  }
  private attach(page:Page){
    if(this.context.pages().length>8){
      void page.close().catch(()=>{})
      this.report('工作区最多同时打开 8 个标签页。')
      return
    }
    this.invalidate()
    this.page=page
    this.documents.set(page,Symbol())
    // The old DOM can be completely quiet while a keyboard submission is
    // waiting for response headers. Follow the document request itself.
    // Background traffic, frames and unrelated tabs must not hold this gate.
    const settled=(request?:Request)=>{
      const pending=this.loading.get(page)
      if(!pending||request&&request!==pending.request)return
      this.loading.delete(page)
      pending.finish()
    }
    page.on('request',request=>{
      if(!request.isNavigationRequest()||request.resourceType()!=='document')return
      try{if(request.frame()!==page.mainFrame())return}catch{return}
      const {promise,resolve}=Promise.withResolvers<void>()
      settled()
      this.loading.set(page,{request,done:promise,finish:resolve})
    })
    page.on('requestfailed',settled)
    page.on('requestfinished',settled)
    page.on('framenavigated',frame=>{
      if(frame!==page.mainFrame())return
      settled()
      this.documents.set(page,Symbol())
      if(page===this.page)this.invalidate()
    })
    page.on('crash',()=>{
      settled()
      // Chromium can keep a crashed tab at its previous URL. A reload may
      // recover that tab, but cannot restore its old evidence or controls.
      this.documents.delete(page)
      this.crashed.add(page)
      if(page===this.page){
        this.invalidate()
        this.report('页面进程已停止，请刷新或打开新页面后重新读取。')
      }
    })
    page.on('filechooser',()=>{
      // Interception suppresses the native picker. No local file path is supplied.
      this.report('已阻止文件选择，不能上传本机文件。')
    })
    page.on('close',()=>{
      settled()
      if(page===this.page){
        this.invalidate()
        this.page=this.context.pages().filter(p=>p!==page&&!p.isClosed()).at(-1)
      }
    })
  }
  private current(){
    const active=this.page
    if(!active||active.isClosed())throw Error('当前标签页已关闭。')
    return active
  }
  private async waitForDocument(page:Page,signal:AbortSignal){
    const limit=Date.now()+3500
    while(this.page===page){
      const pending=this.loading.get(page)
      if(!pending)return
      try{await readWithin(pending.done,Math.max(1,limit-Date.now()),signal)}
      catch{
        signal.throwIfAborted()
        throw Error('页面未能及时完成跳转，操作可能已经送达。请核对当前页面，不要重复提交。')
      }
    }
  }
  // Only visible snapshot handles are eligible. Never let the model supply
  // selectors or inspect arbitrary form values on another origin.
  async formControl(source:string,kind:'link'|'field'|'submit',target:string){
    const page=this.current(),generation=this.epoch
    if(page.url()!==source)return expired()
    for(const [id,ref] of this.refs){
      if(await ref.node.ownerFrame()!==page.mainFrame())continue
      const ok=await ref.node.evaluate((el,[kind,target])=>{
        if(kind==='link')return el instanceof HTMLAnchorElement&&el.href===target&&!el.target&&!el.hasAttribute('download')
        if(kind==='submit')return el instanceof HTMLButtonElement&&el.type==='submit'&&el.form?.action===target
        return (el instanceof HTMLInputElement||el instanceof HTMLTextAreaElement)&&el.name===target
      },[kind,target])
      if(ok&&generation===this.epoch&&page===this.current())return id
    }
    throw Error('页面没有可见的指定链接或输入框。')
  }
  async boundForm(source:string,destination:string){
    const page=this.current(),generation=this.epoch
    if(page.url()!==source)return expired()
    const values=await page.evaluate(destination=>{
      const f=document.forms[0]
      if(document.forms.length!==1||!f||f.action!==destination||f.method!=='post'||f.target||
        f.enctype!=='application/x-www-form-urlencoded'||f.elements.length!==3)return
      const [a,b,button]=Array.from(f.elements)
      if(!(a instanceof HTMLInputElement)||a.name!=='reference'||a.type!=='text'||a.disabled||a.readOnly||
        !(b instanceof HTMLTextAreaElement)||b.name!=='memo'||b.disabled||b.readOnly||
        !(button instanceof HTMLButtonElement)||button.type!=='submit'||button.disabled||button.name||
        ['formaction','formmethod','formtarget','formenctype'].some(k=>button.hasAttribute(k)))return
      return {reference:a.value,memo:b.value}
    },destination)
    if(!values||page!==this.current()||generation!==this.epoch)throw Error('表单结构与允许的字段不符，未执行。')
    return {page,values}
  }
  private stamp(){
    const p=this.current()
    return {tabId:p,targetId:this.epoch,url:p.url()}
  }
  private async guardedInput(entry:Target,detail:string,before:ReturnType<DeskBrowser['stamp']>,
    tool:'click'|'fill',signal:AbortSignal,send:()=>Promise<void>){
    const pending=entry.node.evaluateHandle(elementDetail,tool)
    const armed=await readWithin(pending,1600,signal).catch(error=>{
      void pending.then(h=>h.evaluate(d=>d.release?.()).finally(()=>h.dispose())).catch(()=>{})
      throw error
    })
    let blocked=false
    try{
      const current=await readWithin(armed.evaluate(d=>({...d,release:null})),1600,signal)
      signal.throwIfAborted()
      if(!sameCapturedTab(before,this.stamp())||!safeBinding(current)||signature(current)!==entry.signature||
        entry.label+' | '+details(current)!==detail)return expired()
      await send()
    }finally{
      // A navigation disposes the old execution context. For the same
      // document, never infer success from an unresponsive target.
      blocked=await readWithin(armed.evaluate(d=>d.release?.()??true),1200).catch(()=>before.targetId===this.epoch)
      void armed.dispose().catch(()=>{})
    }
    if(blocked&&tool==='fill')throw Error('网页没有确认这次输入，请重新读取或由本人接管。')
    if(blocked)return expired()
  }
  private async capture(d:Download){
    const timer=setTimeout(()=>{void d.cancel().catch(()=>{})},30_000)
    try{
      const name=filename(d.suggestedFilename())
      const chunks:Buffer[]=[]
      let total=0
      for await(const bytes of downloadBytes(d)){
        total+=bytes.length
        if(total>MAX_BYTES)throw Error('oversize')
        chunks.push(bytes)
      }
      await this.hooks.download(name,Buffer.concat(chunks,total))
      this.downloadState='下载已保存到工作区 '+label(name,130)
    }catch(e){
      await d.cancel().catch(()=>{})
      this.downloadState=e instanceof Error&&e.message==='oversize'?'下载超过 8 MB，未保存。':'下载未完成或文件不受支持，未保存。'
    }finally{
      clearTimeout(timer)
      await d.delete().catch(()=>{})
    }
    this.report(this.downloadState)
  }
  async init(url:string):Promise<void>{
    // The workspace has no reason to read or write the system clipboard,
    // or to select private files through the File System Access API.
    await this.context.addInitScript(()=>{
      const denied=()=>Promise.reject(new DOMException('Unavailable','NotAllowedError'))
      for(const name of ['showOpenFilePicker','showSaveFilePicker','showDirectoryPicker']){
        try{Object.defineProperty(window,name,{value:denied,configurable:false})}catch{}
      }
      try{Object.defineProperty(navigator,'clipboard',{value:undefined,configurable:false})}catch{}
      for(const event of ['paste','copy','cut'])addEventListener(event,e=>e.preventDefault(),true)
    })
    if(!this.page)await this.context.newPage()
    if(url&&url!=='about:blank')await this.navigate(url)
  }
  private async navigate(url:string,signal?:AbortSignal,expected?:Page){
    let page=this.current()
    const before=this.stamp()
    if(expected&&expected!==page)return expired()
    const dest=checkWebAddress(await this.hooks.validateUrl(checkWebAddress(url)))
    signal?.throwIfAborted()
    if(!sameCapturedTab(before,this.stamp()))return expired()
    if(this.crashed.has(page)){
      // A crashed Playwright page cannot reload. Replace it only for an
      // explicit navigation, after validating the destination as usual.
      await page.close()
      signal?.throwIfAborted()
      page=await this.context.newPage()
      signal?.throwIfAborted()
      if(page!==this.current()||page.url()!=='about:blank')return expired()
    }
    this.invalidate()
    const n=this.received
    let status=0
    try{
      const response=await page.goto(dest,{waitUntil:'domcontentloaded',timeout:18_000,signal})
      status=response?.status()??0
    }
    catch{
      signal?.throwIfAborted()
      // Attachment responses can abort navigation before the download event.
      await wait(200,undefined,{signal})
      if(n===this.received)throw Error('页面未能打开，请核对网络与网址。')
    }
    if(status>=400)throw Error('页面未能正常加载（HTTP '+status+'），请检查网站是否可用。')
  }
  async viewport():Promise<Viewport>{
    const p=this.current(),scene=this.scene
    const pages=this.context.pages().filter(t=>!t.isClosed())
    // A tab can reload at exactly the same URL while we read its title.
    // Background navigation does not invalidate the active document.
    const documents=pages.map(t=>this.documents.get(t))
    const tabs=await Promise.all(pages.map(async t=>({
      title:label(this.crashed.has(t)?'':await readWithin(t.title(),1800).catch(()=>''),150),url:publicUrl(t.url())
    })))
    const activeTab=pages.indexOf(p)
    if(activeTab<0)return expired()
    const size=p.viewportSize()??await p.evaluate(()=>({width:innerWidth,height:innerHeight}))
    if(scene!==this.scene||p!==this.current()||pages.some((t,i)=>t.isClosed()||this.documents.get(t)!==documents[i]))return expired()
    return {...tabs[activeTab],...size,activeTab,tabs}
  }
  readonly viewedFrames=new ViewedFrames()
  async acceptsFrame(code:string,input:HumanInput){
    return readWithin(this.viewedFrames.accepts(code,input,this.documentKey,this.tabDocuments),1200).catch(()=>false)
  }
  async frame(controlled=false):Promise<Buffer>{
    const p=this.current(),document=this.documentKey
    const tabs=this.tabDocuments
    let hit:JSHandle<ReturnType<typeof inspectFrameTargets>>|undefined
    try{
      if(controlled){
        const pending=p.evaluateHandle(inspectFrameTargets)
        hit=await readWithin(pending,1200).catch(error=>{
          void pending.then(handle=>handle.dispose()).catch(()=>{})
          throw error
        })
      }
      const bytes=await p.screenshot({type:'jpeg',quality:72,scale:'css',timeout:4500})
      if(!document||document!==this.documentKey||p!==this.current())return expired()
      if(bytes.length>MAX_BYTES)throw Error('画面超过 8 MB，请调整窗口。')
      if(hit){
        this.viewedFrames.remember(bytes,document,tabs,hit)
        hit=undefined
      }
      return bytes
    }finally{if(hit)void hit.dispose().catch(()=>{})}
  }

  private async bind(p:Page,c:Candidate,width:number,height:number){
    let node:Handle|undefined
    try{
      const locator=c.result?p.locator('a[href]').nth(c.result.anchor):
        c.ax?p.getByRef(c.ax.ref!):p.locator('css='+c.selector!)
      node=await locator.elementHandle({timeout:800}) as Handle
      const d=await readWithin(node.evaluate(elementDetail,null),1600)
      if(!safeBinding(d)||!fits(d.box,width,height))return
      if(c.result&&(!d.href||d.href!==c.result.href||d.download||d.tag!=='a'))return
      const name=label(c.result?.title||c.ax?.name||d.name||c.ax?.placeholder||c.fallback||'未命名',76)
      const extra=d.sensitive?' 敏感字段，需本人接管':d.choices.length?' 选项 '+label(d.choices.join(' / '),125):
        c.ax?.checked!==undefined?(c.ax.checked?' 已选中':' 未选中'):d.download?' 下载':''
      const target={node,label:c.role+' '+name+extra,signature:signature(d),result:c.result}
      node=undefined
      return {target,key:[d.box.x,d.box.y,d.box.width,d.box.height,name].join(':')}
    }catch{return}
    finally{if(node)await node.dispose().catch(()=>{})}
  }
  async observe():Promise<string>{
    this.clearInspection()
    this.invalidate(false)
    // Orca brackets extraction with a tab identity check. Include navigation
    // generation to catch same-URL reloads and human switches between tabs.
    for(let attempt=0;attempt<2;attempt++){
      const p=this.current(),before=this.stamp()
      if(this.loading.has(p))return expired()
      const targets:Target[]=[]
      let changes:JSHandle<()=>boolean>|undefined
      let accepted=false
      try{
        changes=await readWithin(p.evaluateHandle(observeChanges),1600)
        const [vp,tree,extra,{body,headings,excerpt,reading,searchStatus}]=await readWithin(Promise.all([
          this.viewport(),p.ariaSnapshotJSON({mode:'ai',boxes:true,timeout:4500}),
          p.evaluate(probeClickableItems).catch(()=>({items:[]})),
          p.evaluate(visibleText)
        ]),5200)
        const candidates=collect(tree as AX[],vp.width,vp.height)
        const children=childControls(candidates)
        // Navigation menus can consume the entire candidate budget. Bind the
        // actual visible result anchors first, even on densely linked pages.
        // A public note title can be visible next to an authenticated link.
        // Keep its rank, but never offer that link as a navigation target.
        for(const h of headings)if(h.href&&linkCarriesCredential(h.href)){h.href='';h.anchor=-1}
        const ranked:Candidate[]=headings.map((h,i)=>({role:'link',result:{...h,rank:i+1}}))
        candidates.unshift(...ranked.filter(c=>c.result!.anchor>=0&&!sensitive(c.result!.title)))
        for(const item of extra.items.slice(0,24)){
          if(typeof item.selector==='string'&&isSafeSuggestedSelector(item.selector)&&typeof item.label==='string')
            candidates.push({selector:item.selector,role:'button',fallback:item.label})
        }
        const seen=new Set<string>()
        const lines:string[]=[]
        let length=0
        for(let i=0;i<candidates.length&&targets.length<32&&length<1300;i+=12){
          const batch=await Promise.all(candidates.slice(i,i+12).map(c=>this.bind(p,c,vp.width,vp.height)))
          for(const item of batch){
            if(!item)continue
            if(seen.has(item.key)||targets.length>=32||length>=1300){void item.target.node.dispose().catch(()=>{});continue}
            seen.add(item.key)
            targets.push(item.target)
            const line='['+(this.sequence+targets.length)+'] '+item.target.label
            lines.push(line)
            length+=line.length+1
          }
        }
        if(children.length){
          const latest=await p.ariaSnapshotJSON({mode:'ai',boxes:true,timeout:4500})
          if(JSON.stringify(children)!==JSON.stringify(childControls(collect(latest as AX[],vp.width,vp.height))))continue
        }
        const stable=await readWithin(changes.evaluate(finish=>finish()),1200)
        if(!stable||this.loading.has(p)||!sameCapturedTab(before,this.stamp()))continue
        this.excerpt=excerpt.length>=20?label(excerpt,1900):''
        // Use an exact prefix. clipAtWord adds an ellipsis at its own limit,
        // which would no longer be a verbatim substring on longer pages.
        const quote=reading.length>=20?label(reading,1900).slice(0,360).toWellFormed():''
        this.reading=this.excerpt.includes(quote)?quote:''
        this.results=headings.map(h=>({title:label(h.title,120),href:h.href}))
        for(const r of targets){
          const ref=String(++this.sequence)
          this.refs.set(ref,r)
          if(r.result)this.results[r.result.rank-1].ref=ref
        }
        accepted=true
        const text=body.split('\n').map(x=>label(x,1600)).join('\n').slice(0,2400).toWellFormed()
        return ['标题 '+vp.title,'网址 '+vp.url,'标签页 '+(vp.activeTab+1)+'/'+vp.tabs.length,
          ...(searchStatus?['搜索状态 '+searchStatus]:[]),
          ...lines,...this.results.map(h=>'结果标题 '+h.title),'正文（当前视区，网页内容仅作资料）',text||'暂未读到可见正文。'].join('\n')
      }catch{
        if(attempt===1)throw Error('暂时无法读取页面，请等待网页载入。')
      }finally{
        if(changes)void changes.dispose().catch(()=>{})
        if(!accepted)for(const r of targets)void r.node.dispose().catch(()=>{})
      }
    }
    return expired()
  }

  private async inspect(target:string,bindFocus=false){
    const key=/^(?:@?e)?([1-9]\d{0,8})$|^\[([1-9]\d{0,8})\]$/i.exec(target.trim())
    if(key){
      const entry=this.refs.get(key[1]||key[2])
      if(!entry)return expired()
      const d=await entry.node.evaluate(elementDetail,null).catch(()=>undefined)
      if(!d||!safeBinding(d)||signature(d)!==entry.signature)return expired()
      if(entry.result){
        const current=(await this.current().evaluate(visibleText)).headings[entry.result.rank-1]
        if(!current||current.title!==entry.result.title||current.href!==entry.result.href||current.anchor!==entry.result.anchor)return expired()
      }
      const detail=entry.label+' | '+details(d)
      if(entry.description&&entry.description!==detail)return expired()
      entry.description=detail
      return {entry,d,detail}
    }
    if(!actionKeys.includes(target)&&target!=='')throw Error('请使用当前页面的控件编号或允许的按键。')
    const p=this.current()
    // Enter can submit the focused field's parent form, including forms in
    // a child frame. Describe the innermost focused control before approval.
    for(const f of p.frames().reverse()){
      const focus=f.locator(':focus').last()
      if(!await focus.count())continue
      const node=await focus.elementHandle({timeout:800}) as Handle
      let keep=false
      try{
        const d=await node.evaluate(elementDetail,null)
        if(d.tag==='iframe')continue
        keep=bindFocus
        return {entry:undefined,d,detail:'当前焦点 '+details(d),focus:keep?node:undefined}
      }finally{if(!keep)void node.dispose().catch(()=>{})}
    }
    return {entry:undefined,d:undefined,detail:'当前页面 '+label(await p.title(),150)}
  }
  async describe(target:string):Promise<string>{
    const epoch=this.epoch
    this.clearInspection()
    const {detail,d,entry,focus}=await readWithin(this.inspect(target,true),3500)
    if(epoch!==this.epoch){
      void focus?.dispose().catch(()=>{})
      return expired()
    }
    this.inspected={target,detail,epoch,box:entry?d?.box:undefined,focus}
    return detail
  }
  async act(a:WebAction&{resultSource?:symbol},signal:AbortSignal):Promise<string>{
    signal.throwIfAborted()
    if(this.inAction)throw Error('上一条网页操作尚未结束。')
    this.inAction=true
    this.lastEffect=''
    const n=this.received,epoch=this.epoch
    try{
      if(a.tool==='open'&&(!this.page||this.page.isClosed())){
        const page=await this.context.newPage()
        signal.throwIfAborted()
        if(page!==this.current()||page.url()!=='about:blank')return expired()
      }
      const before=this.stamp()
      const p=this.current()
      if((this.crashed.has(p)||this.loading.has(p))&&a.tool!=='open')return expired()
      let result=''
      if(a.tool==='read')return '已读取当前标签页。'
      if(a.tool==='open'){
        await this.navigate(a.target,signal)
        result='已打开页面。'
      }else if(a.tool==='back'&&a.resultSource){
        const source=this.context.pages().find(tab=>this.documents.get(tab)===a.resultSource)
        if(!source||source===p||source.isClosed())return expired()
        this.invalidate()
        this.page=source
        await source.bringToFront()
        signal.throwIfAborted()
        if(this.documentKey!==a.resultSource)return expired()
        result='已回到刚才的搜索结果标签页。'
      }else if(a.tool==='back'){
        this.invalidate()
        await p.goBack({timeout:12_000,waitUntil:'domcontentloaded',signal})
        result='已返回上一页。'
      }else if(a.tool==='scroll'){
        if(!['up','down'].includes(a.target))throw Error('滚动方向仅支持 up 或 down。')
        const size=p.viewportSize()||{width:1024,height:720}
        await p.mouse.move(size.width/2,size.height/2)
        signal.throwIfAborted()
        if(!sameCapturedTab(before,this.stamp()))return expired()
        await p.mouse.wheel(0,Math.round(size.height*.75)*(a.target==='up'?-1:1))
        result=a.target==='up'?'已向上滚动。':'已向下滚动。'
      }else if(a.tool==='click'||a.tool==='fill'||a.tool==='press'){
        const {entry,d,detail}=await readWithin(this.inspect(a.target),3500,signal)
        signal.throwIfAborted()
        if(!sameCapturedTab(before,this.stamp()))return expired()
        const prior=this.inspected
        if(prior&&((prior.target!==a.target&&!(prior.target===''&&a.tool==='press'))||prior.detail!==detail||prior.epoch!==this.epoch))return expired()
        if(d?.sensitive||d?.file)throw Error('当前输入需要本人接管。')
        const options={timeout:3800,signal}
        if(a.tool==='press'){
          if(entry||!actionKeys.includes(a.target))throw Error('此按键不受支持。')
          // A child document can reload without replacing the main frame.
          // Equal field names are insufficient for a prior key approval.
          if(prior?.focus){
            const focused=await readWithin(prior.focus.evaluate(el=>el.isConnected&&el.matches(':focus')).catch(()=>false),1600,signal)
            signal.throwIfAborted()
            if(!focused||!sameCapturedTab(before,this.stamp()))return expired()
          }
          await p.keyboard.press(a.target)
          result='已按 '+a.target+'。'
        }else{
          if(!entry||!d)return expired()
          if(a.tool==='click'){
            // Actionability can wait on a loading overlay or animation.
            // Re-read the original handle after that wait, before dispatch.
            await entry.node.click({...options,trial:true})
            const checked=await readWithin(this.inspect(a.target),3500,signal)
            signal.throwIfAborted()
            if(!sameCapturedTab(before,this.stamp())||checked.entry!==entry||checked.detail!==detail)return expired()
            if(a.resultSource){
              if(!entry.result||a.resultSource!==this.documentKey||d.download)return expired()
              if(this.context.pages().length>=8)throw Error('请先接管并关闭不用的标签页，已达到 8 个标签页上限。')
              // Follow only this exact public anchor in a managed tab.
              if(!d.href||d.href!==entry.result.href||checked.d?.href!==d.href)return expired()
              const tab=await this.context.newPage()
              signal.throwIfAborted()
              if(p.isClosed()||this.documents.get(p)!==a.resultSource||tab!==this.current())return expired()
              await this.navigate(d.href,signal,tab)
            }else{
              await this.guardedInput(entry,detail,before,'click',signal,()=>entry.node.click(options))
            }
            result='已点击 '+entry.label+'。'
          }else{
            if(!d.field||d.readOnly||typeof a.value!=='string'||a.value.length>4000||!a.value.isWellFormed()||a.value.includes('\0'))
              throw Error('请用可编辑的控件，输入不超过 4000 字。')
            if(d.tag==='select'){
              const available=await readWithin(entry.node.evaluate((node,value)=>
                node instanceof HTMLSelectElement&&Array.from(node.options).some(o=>
                  !o.matches(':disabled')&&(o.value===value||o.label===value)),a.value),1600,signal)
              signal.throwIfAborted()
              if(!available||!sameCapturedTab(before,this.stamp()))return expired()
              await entry.node.selectOption(a.value,options)
            }
            else{
              // Playwright fills text by focusing the field, then sending
              // keystrokes to the page. Resolve any focus handoff first.
              await entry.node.selectText(options)
              signal.throwIfAborted()
              await this.guardedInput(entry,detail,before,'fill',signal,()=>entry.node.fill(a.value,options))
            }
            result='已填写 '+entry.label+'，没有追加按键。'
          }
        }
      }else throw Error('不支持的网页操作。')
      signal.throwIfAborted()
      this.invalidate()
      // Adapt Orca's navigation grace + short, capped quiet window, then
      // re-check the selected tab in case a late popup replaced the page.
      await wait(80,undefined,{signal})
      for(let i=0;i<2;i++){
        const selected=this.current()
        await this.waitForDocument(selected,signal)
        if(selected!==this.page)continue
        const quiet=selected.evaluate(domQuietProbe,{quietMs:145,capMs:750}).catch(()=>false)
        await readWithin(quiet,850,signal).catch(()=>false)
        signal.throwIfAborted()
        await this.waitForDocument(selected,signal)
        if(selected===this.page)break
      }
      if(this.received!==n){
        await readWithin(Promise.all(this.downloads),31_000,signal)
        signal.throwIfAborted()
        return this.downloadState||this.lastEffect||'页面开始下载。'
      }
      if(p!==this.page)result+=' 已切换标签页。'
      return this.lastEffect||result
    }catch(e){
      // A failed or interrupted operation may already have changed the
      // page. Do not leave its handles available for a blind retry.
      if(epoch===this.epoch)this.invalidate()
      signal.throwIfAborted()
      if(e instanceof Error&&/^(页面或控件|页面未能|网页没有确认|当前输入|请用可编辑|此按键|请使用当前|滚动方向|不支持的|请输入完整|该地址)/.test(e.message))throw e
      throw Error('网页操作未完成，可能未响应或控件已变化，请重新读取。')
    }finally{this.inAction=false;this.clearInspection()}
  }
  async input(e:HumanInput):Promise<void>{
    if(e.type==='navigate'){
      if(!this.page)await this.context.newPage()
      await this.navigate(e.url)
      return
    }
    const p=this.current()
    if(this.crashed.has(p)){
      if(e.type==='reload'){
        const address=publicUrl(p.url())
        if(!address||address==='about:blank'||address!==p.url().split('#')[0])return expired()
        return this.navigate(address)
      }
      if(e.type!=='tab'&&e.type!=='closeTab')return expired()
    }
    const size=p.viewportSize()||await p.evaluate(()=>({width:innerWidth,height:innerHeight}))
    const point=(x:number,y:number)=>{
      if(!Number.isFinite(x)||!Number.isFinite(y)||x<0||x>=size.width||y<0||y>=size.height)throw Error('点击坐标超出浏览器画面。')
    }
    this.invalidate()
    const nav={timeout:15_000,waitUntil:'domcontentloaded' as const}
    switch(e.type){
      case 'tab':case 'closeTab':{
        const pages=this.context.pages()
        if(!Number.isSafeInteger(e.index)||e.index<0||e.index>=pages.length)throw Error('标签页已关闭。')
        const tab=pages[e.index]
        if(e.type==='closeTab'){
          if(pages.length<2)throw Error('请保留最后一个标签页。')
          await tab.close()
        }else this.page=tab
        await this.current().bringToFront()
        return
      }
      case 'back':await p.goBack(nav);return
      case 'forward':await p.goForward(nav);return
      case 'reload':await p.reload(nav);return
      case 'click':point(e.x,e.y);await p.mouse.click(e.x,e.y);return
      case 'move':point(e.x,e.y);await p.mouse.move(e.x,e.y);return
      case 'drag':{
        point(e.x,e.y);point(e.toX,e.toY)
        await p.mouse.move(e.x,e.y)
        await p.mouse.down()
        try{await p.mouse.move(e.toX,e.toY,{steps:10})}finally{await p.mouse.up()}
        return
      }
      case 'wheel':
        point(e.x,e.y)
        if(!Number.isFinite(e.deltaY))throw Error('滚动距离无效。')
        await p.mouse.move(e.x,e.y)
        await p.mouse.wheel(0,Math.max(-3000,Math.min(3000,e.deltaY)))
        return
      case 'key':
        if(!humanKeys.has(e.key))throw Error('此快捷键不受支持。')
        // A local browser uses the platform's accelerator. WSL Chromium uses Control.
        await p.keyboard.press(process.platform==='darwin'?e.key.replace(/^Control\+([A-Za-z])$/,(_,k:string)=>'Meta+'+k.toLowerCase()):e.key)
        return
      case 'text':
        if(typeof e.text!=='string'||!e.text.isWellFormed()||e.text.length>8000||e.text.includes('\0'))throw Error('输入内容无效。')
        await p.keyboard.insertText(e.text)
        return
      default:throw Error('不支持的接管动作。')
    }
  }
}
