import {setTimeout as wait} from 'node:timers/promises'
import type {FeedResult} from '../../shared/desktop.ts'
import {fail} from '../store.ts'
import {safe,snapshot} from './assist.ts'
import type {AgentCall,AgentDecide,AgentPlan,AgentState} from './agent-protocol.ts'
import type {LocalDesktopBrowser} from './browser.ts'
import type {Progress} from './handoff.ts'
import type {Access} from './turn.ts'
import type {DesktopVisualFrame} from './visual-frame.ts'

const changed='云电脑画面已变化，未继续操作。请核对当前页面。'
const invalid='本次工具参数无法在当前页面核实，未继续操作。'
const playback=(feed?:FeedResult)=>feed?.state==='playing'?'视频正在播放。':
  feed?.state==='paused'?'播放器已暂停。':'尚未确认视频播放状态。'
const budget=12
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
  check:()=>Promise<void>,progress:Progress,access:Access,decide:AgentDecide):Promise<{complete:boolean;reply:string;feed?:FeedResult}>{
  const history:AgentState['history']=[]
  const stack:string[]=[]
  let view=data.view??'',url='',origin='',step=data.first
  let release:(()=>void)|undefined
  let frame:DesktopVisualFrame|undefined
  let feed:FeedResult|undefined
  let references=new Set<string>()
  let scrolls=0,searches=0,clicks=0,moves=0,unchanged=0,previous=''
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
    if(new URL(url).origin!==origin||expected&&url!==expected)fail(409,changed)
  }
  const validate=async()=>{
    await guard()
    if(!browser.hasFrame(view)||await browser.position(view,signal)!==url)fail(409,changed)
  }
  async function handoff(){
    const resumed=await access(view||undefined)
    if(resumed){
      releasePage()
      view=resumed
      await bind(url||undefined)
      feed=undefined
    }
    await guard()
    return !!resumed
  }
  const incomplete=(reply:string)=>({complete:false,reply,feed})
  try{
    await guard()
    if(view)await bind()
    if(!view&&step.action!=='open')fail(409,'没有可用的实时网页。请先打开网站。')
    // A first proposal cannot refer to a link until this task has read it.
    if(step.action==='click'&&!step.target)step=read
    for(let turn=0;turn<budget;turn++){
      let result='',expected:string|undefined
      if(view){
        if(await handoff())step=read
        await validate()
      }
      const {action,target}=step
      if(action!=='click')await frame?.recheck(signal)
      feed=undefined
      if(action==='open'){
        if(turn||!target)fail(409,invalid)
        const address=new URL(target)
        origin=address.origin
        await progress('navigating')
        await guard()
        releasePage()
        await browser.open(target,{reuse:true,signal})
        view='';url=''
        result='已打开网站，以下是新页面。'
      }else if(action==='click'){
        const dest=references.has(target)&&browser.destinationFor(view,target)
        if(!dest||new URL(dest).origin!==origin||++clicks>4)fail(409,invalid)
        if(frame&&!frame.targets.some(t=>t.ref===target))fail(409,invalid)
        await progress('opening')
        await validate()
        const next=frame?await frame.follow(target,signal):await browser.follow(view,target,signal)
        if(next.state!=='opened'&&next.state!=='blocked')fail(409,changed)
        expected=dest
        result='已打开所选链接，正在核对新页面。'
      }else if(action==='scroll'){
        if(target!=='up'&&target!=='down'||++scrolls>4)fail(409,invalid)
        await progress('scrolling')
        await validate()
        await browser.input(view,{kind:'wheel',x:.52,y:.58,deltaX:0,deltaY:target==='up'?-520:520},signal)
        await wait(180,undefined,{signal})
        result='已滚动，以下是当前可见内容。'
      }else if(action==='search'){
        if(++searches>1||!data.goal.includes(target)||!/^[\p{L}\p{N} ·_-]{1,80}$/u.test(target)||!safe(target))fail(409,invalid)
        await progress('searching')
        await validate()
        await browser.travel(view,url,{search:target},signal)
        result='已提交本轮搜索词，以下是站内返回的页面。'
      }else if(action==='back'){
        expected=stack.pop()
        if(!expected)fail(409,invalid)
        await progress('returning')
        await validate()
        await browser.travel(view,url,{back:expected},signal)
        result='已返回此前访问的页面。'
      }else if(action==='next'||action==='previous'){
        if(origin!=='https://www.douyin.com'||++moves>4)fail(409,invalid)
        await progress('switching_feed')
        await validate()
        feed=await browser.feed(action,signal,access,view)
        if(!feed.changed)return incomplete('未能核实视频发生切换，未重复滚动。')
        result=action==='next'?'已切到下一条。':'已切到上一条。'
      }else if(action==='screenshot'&&data.image)result='已请求核准范围内的网页截图。'
      else if(action==='read'||action==='inspect')result='已读取当前页。'
      else fail(409,invalid)

      if(action==='click'||action==='search'||action==='back'){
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
      if(await handoff())result='已交还云电脑，重新核对当前页面。'
      if(feed||action==='inspect')result+=playback(feed)
      const until=Date.now()+3000
      let page
      for(;;){
        await validate()
        const observed=await browser.observe(view,undefined,signal)
        if(observed.state==='blocked'&&await handoff())continue
        const checked=snapshot.safeParse(observed)
        if(!checked.success||checked.data.host!==new URL(url).hostname)fail(409,'无法安全核实当前页面，已停止浏览。')
        page=checked.data
        if(page.links.length||feed||page.text.trim()||Date.now()>=until)break
        await wait(220,undefined,{signal})
      }
      if(action==='screenshot'){
        frame=await browser.visualFrame(view,page.links.slice(0,24).map(l=>l.ref),signal)
        if(!frame)return incomplete('当前页面无法安全提供局部截图。')
        const marked=new Set(frame.targets.map(t=>t.ref))
        page.links=page.links.filter(l=>marked.has(l.ref))
      }
      references=new Set(page.links.map(l=>l.ref))
      const key=JSON.stringify([url,page.text,page.links.map(l=>l.label),feed?.state])
      unchanged=key===previous?unchanged+1:0
      if(unchanged>=3)return incomplete('多次核对后页面没有变化，已停止重复操作。')
      if(unchanged)result+='当前可见内容与上一步相同。'
      previous=key
      // Retain brief, sanitized evidence for comparison after navigating
      // away. Do not carry URL targets, screenshots or a second link list.
      const excerpt=[page.title,page.text].filter(Boolean).join(' · ').slice(0,300).toWellFormed()
      history.push({call:action==='open'?{action,target:page.host}:step,result:excerpt?result+'\n'+excerpt:result})
      await progress('thinking')
      await validate()
      await frame?.recheck(signal)
      const next=await plan(browser,view,signal,active=>decide({page,history:[...history],feed,remaining:budget-turn-1},active,frame?.image))
      await guard()
      if(await handoff()||!next){
        step=read
        continue
      }
      await bind(url)
      if(next.action==='ask'||next.action==='finish'){
        await frame?.recheck(signal)
        const text=next.target.trim()
        if(!text||text.length>2400||!safe(text)||/@e\d+/.test(text))fail(409,invalid)
        if(next.action==='ask')return incomplete(text)
        // An affirmative playback report needs a corresponding observation.
        if(feed?.state!=='playing'&&/(?:^|[。！？\s]|视频|播放器)(?:正在播放|已(?:经)?开始播放)/u.test(text))
          return incomplete(playback(feed))
        const receipt=feed?.changed?result:feed?playback(feed):''
        if(!feed?.changed&&receipt&&text.includes(receipt.replace(/。$/u,'')))return {complete:true,reply:text,feed}
        return {complete:true,reply:receipt&&!text.includes(receipt)?receipt+'\n'+text:text,feed}
      }
      step=next
    }
    return incomplete('已达到本轮操作次数上限，未能核实完整结果。')
  }finally{releasePage()}
}
