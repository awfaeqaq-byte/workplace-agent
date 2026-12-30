import {setTimeout as wait} from 'node:timers/promises'
import type {FeedResult} from '../../shared/desktop.ts'
import {fail} from '../store.ts'
import {safe,snapshot} from './assist.ts'
import {desktopDestination,externalReading,initialSearchAddress,validDesktopSearch} from './action-policy.ts'
import {sameDesktopSite,SearchUnavailable} from './search.ts'
import {watchPage} from './watch-page.ts'
import type {AgentCall,AgentDecide,AgentPlan,AgentState} from './agent-protocol.ts'
import type {LocalDesktopBrowser} from './browser.ts'
import type {Progress} from './handoff.ts'
import type {Access} from './turn.ts'
import type {DesktopVisualFrame} from './visual-frame.ts'

const changed='云电脑画面已变化，未继续操作。请核对当前页面。'
const invalid='本次工具参数无法在当前页面核实，未继续操作。'
const playback=(feed?:FeedResult)=>feed?.state==='playing'?'视频正在播放。':
  feed?.state==='paused'?'播放器已暂停。':'尚未确认视频播放状态。'
function stepBudget(){
  const configured=Number(process.env.NEXUS_DESKTOP_MAX_STEPS)
  return Number.isSafeInteger(configured)&&configured>0?configured:60
}
const read:AgentCall={action:'read',target:''}

// Abort an in-flight planner as soon as a gate appears. No titles, DOM
// contents, credentials or images from a challenge are sent to the model.
async function plan(browser:LocalDesktopBrowser,view:string,signal:AbortSignal,invoke:(signal:AbortSignal)=>Promise<AgentCall>){
  const controller=new AbortController()
  const active=AbortSignal.any([signal,controller.signal])
  const monitoring=(async()=>{
    while(true){
      await wait(600,undefined,{signal:active})
      if(await browser.checkpoint(active,view))return
    }
  })()
  const decision=Promise.resolve().then(()=>invoke(active))
  try{return await Promise.race([decision,monitoring])}
  finally{
    controller.abort()
    await Promise.allSettled([decision,monitoring])
  }
}

// Never classify a goal or infer a tool sequence here. Bind every action to
// a single observed document, then hand the new evidence back to the agent.
export async function runBrowserAgent(browser:LocalDesktopBrowser,data:Omit<AgentPlan,'context'>,signal:AbortSignal,
  check:()=>Promise<void>,progress:Progress,access:Access,decide:AgentDecide,
  requestImage?:(view:string)=>Promise<boolean>):Promise<{complete:boolean;reply:string;feed?:FeedResult;draft?:'watch'|'studio';suggestedUrl?:string;questionView?:string}>{
  const budget=stepBudget()
  const history:AgentState['history']=[]
  const stack:string[]=[]
  let view=data.view??'',url='',origin='',step=data.first
  let release:(()=>void)|undefined
  let frame:DesktopVisualFrame|undefined
  let feed:FeedResult|undefined
  let switchPending=false
  // Undefined: not yet asked. A refusal lasts through this task and may
  // never be turned into another prompt by the page or the planner.
  let imageAllowed:boolean|undefined=data.image
  let references=new Map<string,string>()
  let unchanged=0,previous=''
  const attempts=new Map<string,number>()
  // References are renumbered on every read. Compare the local destination
  // to recognize the same failed click, but never put its URL in history.
  const attemptKey=({action,target}:AgentCall)=>JSON.stringify([action,
    action==='click'&&references.has(target)?browser.destinationFor(view,target):target])
  const guard=async()=>{
    signal.throwIfAborted()
    await check()
    signal.throwIfAborted()
  }
  const releasePage=()=>{
    release?.()
    release=undefined
    frame=undefined
    references.clear()
  }
  const bind=async(expected?:string)=>{
    const current=await browser.frame()
    if(!current||view&&view!==current.view)fail(409,changed)
    view=current.view
    release??=browser.retainDocument(view)
    url=await browser.position(view,signal)
    origin||=new URL(url).origin
    if(!sameDesktopSite(origin,url)||expected&&url!==expected)fail(409,changed)
  }
  const validate=async()=>{
    await guard()
    if(!browser.hasFrame(view)||await browser.position(view,signal)!==url)fail(409,changed)
  }
  // Direct opens, search bootstraps and return navigation use checked
  // destinations. External links go through the observer instead.
  async function moveTo(address:string){
    releasePage()
    await browser.open(address,{reuse:true,signal,agent:true})
    origin=new URL(address).origin
    view='';url=''
  }
  async function handoff(){
    const resumed=await access(view||undefined)
    if(resumed){
      releasePage()
      view=resumed
      await bind(url||undefined)
      feed=undefined
      previous=''
      unchanged=0
      attempts.clear()
    }
    await guard()
    return !!resumed
  }
  const incomplete=(reply:string)=>({complete:false,reply,feed})
  try{
    await guard()
    if(view)await bind()
    if(!view&&step.action!=='open'&&step.action!=='search')fail(409,'没有可用的实时网页。请先打开网站。')
    // A first proposal cannot refer to a link until this task has read it.
    if(step.action==='click'&&!step.target)step=read
    for(let turn=0;turn<budget;turn++){
      let result='',expected:string|undefined,navigated=false
      if(view){
        if(await handoff())step=read
        await validate()
      }
      if(step.action==='screenshot'&&imageAllowed===undefined&&requestImage){
        imageAllowed=await requestImage(view)
        await guard()
        // No previous observations survive a pause without revalidating the
        // exact document and checking for a newly mounted login challenge.
        await bind(url)
        if(await handoff()){step=read;imageAllowed=false}
        await validate()
      }
      const {action,target}=step
      const attempt=attemptKey(step)
      const label=action==='click'?references.get(target):undefined
      if(action!=='click')await frame?.recheck(signal)
      feed=undefined
      if(action==='open'){
        const address=desktopDestination(data.goal,target)
        if(!address)fail(409,invalid)
        await progress('navigating')
        if(view)await validate()
        else await guard()
        if(url&&url!==address)stack.push(url)
        await moveTo(address)
        result='已打开网站，以下是新页面。'
      }else if(action==='click'){
        const dest=references.has(target)&&browser.destinationFor(view,target)
        if(!dest||!sameDesktopSite(origin,dest)&&!externalReading(data.goal,url)?.(new URL(dest)))fail(409,invalid)
        if(frame&&!frame.targets.some(t=>t.ref===target))fail(409,invalid)
        await progress('opening')
        await validate()
        const next=frame?await frame.follow(target,signal):await browser.follow(view,target,signal)
        if(next.state==='stale'||next.state==='ambiguous'||next.state==='missing'){
          // A live list can rerender while the model is choosing a link.
          // Only reread the original document. Never replay the old click.
          await validate()
          expected=url
          result=(next.state==='ambiguous'?'有多个同名链接，未打开。':next.state==='missing'?
            '当前页未找到所选链接，未打开。':'链接已变化，无法确认打开结果。')+
            '已重新读取当前页，请根据最新链接重新判断。'
        }else{
          if(next.state!=='opened'&&next.state!=='blocked')fail(409,changed)
          navigated=true
          expected=dest
          origin=new URL(dest).origin
          result='已打开所选链接，正在核对新页面。'
        }
      }else if(action==='scroll'){
        if(target!=='up'&&target!=='down')fail(409,invalid)
        await progress('scrolling')
        await validate()
        await browser.input(view,{kind:'wheel',x:.52,y:.58,deltaX:0,deltaY:target==='up'?-520:520},signal)
        await wait(180,undefined,{signal})
        result='已滚动，以下是当前可见内容。'
      }else if(action==='search'&&!view){
        const address=initialSearchAddress(data.goal,step)
        if(!address)fail(409,invalid)
        await progress('searching')
        await guard()
        await moveTo(address)
        result='已打开公开搜索结果。请核对相关来源。'
      }else if(action==='search'){
        if(!validDesktopSearch(data.goal,target,new URL(url).hostname,step))fail(409,invalid)
        await progress('searching')
        await validate()
        try{
          await browser.travel(view,url,{search:target},signal)
          navigated=true
          result='已提交本轮搜索词，以下是站内返回的页面。'
        }catch(error){
          if(!(error instanceof SearchUnavailable))throw error
          result=error.message+'请根据当前可见的内容和链接选择其他办法。'
        }
      }else if(action==='back'){
        expected=stack.pop()
        if(expected){
          await progress('returning')
          await validate()
          if(sameDesktopSite(origin,expected))await browser.travel(view,url,{back:expected},signal)
          else await moveTo(expected)
          navigated=true
          result='已返回此前访问的页面。'
        }else result='已在本次任务的第一个页面，无法再返回。'
      }else if(action==='next'||action==='previous'){
        await progress('switching_feed')
        await validate()
        feed=await browser.feed(action,signal,access,view,true)
        switchPending=!feed.changed
        if(feed.changed){
          // A verified feed change can replace the document view via
          // pushState. Bind the live frame again under the same site.
          view='';url=''
          result=action==='next'?'已切到下一条。':'已切到上一条。'
        }else if(feed.state==='unavailable'||feed.state==='wrongPage')
          result='没有找到可以确认切换的播放器。可改用页面上的视频链接。'
        else return incomplete('未能核实视频发生切换，未重复滚动。')
      }else if(action==='screenshot'&&imageAllowed!==undefined)result=imageAllowed?
        '已请求核准范围内的网页截图。':'本次未授权截图，请仅根据文字判断。'
      else if(action==='read'||action==='inspect')result='已读取当前页。'
      else fail(409,invalid)

      if(navigated){
        if(action!=='back')stack.push(url)
        view='';url=''
      }
      releasePage()
      await guard()
      await handoff()
      await bind(expected)
      await progress('reading')
      if(!feed)feed=origin==='https://www.douyin.com'?await browser.feed('inspect',signal,undefined,view):
        await browser.playback(view,signal)
      if(action==='click'&&navigated&&(feed?.state==='playing'||feed?.state==='paused'))switchPending=false
      if(await handoff())result='已交还云电脑，重新核对当前页面。'
      if(feed||action==='inspect')result+=playback(feed)
      const until=Date.now()+3000
      let rechecked=false,key=''
      let page
      for(;;){
        await validate()
        const observed=await browser.observe(view,undefined,signal,undefined,externalReading(data.goal,url))
        if(observed.state==='blocked'&&await handoff())continue
        const checked=snapshot.safeParse(observed)
        if(!checked.success||checked.data.host!==new URL(url).hostname)fail(409,'无法安全核实当前页面，已停止浏览。')
        page=checked.data
        key=JSON.stringify([url,page.title,page.text,page.links.map(l=>l.label),feed?.state])
        // Give a delayed update one bounded, read-only check before warning.
        // Use the new refs even when the labels and text are still identical.
        if(unchanged===2&&key===previous&&!feed?.changed&&!rechecked&&Date.now()<until){
          rechecked=true
          await wait(250,undefined,{signal})
          if(await handoff())result='已交还云电脑，重新核对当前页面。'
          continue
        }
        if(page.links.length||feed||page.text.trim()||Date.now()>=until)break
        await wait(220,undefined,{signal})
      }
      if(action==='screenshot'&&imageAllowed){
        frame=await browser.visualFrame(view,page.links.slice(0,24).map(l=>l.ref),signal)
        if(frame){
          const marked=new Set(frame.targets.map(t=>t.ref))
          page.links=page.links.filter(l=>marked.has(l.ref))
        }else{
          imageAllowed=false
          result='当前页面无法安全提供局部截图，请仅根据文字判断。'
        }
      }
      references=new Map(page.links.map(l=>[l.ref,l.label]))
      unchanged=key===previous&&!feed?.changed?unchanged+1:0
      if(!unchanged)attempts.clear()
      else attempts.set(attempt,(attempts.get(attempt)??0)+1)
      if(unchanged>=3)result+='画面持续没有变化。请换一种操作、总结已有发现或询问用户。'
      else if(unchanged)result+='当前可见内容与上一步相同。'
      previous=key
      // Retain brief, sanitized evidence for comparison after navigating
      // away. Do not carry URL targets, screenshots or a second link list.
      const excerpt=[page.title,page.text].filter(Boolean).join(' · ').slice(0,300).toWellFormed()
      const recorded=action==='open'?{action,target:page.host}:action==='click'?{action,target:''}:step
      history.push({call:recorded,result:(label?'所选链接「'+label+'」。':'')+result+(excerpt?'\n'+excerpt:'')})
      // Keep the starting observation plus the most recent evidence. This
      // keeps a large configured step budget from exhausting the model input.
      if(history.length>24)history.splice(1,1)
      await progress('thinking')
      await validate()
      await frame?.recheck(signal)
      const next=await plan(browser,view,signal,active=>decide({page,history:[...history],feed,remaining:budget-turn-1},active,frame?.image,imageAllowed))
      await guard()
      if(await handoff()||!next){
        step=read
        continue
      }
      await bind(url)
      if(next.action==='watch'||next.action==='studio'){
        if(next.target&&!(next.action==='watch'&&next.target==='current'))fail(409,invalid)
        await frame?.recheck(signal)
        const kind=next.action==='watch'?'跟进':'分析'
        return {complete:true,draft:next.action,...(next.action==='watch'?watchPage(url):{}),
          reply:'已查看网页。可在本条消息下打开'+kind+'草稿，核对后再提交。'}
      }
      if(next.action==='ask'||next.action==='finish'){
        await frame?.recheck(signal)
        const text=next.target.trim()
        if(!text||text.length>2400||!safe(text)||/@e\d+/.test(text))fail(409,invalid)
        if(next.action==='ask')return {...incomplete(text),questionView:view}
        if(action==='click'&&!navigated)return incomplete('未能确认打开所选链接。请核对当前页面上的链接。')
        if(switchPending)return incomplete('未能确认切换视频。可以打开页面中的视频链接后再试。')
        // An affirmative playback report needs a corresponding observation.
        if(feed?.state!=='playing'&&/(?:^|[。！？\s]|视频|播放器)(?:正在播放|已(?:经)?开始播放)/u.test(text))
          return incomplete(playback(feed))
        const receipt=feed?.changed?result:feed?playback(feed):''
        if(!feed?.changed&&receipt&&text.includes(receipt.replace(/。$/u,'')))return {complete:true,reply:text,feed}
        return {complete:true,reply:receipt&&!text.includes(receipt)?receipt+'\n'+text:text,feed}
      }
      // A different action can make progress even on a static page. Stop
      // only a repeated, ineffective action after giving the agent feedback.
      if(unchanged>=3&&(attempts.get(attemptKey(next))??0)>=2)
        return incomplete('连续操作后页面没有变化，已停止重复操作。')
      step=next
    }
    return incomplete('已达到本轮操作次数上限，未能核实完整结果。')
  }finally{releasePage()}
}
