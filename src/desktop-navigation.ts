import type {AgentRequest} from '../shared/desktop-choice.ts'
import {desktopAddress,type DesktopObservation,type DesktopState,type FeedAction,type FeedResult} from '../shared/desktop.ts'
import {allowsDesktopImage,allowsPageNavigation,desktopBrowseIntent,desktopViewIntent,type DesktopViewIntent} from '../shared/desktop-view-intent.ts'
import {isKnownHomepage,publicSiteRequest} from '../shared/web-intent.ts'

type ViewGesture=Exclude<DesktopViewIntent,{op:'open'}>&{view:string}
type BrowseGesture={op:'browse';goal:string;view?:string;image?:true}
export type BrowserGesture=AgentRequest|{op:'site';url:string}|{op:'feed';action:FeedAction;view?:string}|{op:'open';url:string}|ViewGesture|BrowseGesture
export type VisionCapabilities=Pick<DesktopState,'visionSupported'|'codexVisionSupported'>
export type BrowseChoice={mode:'local'|'codex'|'text';toggle?:'仅文字'|'启用看图';blocked?:string}
const douyin='https://www.douyin.com/'

// Accept a literal home address only where the named site would be allowed.
// Paths, arbitrary links and a pasted URL on its own cannot trigger a visit.
function namedAddress(text:string){
  const match=text.trim().match(/^(?:请|帮我)?(?:在|用)?(?:你的)?(?:云电脑(?:里|上|中)?(?:的)?(?:专属浏览器|浏览器)?|专属浏览器)?\s*(?:打开|访问)\s*((?:https:\/\/)?[a-z0-9.\\-]+\/?)$/i)
  if(!match)return
  try{
    const target=desktopAddress(match[1])
    if(isKnownHomepage(target))return target
  }catch{return}
}

// A full message with a known destination can open a site. A relative
// instruction only applies to the active feed in this conversation.
export function browserGesture(text:string,shown:boolean,active:boolean):BrowserGesture|undefined{
  const url=publicSiteRequest(text)??namedAddress(text)??(/^(?:请|帮我)?打开\s*dy[。！!]?$/iu.test(text.trim())?douyin:undefined)
  if(url&&(shown||url===douyin||/云电脑|专属浏览器/.test(text)))return {op:'site',url}
  if(!active||!shown||text.length>80)return
  const q=text.trim().replace(/^(?:请你?|帮我|麻烦你|再)\s*/u,'').replace(/[。？?!！]$/u,'')
  if(/^(?:抖音)?(?:切换?到?|看|换|刷|滑到)?下一(?:条|个)(?:视频)?[吧呢]?$/u.test(q))return {op:'feed',action:'next'}
  if(/^(?:抖音)?(?:切换?到?|回到|返回|看|换|滑到)?上一(?:条|个)(?:视频)?[吧呢]?$/u.test(q))return {op:'feed',action:'previous'}
  if(/^(?:抖音)?(?:视频)?(?:现在|目前)?(?:正在|在|有在|有没有在|是否在)?播放(?:了|中)?(?:吗|没|没有|了吗)?$|^(?:看看|检查|查看)?(?:抖音)?(?:视频)?播放状态$/u.test(q))
    return {op:'feed',action:'inspect'}
}

// Bind only to the frame already visible at Send. An empty view remains a
// desktop request, so a paused page cannot spill into another workspace.
export function desktopGesture(text:string,shown:boolean,feed:boolean,view:string,previous=false):BrowserGesture|undefined{
  const fixed=browserGesture(text,shown,feed)
  if(fixed)return fixed
  const asksAboutPage=previous&&/网页|页面|这(?:一)?页|链接|看得?[到见]什么|当前画面/u.test(text)
  const browse=desktopBrowseIntent(text)
  if(browse&&(shown||asksAboutPage||browse.visual||browse.visualRead||browse.url===douyin||/云电脑|专属浏览器/u.test(text))){
    const goal=text.trim()
    return browse.url?{op:'browse',goal}:{op:'browse',goal,view:shown?view:''}
  }
  const intent=desktopViewIntent(text,shown||asksAboutPage)
  if(!intent)return
  if(intent.op==='open')return shown||/云电脑|专属浏览器/u.test(text)?intent:undefined
  return {...intent,view:shown?view:''}
}

export const resumeDesktop='请先打开云电脑浏览器并恢复实时画面，再发送这条消息。'
// Resolve the provider before Send. In particular an explicit visual pick
// with Midscene must never turn into a cloud image request on reconnect.
export function browseChoice(gesture:BrowseGesture,caps:VisionCapabilities|undefined,textOnly:boolean):BrowseChoice{
  const intent=desktopBrowseIntent(gesture.goal)
  const visual=intent?.visual||intent?.visualRead
  const local=!!intent?.visual&&!!caps?.visionSupported
  if(gesture.view==='')return {mode:'text'}
  if(!allowsDesktopImage(gesture.goal))return visual?
    {mode:'text',blocked:'此请求不能使用截图，请直接告诉我链接上的文字。'}:{mode:'text'}
  if(!caps)return {mode:'text',blocked:'正在确认云电脑的看图能力…'}
  if(!caps.codexVisionSupported&&!local)return visual?
    {mode:'text',blocked:'当前服务不支持看图，请直接告诉我链接上的文字。'}:{mode:'text'}
  if(textOnly)return {mode:'text',toggle:'启用看图',blocked:visual?'按画面处理需要启用看图，也可以改用网页上的文字。':undefined}
  return {mode:local?'local':'codex',toggle:'仅文字'}
}

// Build a fresh one-turn request. Never copy an old image flag from a draft,
// nor silently change the provider when the visible preview no longer matches.
export function confirmBrowse(gesture:BrowseGesture,choice?:BrowseChoice,previewed?:BrowseChoice['mode']):BrowseGesture|undefined{
  if(!choice||choice.blocked||choice.mode!==previewed)return
  const {op,goal,view}=gesture
  const clean=view===undefined?{op,goal}:{op,goal,view}
  if(previewed!=='codex')return clean
  if(view!==''&&allowsDesktopImage(goal))return {...clean,image:true}
}

export function gesturePreview(gesture:BrowserGesture,choice?:BrowseChoice){
  if(gesture.op==='agent')return '由管家根据实际网页选择下一步'
  if('view' in gesture&&!gesture.view)return resumeDesktop
  if(gesture.op==='browse'){
    if(choice?.blocked)return choice.blocked
    const intent=desktopBrowseIntent(gesture.goal)
    if(intent?.videos)return '核对 '+intent.minPages+' 条抖音视频的播放状态和可见文案，仅向 Codex 提供过滤后的文字'
    if(choice?.mode==='local')return '本次仅用本机视觉模型查看链接区域截图，核对后打开一个链接'
    const image=choice?choice.mode==='codex':gesture.image
    if(intent?.visualRead)return image?'本次将网页局部截图和文字发给 Codex，仅查看当前页':'按画面回答需要启用看图。'
    if(intent?.visual)return image?'本次将网页局部截图和文字发给 Codex，核对后打开一个链接':'按画面选链接需要启用看图。'
    const scope=intent?.url?new URL(intent.url).hostname:'当前网站'
    return '在'+scope+'内浏览'+(intent?.canSearch?'，可向本站提交搜索词':'')+
      (image?'。本次将网页局部截图和文字发给 Codex':'。仅向 Codex 提供过滤后的文字')
  }
  if(gesture.op==='site'||gesture.op==='open')return '发送后用云电脑浏览器打开 '+new URL(gesture.url).hostname
  if(gesture.op==='observe')return gesture.target?'在云电脑当前网页查找并打开「'+gesture.target+'」':'读取云电脑当前网页'
  if(gesture.op==='assist')return '将问题和已过滤的当前网页信息交给 Codex'+(allowsPageNavigation(gesture.goal)?'，可打开一个站内链接':'')
  return {next:'在抖音切到下一条',previous:'在抖音切到上一条',inspect:'检查抖音播放状态'}[gesture.action]
}

export function gestureProgress(gesture:BrowserGesture){
  if(gesture.op==='agent')return '正在用云电脑操作并核实结果，你可以随时接管。'
  if('view' in gesture&&!gesture.view)return resumeDesktop
  if(gesture.op==='browse'){
    if(gesture.image)return '正在用 Codex 结合网页画面核对，你可以随时接管。'
    if(desktopBrowseIntent(gesture.goal)?.visual)return '正在本机定位画面中的链接。'
    return '正在云电脑中逐页核对，你可以随时接管。'
  }
  if(gesture.op==='observe')return gesture.target?'正在当前网页查找「'+gesture.target+'」…':'正在查看云电脑当前网页…'
  if(gesture.op==='assist')return '正在结合当前网页分析，你可以随时接管浏览器。'
  if(gesture.op==='feed')return '正在核对播放器…'
  return '正在云电脑中打开 '+new URL(gesture.url).hostname+'…'
}

function observedPage(page?:DesktopObservation,target?:string){
  if(!page||page.state==='stale')return '网页已变化，未能确认当前内容。请核对实时画面后重新发送。'
  if(page.state==='blocked')return '当前页面受限，无法继续读取或打开链接。请在云电脑浏览器中查看。'
  const clip=(text:string,limit:number)=>text.length>limit?text.slice(0,limit).toWellFormed()+'…':text
  const name=clip(target||page.target||'',40)
  const title=[clip(page.title.replace(/\s+/gu,' ').trim(),55),page.host].filter(Boolean).join(' · ')
  const opening=page.state==='opened'?'已打开「'+(name||page.title||'所选链接')+'」。':
    page.state==='missing'?'当前页没有找到「'+name+'」的匹配链接。':
    page.state==='ambiguous'?'当前页有多个「'+name+'」链接，请在画面中手动选择。':''
  const links=new Set(page.links.map(link=>link.label.replace(/\s+/gu,' ').trim()).filter(Boolean))
  // Prefer a sentence over a wall of fragments from menu bars. Keep the
  // exact labels whenever possible so the next turn can use their names.
  const lines=page.text.split(/\n/u).map(line=>line.replace(/\s+/gu,' ').trim())
    .filter(line=>line&&line!==page.title&&!links.has(line))
  const body=lines.find(line=>line.length>8&&/[，。；！,!?]|\.\s|[a-z]\.$/iu.test(line))??
    lines.find(line=>line.length>12&&line.split(/\s+/u).length<10)??(!links.size||lines.length<5?lines.join(' '):'')
  const excerpt=body?clip(body,108):!links.size?'当前页没有可读取的正文。':''
  const visible=[...links].slice(0,6)
  return [opening,title&&'当前网页 · '+title,excerpt,visible.length?'可见链接 · '+clip(visible.join('、')+(links.size>visible.length?'…':''),72):'']
    .filter(Boolean).join('\n')
}

export function browserReceipt(gesture:BrowserGesture,feed?:FeedResult,observation?:DesktopObservation,reply?:string){
  if(gesture.op==='agent')return reply?.trim()||'暂时没有取得操作结果，请核对云电脑画面。'
  if(gesture.op==='observe')return observedPage(observation,gesture.target)
  if(gesture.op==='assist'||gesture.op==='browse')return reply?.trim()||'暂时没有拿到分析结果，请核对当前网页。'
  if(gesture.op==='open')return '已在云电脑浏览器中打开 '+new URL(gesture.url).hostname+'。'
  const site=gesture.op==='site'
  if(site&&gesture.url!==douyin)return '已在云电脑浏览器中打开 '+new URL(gesture.url).hostname+'。'
  const opening=site?'已在云电脑浏览器中打开抖音。':''
  if(!feed)return opening+'尚未确认视频播放状态。'
  const note={
    verification:'页面需要验证，请在云电脑浏览器中手动完成后再检查播放状态。',
    login:'页面需要登录，请在云电脑浏览器中手动登录后再检查播放状态。',
    loading:'播放器还没就绪。稍后可以问我“现在在播放吗”。',
    unavailable:'未识别到可操作的单个播放器。请在云电脑浏览器里打开一条视频，再检查播放状态。',
    wrongPage:'当前无法确认抖音推荐页或视频页。请在云电脑浏览器中切回抖音。',
    unchanged:'没有确认切换到其他视频，已停止滚动。',
    paused:'视频处于暂停状态，请在云电脑浏览器中手动播放。',
    playing:'视频正在播放。'
  }[feed.state]
  if(!site&&gesture.action!=='inspect'&&(feed.state==='playing'||feed.state==='paused')){
    if(!feed.changed)return '没有确认切换到其他视频。'
    return (gesture.action==='next'?'已切到下一条。':'已切到上一条。')+note
  }
  if(gesture.op==='feed'&&gesture.action==='inspect'&&gesture.view&&(feed.state==='playing'||feed.state==='paused')&&
    observation?.state==='seen'&&observation.host==='www.douyin.com'){
    const text=observation.text.replace(/\s+/gu,' ').trim().slice(0,160).toWellFormed()
    if(text)return note+'\n网页可见文字 · '+text
  }
  return opening+note
}
