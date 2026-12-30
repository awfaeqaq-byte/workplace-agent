import {setTimeout as wait} from 'node:timers/promises'
import type {Page} from 'playwright'
import type {FeedResult} from '../../shared/desktop.ts'

type Observation={state:'video';id:number;x:number;y:number;time:number;paused:boolean;ready:boolean;focused:boolean}
  |{state:'login'|'verification'|'wrongPage'|'unavailable'|'loading'}

// The closure lives only in an isolated Chromium world for one request. No
// DOM text, credentials, page/video URLs or site identifiers leave that world.
function observer(genericOrigin?:string){
  let identity=0
  let previous:{item:string;source:string|MediaProvider|null}|undefined
  const visible=(el:Element)=>{
    if(!el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))return false
    const b=el.getBoundingClientRect()
    return b.width>0&&b.height>0&&b.top<innerHeight&&b.bottom>0&&b.left<innerWidth&&b.right>0
  }
  const any=(selector:string)=>Array.from(document.querySelectorAll(selector)).some(visible)
  return ():Observation=>{
    const url=new URL(location.href)
    if(url.username||url.password)return {state:'wrongPage'}
    let siteItem=''
    if(genericOrigin){
      if(url.origin!==genericOrigin)return {state:'wrongPage'}
    }else{
      const videoPath=/^\/video\/(\d+)\/?$/.exec(url.pathname)
      if(url.origin!=='https://www.douyin.com'||url.hash||
        (!videoPath&&!/^\/(?:recommend\/?)?$/.test(url.pathname)))return {state:'wrongPage'}
      for(const [key,value] of url.searchParams){
        if(!(key==='recommend'&&value==='1'||key==='modal_id'&&/^\d+$/.test(value)||
          key==='from_tab_name'&&value==='main'))return {state:'wrongPage'}
      }
      siteItem=url.searchParams.get('modal_id')||videoPath?.[1]||''
    }
    if(document.visibilityState!=='visible')return {state:'wrongPage'}
    if(any('iframe[src*="verify" i],iframe[src*="captcha" i],[id*="captcha" i],[class*="captcha" i],[data-e2e*="verify" i],input[autocomplete="one-time-code" i]'))
      return {state:'verification'}
    if(any('input[type="password" i],input[autocomplete="username" i],iframe[src*="login" i],[class*="login-modal" i],[data-e2e*="login-modal" i]'))
      return {state:'login'}
    const modal='dialog,[role=dialog],[aria-modal=true],[role=alertdialog],[class*="modal" i],[class*="popup" i],[class*="dialog" i]'
    for(const el of document.querySelectorAll(modal+',h1,h2,[role=alert]')){
      if(!visible(el))continue
      const message=el instanceof HTMLElement?el.innerText.slice(0,500):''
      if(/验证码|安全验证|请完成验证|人机验证|滑块验证|captcha/i.test(message))return {state:'verification'}
      if(/登录|登陆|扫码|sign in/i.test(message))return {state:'login'}
      if(el.matches(modal))return {state:'unavailable'}
    }
    if(document.activeElement?.closest('input,textarea,select,button,a,iframe,[contenteditable],[role=textbox],[role=button],[role=slider]'))
      return {state:'unavailable'}
    // A grid of previews or a player behind a sheet is not an active feed.
    const candidates=[]
    for(const video of document.querySelectorAll('video')){
      if(!visible(video))continue
      const b=video.getBoundingClientRect()
      const left=Math.max(0,b.left),top=Math.max(0,b.top)
      const width=Math.min(innerWidth,b.right)-left,height=Math.min(innerHeight,b.bottom)-top
      if(width<Math.min(200,innerWidth*.4)||height<innerHeight*.45||width*height<b.width*b.height*.5)continue
      const x=Math.round(left+width*.5),y=Math.round(top+height*.45)
      const hit=document.elementFromPoint(x,y)
      if(!hit||hit!==video&&!(video.closest('xgplayer,.xgplayer')?.contains(hit)&&
        hit.matches('xgplayer,.xgplayer,xg-video-container,.xgplayer-video,.xgplayer-screen-container')&&
        getComputedStyle(hit).backgroundColor==='rgba(0, 0, 0, 0)'))continue
      candidates.push({video,x,y})
    }
    if(candidates.length!==1){
      // A generic page may just be an index. The agent can choose a link.
      // Keep polling if the old player was removed during a transition.
      if(genericOrigin&&!identity)return {state:'unavailable'}
      return {state:document.querySelector('video')?'unavailable':'loading'}
    }
    const {video,x,y}=candidates[0]
    const owner=video.closest('[data-aweme-id],[data-item-id],[data-video-id]')
    const item=owner?.getAttribute('data-aweme-id')||owner?.getAttribute('data-item-id')||
      owner?.getAttribute('data-video-id')||siteItem
    const src=video.currentSrc?new URL(video.currentSrc,location.href):null
    const source=video.srcObject||(src&&src.protocol!=='data:'?src.origin+src.pathname:null)
    if(!source)return {state:'loading'}
    // Ignore rotating URL signatures, replacing the <video> alone, or
    // changing quality for the same item. Require a new media source.
    if(!previous||previous.source!==source&&(!item&&!previous.item||item&&previous.item&&item!==previous.item)){
      previous={item,source}
      identity++
    }
    return {state:'video',id:identity,x,y,time:video.currentTime,focused:document.hasFocus(),
      paused:video.paused||video.ended,ready:video.readyState>=2&&!video.seeking&&video.videoWidth>0}
  }
}

const result=(state:FeedResult['state'],changed=false):FeedResult=>({state,changed})

export async function controlFeed(page:Page,action:'inspect'|'next'|'previous',signal?:AbortSignal):Promise<FeedResult>{
  const feed=feedSequence(page,action,signal)
  try{return (await feed.next()).value}
  finally{await feed.return(result('unavailable'))}
}

// Only yield after a wheel event. Keeping the isolated observer alive lets us
// compare media identities after a manual verification without sending a
// second wheel event or exposing a media URL to the planner.
export async function* feedSequence(page:Page,action:'inspect'|'next'|'previous',signal?:AbortSignal,
  genericOrigin?:string):AsyncGenerator<FeedResult,FeedResult>{
  signal?.throwIfAborted()
  if(!['inspect','next','previous'].includes(action))return result('unavailable')
  const session=await page.context().newCDPSession(page)
  try{
    await session.send('Emulation.setFocusEmulationEnabled',{enabled:false})
    const {frameTree:{frame}}=await session.send('Page.getFrameTree')
    const {executionContextId}=await session.send('Page.createIsolatedWorld',{frameId:frame.id})
    const setup=await session.send('Runtime.evaluate',{expression:'('+observer.toString()+')('+JSON.stringify(genericOrigin)+')',
      contextId:executionContextId,timeout:1000})
    const objectId=setup.result.objectId
    if(!objectId||setup.exceptionDetails)return result('unavailable')
    async function sample():Promise<Observation>{
      const response=await session.send('Runtime.callFunctionOn',{objectId,functionDeclaration:'function(){return this()}',returnByValue:true})
      return response.exceptionDetails?{state:'unavailable'}:response.result.value
    }
    let first=await sample()
    // DOMContentLoaded commonly precedes a hydrated player. A request to
    // advance, by contrast, must already have an identifiable starting item.
    const startup=Date.now()+4000
    while((first.state==='loading'||first.state==='unavailable')&&action==='inspect'&&Date.now()<startup){
      await wait(160,undefined,{signal})
      first=await sample()
    }
    if(first.state!=='video')return result(first.state)
    const moving=action!=='inspect'
    if(moving){
      if(!first.ready)return result('loading')
      // Never activate a hidden tab. The user may be typing the command in
      // Nexus, so foreground this already-visible player before checking again.
      signal?.throwIfAborted()
      if(!first.focused)await page.bringToFront()
      const target=await sample()
      if(target.state!=='video')return result(target.state)
      if(!target.focused||!target.ready||target.id!==first.id)return result('unavailable')
      signal?.throwIfAborted()
      await session.send('Input.dispatchMouseEvent',{type:'mouseWheel',x:target.x,y:target.y,deltaX:0,deltaY:action==='next'?120:-120})
    }
    let deadline=Date.now()+(moving?3000:1100),handed=false
    let last:Observation=first
    do{
      await wait(160,undefined,{signal})
      const current=await sample()
      if(current.state!=='video'){
        if(moving&&!handed&&(current.state==='verification'||current.state==='login')){
          yield result(current.state)
          signal?.throwIfAborted()
          handed=true
          deadline=Date.now()+3000
          last=first
          continue
        }
        if(current.state!=='loading')return result(current.state)
      }else if(last.state==='video'&&last.id===current.id&&last.ready&&current.ready&&(!moving||current.id!==first.id)){
        if(last.paused&&current.paused)return result('paused',moving)
        if(!last.paused&&!current.paused&&current.time>last.time+.02)return result('playing',moving)
      }
      last=current
    }while(Date.now()<deadline)
    return result(moving&&last.state==='video'&&last.id===first.id?'unchanged':'loading')
  }finally{await session.detach().catch(()=>{})}
}
