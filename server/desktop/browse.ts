import {setTimeout as wait} from 'node:timers/promises'
import {allowsDesktopImage,desktopBrowseIntent} from '../../shared/desktop-view-intent.ts'
import type {FeedResult} from '../../shared/desktop.ts'
import type {Action,Tool} from '../../shared/workspace.ts'
import {drive,type ScopedBrowserDesk} from '../agent/loop.ts'
import {decide} from '../agent/planner.ts'
import {codexGenerate} from '../chat/codex.ts'
import {fail} from '../store.ts'
import {visionConfig} from './vision.ts'
import type {DesktopVisualFrame} from './visual-frame.ts'
import {safe,snapshot} from './assist.ts'
import {sameDesktopSite} from './search.ts'
import type {LocalDesktopBrowser} from './browser.ts'
import type {Progress} from './handoff.ts'
import type {Access} from './turn.ts'

export type BrowseIntent={op:'browse';view?:string;goal:string;image?:true}
type Browser=Pick<LocalDesktopBrowser,'open'|'frame'|'retainDocument'|'position'|'observe'|'destinationFor'|'follow'|'travel'|'input'|'locate'|'visualFrame'|'feed'|'checkpoint'>
const changed='云电脑画面已变化，原操作已停止。请核对当前页面。'
const normalize=(text:string)=>text.replace(/\s+/gu,' ').trim()
const placeholder=/^(?:(?:正在)?(?:加载(?:中)?|跳转(?:中)?)|请稍(?:等|候)|loading|please wait)[…。. !！]*$/iu
const key=(href:string)=>{const url=new URL(href);url.hash='';return url.href}

// During a slow inference poll only for a gate category, never page text or
// screenshots. Stop both the stale inference and this poll on a handoff.
async function guardedDecision(browser:Browser,view:string,signal:AbortSignal,plan:(signal:AbortSignal)=>Promise<Action>){
  const life=new AbortController()
  const active=AbortSignal.any([signal,life.signal])
  const monitor=async()=>{
    while(true){
      await wait(600,undefined,{signal:active})
      if(await browser.checkpoint(active,view))return
    }
  }
  const running=plan(active),gate=monitor()
  try{return await Promise.race([running,gate])}
  finally{
    life.abort()
    await Promise.allSettled([running,gate])
  }
}

// Only the current task knows its navigation stack. The planner gets neither
// URLs nor a generic "go to", raw clicks, keystrokes, files or terminal.
export async function browseDesktop(browser:Browser,data:BrowseIntent,signal:AbortSignal,
  verify:()=>Promise<void>,progress:Progress,access:Access,planner=decide){
  const {goal}=data
  const scope=desktopBrowseIntent(goal)??fail(400,'请指定一个公开站点或当前页面，并说明要查阅的内容。')
  if(!!scope.url===!!data.view||!safe(goal))fail(400,'任务与网页范围不匹配，未开始浏览。')
  if(scope.visualRead&&!data.image)fail(400,'按画面回答需要启用看图。')
  if((data.image||scope.visual)&&!allowsDesktopImage(goal))fail(400,'该任务不能附带网页截图。')
  if(data.image&&scope.visual&&visionConfig())fail(409,'视觉服务配置已变化，请重新核对发送方式。')
  if(scope.minPages>4)fail(400,'本轮最多核对四条详情，请缩小范围。')
  let view=data.view??'',origin=scope.url?new URL(scope.url).origin:'',url=''
  let release:(()=>void)|undefined,loading=false,searched=false,attemptedSearch=false
  let followTo='',returnTo='',searchFrom='',prior='',scrolls=0
  let beforeScroll:string|undefined,readMore=false
  // A decision may outlive the inference signal. Bind it to this view until
  // dispatch and discard it on takeover, including during the click delay.
  let decisionFrame:DesktopVisualFrame|undefined
  let textOnlySteps=0
  async function verifyImage(active:AbortSignal){
    active.throwIfAborted()
    if(!decisionFrame)return
    try{await decisionFrame.recheck(active)}catch{active.throwIfAborted();fail(409,changed)}
    await verify()
    active.throwIfAborted()
  }
  let playback:FeedResult|undefined
  let links=new Map<string,string>(),lastText=''
  const stack:string[]=[],notes=new Map<string,string>()
  const ready=()=>scope.visualRead?!!lastText||links.size>0:!!lastText&&(!scope.search||searched)&&notes.size>=scope.minPages&&
    (!scope.url||searched||notes.size>0||readMore)
  const seen=async()=>{
    const frame=await browser.frame()
    if(!frame||view&&frame.view!==view)fail(409,changed)
    return frame.view
  }
  async function inspect(){
    signal.throwIfAborted()
    await verify()
    const handed=await access(view||undefined)
    if(handed)view=handed
    if(scope.videos&&notes.size===scrolls){
      await progress('checking_feed')
      let feed=await browser.feed('inspect',signal)
      if((feed.state==='verification'||feed.state==='login')&&await access())feed=await browser.feed('inspect',signal)
      if(feed.state!=='playing'&&feed.state!=='paused')fail(409,'没有确认当前播放器，已停止浏览。')
      playback=feed
    }
    await progress('reading')
    view=await seen()
    if(!release)release=browser.retainDocument(view)
    url=await browser.position(view,signal)
    if(origin&&!sameDesktopSite(origin,url)||returnTo&&url!==returnTo||followTo&&url!==followTo)fail(409,changed)
    origin=new URL(url).origin
    // DOMContentLoaded can precede the site's first useful render. Retry
    // observations of this same document only. Never navigate or submit again.
    let observation=await browser.observe(view,undefined,signal)
    let checked=snapshot.safeParse(observation)
    const until=Date.now()+3500
    while(checked.success&&!checked.data.links.length&&(!checked.data.text.trim()||placeholder.test(normalize(checked.data.text)))){
      if(Date.now()>=until)fail(409,'当前页面还没有加载出可核对的内容，未重复打开。')
      await wait(300,undefined,{signal})
      await verify()
      await seen()
      if(await browser.position(view,signal)!==url)fail(409,changed)
      observation=await browser.observe(view,undefined,signal)
      checked=snapshot.safeParse(observation)
    }
    if(!checked.success){
      // A site may have mounted a modal since the first gate check.
      if(observation.state==='blocked'&&await access(view))return inspectAfterHandoff()
      fail(409,observation.state==='stale'?changed:'无法安全读取当前页面，已停止浏览。')
    }
    const page=checked.data
    if(page.host!==new URL(url).hostname||url!==await browser.position(view,signal))fail(409,changed)
    lastText=normalize(page.text)
    if(beforeScroll!==undefined){
      readMore||=!!lastText&&lastText!==beforeScroll
      beforeScroll=undefined
    }
    if(scope.videos&&notes.size===scrolls){
      if(!lastText||[...notes.values()].includes(lastText))fail(409,'未读到不同的视频文案，已停止切换。')
      notes.set('video-'+scrolls,lastText)
    }
    if(searchFrom){
      if(url===searchFrom||!lastText||lastText===prior)fail(409,'未确认站内搜索结果，未继续选择链接。')
      searched=true
      searchFrom=''
    }
    if(followTo){
      if(!lastText||lastText===prior)fail(409,'没有读到新的详情，未计入核对结果。')
      const note=normalize(page.title)+' · '+lastText.slice(0,260)
      if([...notes.values()].includes(note))fail(409,'读到了重复的详情，无法确认是不同的结果。')
      notes.set(key(url),note)
      followTo=''
    }
    returnTo=''
    links=new Map()
    const rows:string[]=[]
    for(const {label,ref} of page.links){
      const target=browser.destinationFor(view,ref)
      if(!target||notes.has(key(target))||stack.includes(target))continue
      const id=ref.slice(2)
      links.set(id,ref)
      rows.push('['+id+'] link '+normalize(label))
      if(rows.length===24)break
    }
    loading=false
    return ['标题 '+normalize(page.title),'网址 '+origin+'/',...rows,'正文',page.text].join('\n')
  }
  async function inspectAfterHandoff():Promise<string>{
    release?.();release=undefined
    view=''
    return inspect()
  }
  function reset(){
    release?.();release=undefined
    loading=true;prior=lastText;view='';links.clear()
  }
  const desk:ScopedBrowserDesk={
    version:1,browserOnly:true,documents:[],get visible(){return {url:origin+'/'}},
    async acquire(signal){return {epoch:1,signal}},
    inspect,thinking(){},note(){},
    browserTools(_history,remaining){
      const tools:Tool[]=['ask']
      if(ready())tools.push('finish')
      if(!remaining||loading||scope.visualRead)return tools
      tools.push('read')
      if(scope.visual){
        if(!notes.size&&links.size)tools.push('click')
        return tools
      }
      if(scope.videos){
        if(notes.size<scope.minPages)tools.push('scroll')
        return tools
      }
      if(scope.canSearch&&!attemptedSearch&&!stack.length&&!notes.size)tools.push('search')
      if(!scope.search||searched){
        if(scope.canOpen&&links.size&&notes.size<Math.max(scope.minPages,1))tools.push('click')
        if(stack.length)tools.push('back')
        if(scrolls<4)tools.push('scroll')
      }
      return tools
    },
    async act({tool,target},_epoch,signal,check){
      await check()
      signal.throwIfAborted()
      // A modal can also mount in the gap between planning and dispatch.
      const handed=await access(view)
      if(handed){
        decisionFrame=undefined
        release?.();release=undefined
        view=handed
        if(await browser.position(view,signal)!==url)fail(409,changed)
        return {handoff:'用户已接管并交还，之前的决定作废。按当前页面重新判断。'}
      }
      if(!view||await browser.position(view,signal)!==url)fail(409,changed)
      if(tool==='read')return '重新读取当前画面。'
      if(tool==='scroll'){
        if(scope.videos){
          if(target!=='down'||notes.size!==scrolls+1||notes.size>=scope.minPages)fail(409,'未确认视频顺序，已停止滚动。')
          await progress('switching_feed')
          const feed=await browser.feed('next',signal,access)
          if(!feed.changed){
            if(feed.state==='verification'||feed.state==='login')await access()
            fail(409,'未确认视频切换成功，不会重复滚动。')
          }
          scrolls++
          reset()
          return '已核实播放器切换，接下来读取新文案。'
        }
        await progress('scrolling')
        await verifyImage(signal)
        scrolls++
        await browser.input(view,{kind:'wheel',x:.52,y:.58,deltaX:0,deltaY:target==='up'?-520:520},signal)
        beforeScroll=lastText
        return '已滚动，等待核对新画面。'
      }
      if(tool==='search'){
        if(attemptedSearch||!goal.includes(target)||target.length>80||!/^[\p{L}\p{N} ·_-]+$/u.test(target))fail(409,'搜索词须来自这条消息。')
        await progress('searching')
        await verifyImage(signal)
        attemptedSearch=true
        await browser.travel(view,url,{search:target},signal)
        searchFrom=url
        reset()
        return '已在本站搜索，核对结果页后再选择。'
      }
      if(tool==='back'){
        const back=stack.at(-1)
        if(!back)fail(409,changed)
        await progress('returning')
        await verifyImage(signal)
        await browser.travel(view,url,{back},signal)
        returnTo=back;stack.pop()
        reset()
        return '已返回，按新画面重新选择，旧编号作废。'
      }
      const ref=links.get(target)
      const destination=ref&&browser.destinationFor(view,ref)
      if(tool!=='click'||!ref||!destination)fail(409,changed)
      await progress('opening')
      await check()
      signal.throwIfAborted()
      // The image-bound version rechecks pixels and the link in the
      // browser's input queue, including for same-name targets.
      const result=decisionFrame?await decisionFrame.follow(ref,signal):await browser.follow(view,ref,signal)
      if(result.state!=='opened'&&result.state!=='blocked')fail(409,changed)
      stack.push(url);followTo=destination
      reset()
      return '正在核对刚打开的详情。'
    }
  }
  try{
    if(scope.url){
      await progress('navigating')
      await verify()
      await browser.open(scope.url,{reuse:true,signal})
      await wait(240,undefined,{signal})
    }
    const result=await drive(desk,goal,[],signal,verify,async(input,step)=>{
      decisionFrame=undefined
      await progress(scope.visual?'locating':'thinking')
      await verify()
      const next=await guardedDecision(browser,view,step,async active=>{
        if(scope.visual&&!data.image){
          if(notes.size)return {tool:'finish',target:'',value:[...notes.values()].join(' ')}
          const ref=await browser.locate(view,goal,active,verify,frame=>{decisionFrame=frame})
          return {tool:'click',target:ref.slice(2),value:''}
        }
        const request={...input,siteNotes:[...notes.values()],videoCount:scope.videos?scope.minPages:undefined}
        if(!data.image)return planner(request,active)
        const frame=await browser.visualFrame(view,[...links.values()],active)
        active.throwIfAborted()
        if(scope.visual&&!notes.size&&!frame?.targets.length)
          return {tool:'ask',target:'',value:'当前画面没有可安全识别的链接，请将目标滚动到可见位置。'}
        if(!frame&&scope.visualRead)
          return {tool:'ask',target:'',value:'当前页面没有可安全分析的画面，请核对网页后重试。'}
        if(!frame||!frame.targets.length&&input.allowed.includes('click')){
          textOnlySteps++
          return planner({...request,visualIds:null},active)
        }
        decisionFrame=frame
        const ids=frame.targets.map(t=>t.ref.slice(2)).filter(id=>links.get(id)==='@e'+id)
        // Pixel data stays in this call, never in PlanInput, a tool result,
        // the task journal, or a subsequent model turn.
        const proposal=await planner({...request,visualIds:ids},active,async(messages,opts)=>{
          await verifyImage(active)
          return codexGenerate(messages,{...opts,image:frame.image})
        })
        if(proposal.tool==='click'&&!ids.includes(proposal.target))fail(409,changed)
        return proposal
      })
      await verify()
      step.throwIfAborted()
      const handed=await access(view)
      if(handed||!next){
        decisionFrame=undefined
        // Discard a decision made before the user interacted with a challenge.
        release?.();release=undefined
        view=handed??view
        if(!input.allowed.includes('read')||await seen()!==view||await browser.position(view,signal)!==url)fail(409,changed)
        return {tool:'read',target:'',value:''}
      }
      if(await seen()!==view||await browser.position(view,signal)!==url)fail(409,changed)
      if(next.tool==='finish'||next.tool==='ask')await verifyImage(step)
      return next
    })
    const valid=!!result.text.trim()&&safe(result.text)&&result.text.length<=2400&&!/@e\d+/.test(result.text)
    const complete=valid&&ready()&&!result.question&&!result.text.includes('尚不能确认')
    const receipt=notes.size?'已核对 '+notes.size+(scope.videos?' 条视频的可见文案。':' 条详情。'):''
    const reply=complete?receipt+result.text:'未核实全部内容。'+(valid&&result.question?result.text:'请核对云电脑画面后再试。')
    return {complete,feed:complete?playback:undefined,
      reply:textOnlySteps?reply+'（有 '+textOnlySteps+' 步仅核对了网页文字。）':reply}
  }finally{release?.()}
}
