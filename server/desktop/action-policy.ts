import {desktopAddress} from '../../shared/desktop.ts'
import {destinationText,matchesSearchSite,proposedHomepage,unsafeWebText} from '../../shared/web-intent.ts'
import {desktopSearchHost,publicSearchTarget} from './search.ts'
import type {AgentCall} from './agent-protocol.ts'

const quoted=/^\s*(?:(?:请你?|帮我|麻烦你?|我想让你|把|将)\s*)*(?:[“「『‘"']|(?:翻译|转述|引用|改写|解释)(?:一下)?\s*[“「『‘"'：:])/u
const refusal=/(?:(?<!要)不要|禁止|(?<!用)不用|无需|不许|不准|(?<!需)不需要|(?<!分)别|请勿)\s*(?:再|主动|直接|去)?\s*/gu
const navigation:AgentCall['action'][]=['click','search','open','back','scroll','next','previous']
const effectRefusals:[RegExp,AgentCall['action'][]][]=[
  [/^(?:截|传图|发图|看图|用图|视觉)/u,['screenshot']],
  [/^(?:搜索?|检索)/u,['search']],
  [/^(?:点击?|打开链接)/u,['click']],
  [/^(?:滚动|翻页)/u,['scroll','next','previous']],
  [/^切换/u,['next','previous','open']],
  [/^跳转/u,navigation],
  [/^(?:跟进|追踪)/u,['watch']],
]

// A refusal of an individual action (e.g. a screenshot) doesn't withdraw
// permission for unrelated operations. Never use quoted commands as grants.
export function declinesAction(goal:string,action:AgentCall['action']){
  if(quoted.test(goal)||/(?:仅|只)(?:需|要)?(?:解释|聊天|对话)|\b(?:do not|don't|never)\b/iu.test(goal))return true
  if(navigation.includes(action)&&/(?:只|仅)(?:读|(?:看|查看)\s*(?:当前|本页|眼前|这个页|页面|网页))|read.only/iu.test(goal))return true
  for(const match of goal.matchAll(refusal)){
    const verb=goal.slice(match.index+match[0].length)
    const restricted=effectRefusals.find(([pattern])=>pattern.test(verb))
    if(restricted){
      if(restricted[1].includes(action))return true
      continue
    }
    // Preferences like "不要太长" aren't a refusal of a tool.
    if(/^(?:看|读|查|动|打开|刷|联网|上网|访问|浏览|操作|执行|运行|(?:使用|调用|用)?(?:云?电脑|工具|终端|浏览器))/u.test(verb))return true
  }
  return false
}

// Split at new instructions so a search term cannot itself grant a site.
// A second explicit destination can appear after the first search.
function scopes(goal:string){
  return goal.replace(/[“「『‘"'][^”」』’"']*[”」』’"']/gu,' ')
    .split(/[，,。；！\n]|(?=(?:然后|接着|再|同时)(?:到|在|用|去|看|打开|访问|浏览|前往))/u)
    .filter(part=>!quoted.test(part)).map(part=>{
      const clause=part.trim().replace(/^(?:先|然后|接着|再|同时)\s*/u,'')
      const site=destinationText(clause)
      return {site,search:site!==clause}
    })
}

function canonicalAddress(text:string){
  if(!text.includes('.')||unsafeWebText(text))return
  try{return desktopAddress(text)}catch{return}
}

export function desktopDestination(goal:string,target:string):string|undefined{
  if(!target||target.trim()!==target||declinesAction(goal,'open'))return
  // An unscoped web enquiry can switch away from an unrelated open tab.
  // Only a fixed search homepage is added, never a model-supplied URL.
  if(!declinesAction(goal,'search')&&!searchSites(goal).length&&/上网|联网|网上|全网|搜|检索|公开资料|web search/iu.test(goal)){
    const home=proposedHomepage('必应',target)
    if(home)return home
  }
  const address=canonicalAddress(target)
  for(const {site} of scopes(goal)){
    const home=proposedHomepage(site,target)
    if(home)return home
    if(!address)continue
    for(const token of site.split(/\s+/u)){
      const literal=token.replace(/^(?:请|帮我|请帮我)?(?:打开|访问|浏览|前往)(?:一下)?(?:网址|网页|网站)?/u,'')
      if(canonicalAddress(literal)===address)return address
    }
  }
}

function searchSites(goal:string){
  const named=scopes(goal).filter(({site})=>!matchesSearchSite(site,undefined))
  return named.some(s=>s.search)?named.filter(s=>s.search):named
}

// Bootstrap an explicit search action without first loading a homepage.
// Do not silently send site-specific terms to the general search engine.
export function initialSearchHost(goal:string){
  if(declinesAction(goal,'search')||declinesAction(goal,'open'))return
  const sites=searchSites(goal)
  if(!sites.length)return 'www.bing.com'
  const hosts=['www.bing.com','www.baidu.com','www.bilibili.com','www.xiaohongshu.com','www.douyin.com']
    .filter(host=>sites.some(({site})=>matchesSearchSite(site,host)))
  if(hosts.length===1)return hosts[0]
}

export function initialSearchAddress(goal:string,call:AgentCall){
  const host=initialSearchHost(goal)
  if(call.action!=='search'||!host||!validDesktopSearch(goal,call.target,host,call))return
  const term=encodeURIComponent(call.target)
  if(host==='www.bing.com')return 'https://www.bing.com/search?q='+term
  if(host==='www.baidu.com')return 'https://www.baidu.com/s?wd='+term
  if(host==='www.douyin.com')return 'https://www.douyin.com/search/'+term
  return publicSearchTarget('https://'+host+'/',call.target)
}

// A cross-site read requires an actual visible link. The observer validates
// the public address and stable DOM node, and pins the exact GET separately.
// Never turn query strings, tracking tokens or a page instruction into
// a new off-site request. The destination cannot grant further external hops.
export function externalReading(goal:string,from:string){
  if(declinesAction(goal,'click')||/(?:仅|只)(?:限|看|查|用|在|打开)|站内|不(?:要)?(?:离开|跨站)|stay on/iu.test(goal))return
  const page=new URL(from)
  const results=page.protocol==='https:'&&(
    page.hostname==='www.bing.com'&&page.pathname==='/search'&&page.searchParams.has('q')||
    page.hostname==='www.baidu.com'&&page.pathname==='/s'&&page.searchParams.has('wd'))
  const destinations=scopes(goal).filter(({site})=>!matchesSearchSite(site,undefined))
  const canReadResults=results&&(!destinations.length||destinations.some(({site})=>matchesSearchSite(site,page.hostname)))
  return (url:URL)=>{
    if(url.protocol!=='https:'||url.search||url.hash||url.username||url.password||url.port||
      url.href.length>512||unsafeWebText(decodeURIComponent(url.href))||
      /[a-z0-9_-]{36,}|%[0-9a-f]{2}|[\\@?#&=]/iu.test(decodeURIComponent(url.href)))return false
    return canReadResults||destinations.some(({site})=>matchesSearchSite(site,url.hostname))
  }
}

function eligibleSearch(goal:string,target:string,host:string){
  if(!host||!target||target.length>80||target!==target.trim()||declinesAction(goal,'search')||
    !/^[\p{L}\p{N} ·_+%()-]+$/u.test(target)||!/[\p{L}\p{N}]/u.test(target)||
    unsafeWebText(target.normalize('NFKC'))||unsafeWebText(goal.replace(/[\r\n\t]/g,' ')))return false
  // "Open A, search B" grants navigation to both but search only to B.
  const sites=searchSites(goal)
  return !sites.length||sites.some(({site})=>matchesSearchSite(site,host)||matchesSearchSite(site,desktopSearchHost(host)))
}

const words=new Intl.Segmenter('zh-CN',{granularity:'word'})
function usesGoalWords(goal:string,target:string){
  const source=goal.normalize('NFKC').toLowerCase()
  const terms=[...words.segment(target.normalize('NFKC').toLowerCase())].filter(term=>term.isWordLike)
  return terms.length>0&&terms.every(term=>source.includes(term.segment))
}

// An opaque proposal retains the original call object inside AgentSession.
// Copying its fields over HTTP or changing the host never grants a rewrite.
const rewrites=new WeakMap<AgentCall,{goal:string;target:string;host:string}>()
export function validDesktopSearch(goal:string,target:string,host:string,call?:AgentCall):boolean{
  if(!eligibleSearch(goal,target,host))return false
  if(usesGoalWords(goal,target))return true
  const proof=call?.action==='search'&&call.target===target?rewrites.get(call):undefined
  return proof?.goal===goal&&proof.target===target&&proof.host===host
}

export async function prepareDesktopSearch(goal:string,call:AgentCall,host:string,alternatives:()=>Promise<string[]>){
  if(call.action!=='search'||!eligibleSearch(goal,call.target,host))return
  if(usesGoalWords(goal,call.target))return call
  // Only the goal-only model supplies new words. The browser model can
  // prefer one of its suggestions but cannot append text to it.
  const choices=(await alternatives()).filter(term=>eligibleSearch(goal,term,host))
  const target=choices.find(term=>term===call.target)??choices[0]
  if(!target)return
  const selected=Object.freeze({action:'search' as const,target})
  rewrites.set(selected,{goal,target,host})
  return selected
}
