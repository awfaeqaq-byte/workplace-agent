import {containsSecretLike,linkCarriesCredential} from '../server/upstream/orca/support.ts'
import {fileName} from './workspace.ts'
import {hasMeetingAccess} from './meeting-links.ts'
import {indirect} from './companion.ts'
import {compareDraft,comparisonRequest,comparisonFollowup,type CompareRequest} from './web-comparison.ts'
import type {Turn,WebEvidence} from './chat.ts'
import type {WorkspaceState} from './workspace.ts'

export type WebIntent={kind:'open'|'search';target:string;siteName?:string}

const searchPages={
  'B 站':'https://search.bilibili.com/all',
  '小红书':'https://www.xiaohongshu.com/search_result',
} as const
export function nativeSearchSite(url:string){
  if(!URL.canParse(url))return
  const page=new URL(url)
  if(page.origin+page.pathname===searchPages.小红书+'/')return '小红书'
  return (Object.keys(searchPages) as (keyof typeof searchPages)[]).find(site=>searchPages[site]===page.origin+page.pathname)
}
export function nativeSearch(site:keyof typeof searchPages,query:string):WebIntent{
  return {kind:'open',target:searchPages[site]+'?keyword='+encodeURIComponent(query)}
}

export function webReview(turn:Turn):WebEvidence|'legacy'|undefined{
  if(!turn.workspace)return
  const evidence=turn.steps.at(-1)?.web
  if(evidence)return evidence
  // The wording of a previous answer cannot establish the active result list.
  if(turn.model==='本机浏览器'||turn.steps.some(s=>s.web||s.title==='已核对网页内容'))return 'legacy'
}

// Reconstruct only the user's literal term. A pasted search URL, the
// result page, and any additional actions are never copied into a retry.
function correctionDraft(text:string,site:WebEvidence['searchSite']){
  if(!site||text.includes('/'))return
  const task=webTask(text)
  const intent=task?.intent
  let term=task?.refine
  if(site==='百度'&&intent?.kind==='search')term=intent.target
  if(intent?.kind==='open'&&nativeSearchSite(intent.target)===site)
    term=new URL(intent.target).searchParams.get('keyword')??undefined
  if(!term)return
  const draft='改搜 '+term
  const parsed=webTask(draft)
  if(parsed?.refine===term&&Object.keys(parsed).length===1)return draft
}

// No page title, model response, URL or link is ever a draft. Only the last
// completed turn can request suggestions, and the server rechecks on send.
export function webChoices(turn:Turn,desk:WorkspaceState|null|undefined,ready:boolean,computer:boolean){
  const review=webReview(turn)
  const stop=(hint:string,drafts:string[]=[])=>({hint,drafts})
  if(!review)return stop('')
  if(!ready)return stop('切回已连接本机浏览器的普通对话后再继续。')
  if(!desk||desk.state==='closed'||desk.state==='error'||desk.id!==turn.workspace)
    return stop('原工作区未连接。请先打开电脑，核对浏览器画面。')
  if(desk.owner==='human')return stop(desk.mine?'你已接管。操作完成后请交还管家。':'其他窗口正在接管，请等待交还。')
  if(desk.state!=='idle'||desk.running)return stop('待工作区就绪后再核对网页。')
  const canRead=computer||turn.refs.length>0||turn.model==='本机浏览器'||review!=='legacy'&&review.state==='empty'
  const read=['重新读取当前页面']
  // A failed native search cannot silently send the same words elsewhere.
  // Offer only an editable draft using a literal span from this user's turn.
  if(review!=='legacy'&&review.automatic&&review.searchSite==='小红书'&&review.publicTopic&&
    (review.state==='login'||review.state==='incomplete')&&review.marker&&review.marker===desk.webStep&&review.epoch===desk.epoch&&
    turn.text.includes(review.publicTopic)&&!unsafeWebText(turn.text)){
    const target='小红书 '+review.publicTopic
    const draft='用百度搜 '+target+'，概括搜索结果'
    const parsed=webTask(draft)
    if(parsed?.intent?.kind==='search'&&parsed.intent.target===target&&parsed.summarize&&!parsed.result&&!parsed.file)
      return stop('可换用公开网页。发送后百度会收到搜索词。',[draft,...(review.state==='login'?[]:read)])
  }
  if(review!=='legacy'&&review.state==='login')return stop('请改用无需登录的公开来源。')
  if(review!=='legacy'&&review.state==='verification'){
    if(review.epoch===undefined||review.epoch>=desk.epoch)return stop('请亲自接管电脑，完成网站验证后交还管家。')
    if(canRead)return stop('交还后请先核对页面，原操作不会重复。',read)
  }
  if(!canRead)return stop('请先点击「使用电脑」，再读取当前页面。')
  if(review==='legacy')return stop('旧记录没有网页核对信息，请先重新读取。',read)
  if(!review.marker||desk.webStep!==review.marker||review.epoch!==desk.epoch||review.state==='changed')
    return stop('当前画面需要重新核对，原有序号已停用。',read)
  if(review.state==='incomplete')return stop('请先核对当前画面，不会重复上次操作。',read)
  if(review.state==='empty'){
    const draft=review.scope==='results'&&!turn.refs.length&&correctionDraft(turn.text,review.searchSite)
    return draft?stop('修改后再发送，只重新搜索。',[draft,...read]):stop('请重新指定站点和搜索词。',read)
  }
  if(!turn.refs.length)return stop('本轮没有网页依据，请先重新读取。',read)
  const compare=review.canCompare&&!review.comparison?[compareDraft]:[]
  if(review.scope==='results'){
    const choices=[1,2,3].filter(n=>review.available?.includes(n)).map(n=>'打开第 '+n+' 条')
    return choices.length?stop(review.comparison?'':'本页只列出当前可见的标题。',[...compare,...choices]):stop('暂未找到可核对的结果链接。',read)
  }
  if(review.scope==='unread')return stop('暂时没有读到可用文字。',read)
  const drafts:string[]=[...compare]
  if(review.canReturn&&review.selected){
    drafts.push('返回搜索结果')
    if(review.next===review.selected+1&&review.next<=3)drafts.push('看下一条')
  }
  // Avoid “当前页面” here. A draft may sit in the composer across a change
  // of ownership, and a summary must still require the receipt at send time.
  if(review.state!=='choose'&&!review.comparison)drafts.push(review.scope==='videoPage'?'往下翻一页':'总结网页内容')
  return stop('',drafts)
}

const polite=/^(?:请(?:你)?|麻烦(?:你)?|劳烦(?:你)?)?\s*(?:帮我|替我|给我)?\s*/
const browser=/^(?:(打?开|启动|在|用|使用|通过)\s*(?:一下|一个|个)?\s*)?(?:浏览器|网页|网址|网站)(?:上|里|中)?\s*/
const next=/^[,，]?\s*(?:然后|并且|并|再)?\s*/
const site=/^(?:在|到|去|上|用|使用|进入|访问|打?开)?\s*(?:b\s*站|哔哩哔哩|bilibili)(?:\s*(?:官网|首页))?(?:上|里|内|中)?\s*/i
const redNote=/^(?:在|到|去|上|用|使用|进入|访问|打?开)?\s*(?:小红书|xiaohongshu)(?:\s*(?:官网|首页))?(?:上|里|内|中)?\s*/i
const baiduSearch=/^(?:使用|用|在|通过|打?开)?\s*百度(?:上|里)?\s*(?=[,，]?\s*(?:搜|检索))/
const search=/^(?:上网|联网|在线|在网上|网上)?\s*(?:搜索|搜搜|搜|检索)(?:一下|一搜|下)?\s*[:：]?\s*/i
const open=/^(?:打?开|访问|进入|前往|浏览|点开)(?:一下)?\s*[:：]?\s*/
// Use one directory for exact navigation and for checking a proposed tool
// destination. A name embedded in another domain is not a platform mention.
function homepage(url:string,alias:RegExp,suffix='官网|首页|主页'){
  const name=new RegExp('^(?:'+alias.source+')'+(suffix?'(?:\\s*(?:'+suffix+'))?':'')+'$','iu')
  const mention=new RegExp('(?<![./@-])(?:'+alias.source+')(?![./@-])','iu')
  const host=new URL(url).hostname
  const matchesHost=(value:string|undefined)=>value===host||value===host.replace(/^www\./,'')
  return {url,name,mention,matchesHost}
}
const homepages=[
  homepage('https://www.douyin.com/',/抖音|\b(?:douyin|dy)\b/iu,'官网|首页|主页|网页版|推荐页?'),
  homepage('https://www.kuaishou.com/',/快手|\bkuaishou\b/iu,'官网|首页|主页|网页版'),
  homepage('https://www.xiaohongshu.com/',/小红书|\bxiaohongshu\b/iu),
  homepage('https://www.bilibili.com/',/b\s*站|哔哩哔哩|\bbilibili\b/iu),
  homepage('https://www.baidu.com/',/百度|\bbaidu\b/iu,''),
  homepage('https://www.bing.com/',/必应|\bbing\b/iu,''),
  homepage('https://zh.wikipedia.org/',/维基百科|\bwikipedia\b/iu,''),
]
export function isKnownHomepage(url:string):boolean{
  return homepages.some(site=>site.url===url)
}
function namedHomepage(target:string){
  return homepages.find(site=>site.name.test(target))?.url
}
// Only validate a proposed destination. In “在百度搜索快手”, the query
// cannot grant permission to open or send keywords to a second platform.
export function destinationText(goal:string){
  // Keep URLs intact even if their hostname or path includes "search".
  for(const match of goal.matchAll(/(?:https?:\/\/|(?:[a-z0-9-]+\.)+[a-z]{2,}(?=\/))[^\s，。？！,!「」“”]+|(搜(?!狐|狗)|检索|查找|查询|\bsearch\b(?!\.))/giu)){
    if(match[1])return goal.slice(0,match.index).trim()
  }
  return goal.trim()
}
function siteScope(goal:string){
  const scope=destinationText(goal).replace(polite,'').replace(/^(?:在|到|用|通过|使用|打?开|访问|进入|前往|浏览)\s*/u,'')
  if(/:\/|[a-z0-9-]\.[a-z]/i.test(scope)){
    const address=/^(?:https:\/\/)?([a-z0-9.-]+)\/?$/i.exec(scope)?.[1].toLowerCase()
    return {sites:homepages.filter(site=>site.matchesHost(address)),address,restricted:true}
  }
  const sites=homepages.filter(site=>site.mention.test(scope))
  return {sites,restricted:sites.length>0}
}
export function matchesSearchSite(goal:string,host:string|undefined){
  const {sites,restricted,address}=siteScope(goal)
  return !restricted||!!host&&host===address||sites.some(site=>site.matchesHost(host))
}
export function proposedHomepage(goal:string,target:string){
  // Match the entire HTTPS root before URL parsing can discard credentials,
  // default ports, empty query strings or dot segments.
  const host=/^https:\/\/([a-z0-9.-]+)\/?$/i.exec(target)?.[1].toLowerCase()
  return siteScope(goal).sites.find(site=>site.name.test(target)||site.matchesHost(host))?.url
}
const unsafe=/[\p{Cc}\p{Cf}]|(?:凭据|隐私|机密|内部|内网|客户|合同|工作区|手机号|邮箱|身份证|银行卡|验证码|口令|密码|令牌|密钥)|\d{8,}|(?:cookie|bearer|passw(?:or)?d|token|secret|api[_ -]?key|private[_ -]?key)/iu
const additionalAction=/然后|接着|同时|再(?:去|帮|给|点|把|将|告诉|做|看)|并|以及|截图|打开|点开|点击|播放|下载|保存|写入|登录|注册|发送|发给|转发|翻译|总结|概括|归纳|读取|这句话|取消|停止|别|不许|以后|每天|定时|提醒|搜一下|搜索|检索/
const complex=/^(?:框|按钮|引擎|结果)|\b(?:then|and|open|search|save|click)\b/i

// Keep chat, manual navigation, action candidates and network redirects on
// the same invitation guard, including encoded and protocol-less addresses.
export const privateWebInput=hasMeetingAccess
export const meetingBoundary='这是会议邀请或入会信息。请在会议管家中核对，不会交给网页浏览器。'
export function unsafeWebText(text:string){
  return !text.isWellFormed()||text.length>2048||unsafe.test(text)||containsSecretLike(text)||privateWebInput(text)
}

// Only consume complete navigation requests. In particular, an introductory
// reminder about the assistant's browser is not a general license to discard
// text before a comma, or to treat a quoted instruction as an action.
const browserReminder=/^(?:你(?:的)?|管家的)(?:(?:这台)?云电脑(?:上|里面?|中)?)?(?:不是|不就)?有(?:一个|个)?(?:专属)?浏览器(?:吗|么|嘛)?[，,？?]/
const inBrowser=/^(?:在|用|使用|通过|打开|启动)?(?:(?:你的?|管家的)?云电脑(?:上|里面?|中)?(?:的?(?:专属)?浏览器)?|(?:你的?|管家的)?(?:专属)?浏览器|网页)(?:上|里面?|中)?[，,]?(?:然后|再)?/
const feedAction=/^(?:去)?(?:刷(?:一?刷|一?下|一?会儿?)?|逛(?:一?逛|一?下)?|看(?:一?看|一?下)|浏览(?:一下)?|访问|进入|前往|点开|打?开(?:一下)?)(.+)$/
const siteEnding=/(?:看看|看下|看一下|刷一?刷|不就(?:行|可以)了|就行了?)?[吧呀啊呗]?[。！？!?]?$/u
function siteRequest(text:string){
  const line=text.replace(/\s+/gu,'')
  const reminder=browserReminder.test(line)
  let request=line.replace(browserReminder,'').replace(/^你(?=帮我|给我|替我|打开|刷|逛|看看)/,'').replace(polite,'')
  if(reminder)request=request.replace(/^(?:在里面?|在这里|用它|用这个)/,'')
  const modal=request.match(/^(?:你)?(?:能不能|可不可以|能否|可以|能)(帮我|替我|给我)?/)
  if(modal)request=request.slice(modal[0].length)
  // “能不能打开 B 站” is a capability question. Require a task qualifier.
  if(modal&&!modal[1]&&!/刷(?:下|一下|一刷)|看看|看一下|逛逛/.test(request)&&
    !(/能不能|可不可以/.test(modal[0])&&/^(?:刷|逛)/.test(request)))return
  const via=request.match(inBrowser)
  if(via)request=request.slice(via[0].length).replace(polite,'')
  const direct=request.match(feedAction)
  const visit=request.match(/^(?:去|上|到)(.+?)(?:看一?看|刷(?:一?下|一?刷|几个视频)|逛一?逛)[吧呀啊]?[。！？!?]?$/u)
  const name=visit?.[1]??direct?.[1].replace(siteEnding,'')??(via?.[0].startsWith('打开')?request.replace(siteEnding,''):'')
  if(name)return namedHomepage(name)
}

export function publicSiteRequest(text:string):string|undefined{
  if(!unsafeWebText(text))return siteRequest(text)
}

function destination(value:string){
  const known=namedHomepage(value)
  if(known)return known
  // Match a whole address, never a URL buried in other instructions. DNS,
  // redirects and final network permissions remain the workspace's job.
  if(!/^(?:https?:\/\/|(?:[a-z0-9-]+\.)+(?:com|org|net|cn|edu|gov|hk|io|dev|app|ai|info|me|co|uk|jp|fr|de|us|tv|wiki)(?=\/|$))/i.test(value)||
    /[\s\\<>"'“”，。；！？、@]/u.test(value))return null
  try{
    const url=new URL(/^https?:\/\//i.test(value)?value:'https://'+value)
    if(!url.hostname.includes('.')||url.port||/(?:^|\.)(?:\d+|local|localhost|internal|private|test|intranet|lan|corp|onion|invalid)$/i.test(url.hostname))return null
    const decoded=decodeURIComponent(url.href)
    if(linkCarriesCredential(url.href)||privateWebInput(url.href)||unsafe.test(decoded)||additionalAction.test(decoded)||
      /[?#&](?:code|ticket|key|sessionid|sid)=/i.test(decoded))return null
    return url.href
  }catch{return null}
}

// Narrow shortcut for a single explicit action. Do not extract a command
// from a longer message or infer a search term from previous turns.
export function webIntent(text:string):WebIntent|null{
  if(unsafeWebText(text))return null
  const homepage=siteRequest(text)
  if(homepage)return {kind:'open',target:homepage}
  const line=text.trim().replace(/[。！!]$/,'').trim().replace(polite,'')
  const via=line.match(browser)
  const action=via?line.slice(via[0].length).replace(next,'').replace(polite,''):line
  const bilibili=action.match(site)
  const xhs=action.match(redNote)
  const engine=action.match(baiduSearch)
  const prefix=bilibili??xhs??engine
  const queryAction=prefix?action.slice(prefix[0].length).replace(next,'').replace(polite,''):action
  const verb=queryAction.match(search)
  if(verb){
    const target=queryAction.slice(verb[0].length).trim().replace(/^(?:“([^”]+)”|"([^"]+)"|「([^」]+)」)$/u,'$1$2$3')
    const topic=/^会议(?:总结|纪要|摘要)(?:模板|工具|格式|软件|教程|范文|开源项目)?$/.test(target)
    if(!target||target.length>300||!topic&&(indirect(target)||additionalAction.test(target))||complex.test(target)||
      !/^[\p{L}\p{N}][\p{L}\p{N} .+#_-]*$/u.test(target))return null
    if(bilibili||xhs)return nativeSearch(bilibili?'B 站':'小红书',target)
    // An exact known site name is a navigational query. Expose the resolved
    // domain before sending and keep an explicit engine request literal.
    const match=!engine&&namedHomepage(target)
    return match?{kind:'open',target:match,siteName:target}:{kind:'search',target}
  }
  const navigate=action.match(open)
  if(!navigate&&!via?.[1]?.endsWith('开'))return null
  const target=destination(action.slice(navigate?.[0].length??0))
  return target?{kind:'open',target}:null
}

// A complete, ordered request. Each clause is consumed once. In particular,
// never turn "search X, then do an unsupported thing" into an outbound query.
export type WebTask={
  compare?:CompareRequest
  intent?:WebIntent
  refine?:string
  result?:number
  returnResults?:true
  nextResult?:true
  chooseAnother?:true
  view?:'title'|'text'|'results'
  scroll?:'up'|'down'
  current?:true
  summarize?:true
  file?:string
}

export function localSearchSite(url:string){
  if(!URL.canParse(url))return
  const page=new URL(url)
  if(page.origin==='https://www.bilibili.com')return 'B 站'
  if(page.origin==='https://www.xiaohongshu.com'&&page.pathname==='/')return '小红书'
  if(page.origin==='https://www.baidu.com'&&(page.pathname==='/'||page.pathname==='/s'))return '百度'
  return nativeSearchSite(url)
}
function unranked(intent:WebIntent|undefined){
  return intent?.kind==='open'&&(!nativeSearchSite(intent.target)||!new URL(intent.target).searchParams.get('keyword'))
}
const again=/^(?:再|改|接着|继续|换个词|换个关键词|站内|在这里面?|在里面|在里边|在这个网站[里内]?|在当前站点|在站内)\s*(?:再)?\s*((?:搜索|搜|检索).+)$/u
const continuation=/^(?:再|接着|继续)(?=(?:打?开|点开|点击|查看|看|读一下|总结|概括|向上|向下|往上|往下))/
const backToList=/^(?:返回|回到|退回)(?:到)?(?:刚才的|刚刚的)?(?:搜索结果页?|结果列表|搜索列表|上一页|上个页面)$|^返回$/
const another=/^(?:换一?(?:个|条)(?:看看)?|换个结果)$/
const following=/^(?:换|换到|看|查看|看一下|看看|打开|点开)下一(?:个|条)(?:结果|搜索结果|视频|网页|链接|文章)?$/
const currentPage=/当前|这个(?:页面|网页)|此页|重新读取/
// Inspect a connector once, then trim its suffix. Adjacent optional
// whitespace groups in a single lookahead cause expensive backtracking on
// long pasted input, and blindly splitting would also lose quoted queries.
const taskStart=/^(?:(?:打?开|进入|访问|点开|点击|查看|看看|看一下|看下|看|读一下)\s*第|读取|读一下|阅读|看看|看下|查看|告诉我|列出|展示|显示|往[上下]|向[上下]|[上下]翻|[上下]滑|总结|概括|归纳|保存|另存|存为|写入|把|将)/
function clauses(line:string){
  const parts:string[]=[]
  let start=0
  for(const m of line.matchAll(/[，,。；;]|然后|之后|接着|并且|并|再/g)){
    if(m.index<start)continue
    const tail=line.slice(m.index+m[0].length).trimStart().replace(/^(?:然后|之后|接着|并且|并|再)/,'').trimStart().replace(polite,'').replace(continuation,'')
    if(!taskStart.test(tail))continue
    parts.push(line.slice(start,m.index).trim())
    if(parts.length>=5)return []
    start=line.length-tail.length
  }
  return [...parts,line.slice(start).trim()]
}
const ranked=/^(?:再|继续)?(?:打?开|点开|点击|进入|访问|查看|看看|看一下|看下|看|读一下)\s*第\s*([一二三123])\s*(?:条|个|项)(?:搜索结果|结果|链接|视频|网页|页面|文章)?\s*(.*)$/
const readClause=/^(?:重新)?(?:读取|读一下|阅读|读|看看|看下|查看|告诉我|列出|展示|显示)(?:一下)?\s*(?:(?:这个|该|当前|此|刚才打开的|刚打开的)?(?:网页|页面|首页|页|视频|文章))?(?:的)?(标题|正文|内容|简介|标题和(?:正文|简介|内容)|标题与(?:正文|简介|内容)|看到了什么|前三条(?:结果|标题|搜索结果)?|搜索结果|结果标题|结果)?$/
const summaryClause=/^(?:总结|概括|归纳)(?:一下)?(?:这个|该|当前|此)?(?:页面|网页|页|视频|文章|搜索结果)?(?:的)?(?:可见)?(?:内容|要点|正文)?$/
const saveClause=/^(?:(?:把|将)(标题和正文|网页内容|标题|正文|内容|结果|摘要))?(?:保存为|另存为|写入|存为)\s*[:：]?\s*([\p{L}\p{N}_][\p{L}\p{N}_. ()-]{0,94}\.(?:txt|md))$/iu

export function webTask(text:string,previous?:Turn):WebTask|null{
  if(unsafeWebText(text))return null
  const line=text.trim().replace(/[。！!]$/,'').trim().replace(polite,'')
  const compare=comparisonRequest(line)
  if(compare)return {compare}
  const last=previous?.workspace&&previous.model==='本机浏览器'?previous.steps.at(-1)?.web:undefined
  if((last?.comparison||last?.comparisonQuestion)&&comparisonFollowup(line))return {compare:'unsupported'}
  if(another.test(line))return {chooseAnother:true}
  const normalized=line.replace(continuation,'').replace(/(?:阅读完|读完|看完)((?:(?:当前|这个|此|该)?(?:页面|网页|文章|视频))?)(?:以后|之后|后)(?=(?:请)?(?:帮我)?(?:总结|概括|归纳))/g,'读取$1，然后')
  const parts=clauses(normalized)
  if(!line||!parts.length)return null
  const task:WebTask={}
  const first=webIntent(parts[0])
  if(first){task.intent=first;parts.shift()}
  else if(backToList.test(parts[0])){task.returnResults=true;parts.shift()}
  else if(following.test(parts[0])){task.nextResult=true;parts.shift()}
  else{
    const refinement=parts[0].match(again)
    if(refinement){
      // Use the literal-query parser here. The destination comes only from
      // the prior verified page and is resolved independently by the server.
      const literal=webIntent('用百度'+refinement[1])
      if(literal?.kind!=='search'||/^(?:这个|那个|它|刚才的|上面的|之前的|相同的|同样的|刚才那个|这里的内容)$/.test(literal.target))return null
      task.refine=literal.target
      parts.shift()
    }
  }
  let phase=task.nextResult?1:0
  for(let part of parts){
    const ordinal=part.match(ranked)
    if(ordinal){
      if(phase!==0)return null
      // An ordinal makes a full site name a literal search, not a shortcut
      // to the site's homepage, where no ordered search results exist.
      if(task.intent?.siteName)task.intent={kind:'search',target:task.intent.siteName}
      if(unranked(task.intent))return null
      task.result='一二三123'.indexOf(ordinal[1])%3+1
      phase=1
      part=ordinal[2]
      if(!part)continue
    }
    if(phase===0&&/^(?:(?:向|往)?[上下](?:翻|滚动|滚|滑动|滑)(?:页面|网页)?(?:一下|一页|一屏)?)$/.test(part)){
      task.scroll=part.includes('下')?'down':'up'
      phase=1
      continue
    }
    const reading=part.match(readClause)
    if(phase<2&&reading){
      task.view=reading[1]==='标题'?'title':/结果|前三条/.test(reading[1]??'')?'results':'text'
      if(task.view==='results'&&(task.result||task.nextResult||unranked(task.intent)))return null
      if(!task.intent&&!task.refine&&!task.result&&!task.scroll&&!task.returnResults&&!task.nextResult&&currentPage.test(part))task.current=true
      phase=2
      continue
    }
    if(phase<3&&summaryClause.test(part)){
      if(!task.intent&&!task.refine&&!task.result&&!task.scroll&&!task.returnResults&&!task.nextResult&&currentPage.test(part))task.current=true
      task.summarize=true
      phase=3
      continue
    }
    const saving=part.match(saveClause)
    if(phase<4&&(phase||task.intent||task.refine)&&saving&&fileName(saving[2])){
      if(saving[1]==='摘要')task.summarize=true
      else if(saving[1]==='标题'){
        if(task.summarize)return null
        task.view='title'
      }else if(saving[1]&&saving[1]!=='结果'){
        if(task.summarize)return null
        task.view='text'
      }
      task.file=saving[2]
      phase=4
      continue
    }
    return null
  }
  return task
}
