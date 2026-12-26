import {containsSecretLike,linkCarriesCredential} from '../server/upstream/orca/support.ts'
import {fileName} from './workspace.ts'
import {hasMeetingAccess} from './meeting-links.ts'
import {indirect} from './companion.ts'

export type WebIntent={kind:'open'|'search';target:string;siteName?:string}

const polite=/^(?:请(?:你)?|麻烦(?:你)?|劳烦(?:你)?)?\s*(?:帮我|替我|给我)?\s*/
const browser=/^(?:(打?开|启动|在|用|使用|通过)\s*(?:一下|一个|个)?\s*)?(?:浏览器|网页|网址|网站)(?:上|里|中)?\s*/
const next=/^[,，]?\s*(?:然后|并且|并|再)?\s*/
const site=/^(?:在|到|去|上|用|使用|进入|访问|打?开)?\s*(?:b\s*站|哔哩哔哩|bilibili)(?:\s*(?:官网|首页))?(?:上|里|内|中)?\s*/i
const baiduSearch=/^(?:使用|用|在|通过|打?开)?\s*百度(?:上|里)?\s*(?=[,，]?\s*(?:搜|检索))/
const search=/^(?:上网|联网|在线|在网上|网上)?\s*(?:搜索|搜搜|搜|检索)(?:一下|一搜|下)?\s*[:：]?\s*/i
const open=/^(?:打?开|访问|进入|前往|浏览|点开)(?:一下)?\s*[:：]?\s*/
const homepages:[RegExp,string][]=[
  [/^(?:b\s*站|哔哩哔哩|bilibili)(?:\s*(?:官网|首页|主页))?$/i,'https://www.bilibili.com/'],
  [/^(?:百度|baidu)$/i,'https://www.baidu.com/'],
  [/^(?:必应|bing)$/i,'https://www.bing.com/'],
  [/^(?:维基百科|wikipedia)$/i,'https://zh.wikipedia.org/'],
]
const unsafe=/[\p{Cc}\p{Cf}]|(?:凭据|隐私|机密|内部|内网|客户|合同|工作区|手机号|邮箱|身份证|银行卡|验证码|口令|密码|令牌|密钥)|\d{8,}|(?:cookie|bearer|passw(?:or)?d|token|secret|api[_ -]?key|private[_ -]?key)/iu
const additionalAction=/然后|接着|同时|再(?:去|帮|给|点|把|将|告诉|做|看)|并|以及|截图|打开|点开|点击|播放|下载|保存|写入|登录|注册|发送|发给|转发|翻译|总结|概括|归纳|读取|这句话|取消|停止|别|不许|以后|每天|定时|提醒|搜一下|搜索|检索/
const complex=/^(?:框|按钮|引擎|结果)|\b(?:then|and|open|search|save|click)\b/i

// Keep chat, manual navigation, action candidates and network redirects on
// the same invitation guard, including encoded and protocol-less addresses.
export const privateWebInput=hasMeetingAccess
export const meetingBoundary='这是会议邀请或入会信息。请在会议管家中核对，不会交给网页浏览器。'

function destination(value:string){
  const known=homepages.find(([name])=>name.test(value))
  if(known)return known[1]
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
  if(!text.isWellFormed()||text.length>2048||unsafe.test(text)||containsSecretLike(text)||privateWebInput(text))return null
  const line=text.trim().replace(/[。！!]$/,'').trim().replace(polite,'')
  const via=line.match(browser)
  const action=via?line.slice(via[0].length).replace(next,'').replace(polite,''):line
  const bilibili=action.match(site)
  const engine=action.match(baiduSearch)
  const prefix=bilibili??engine
  const queryAction=prefix?action.slice(prefix[0].length).replace(next,'').replace(polite,''):action
  const verb=queryAction.match(search)
  if(verb){
    const target=queryAction.slice(verb[0].length).trim().replace(/^(?:“([^”]+)”|"([^"]+)"|「([^」]+)」)$/u,'$1$2$3')
    const topic=/^会议(?:总结|纪要|摘要)(?:模板|工具|格式|软件|教程|范文|开源项目)?$/.test(target)
    if(!target||target.length>300||!topic&&(indirect(target)||additionalAction.test(target))||complex.test(target)||
      !/^[\p{L}\p{N}][\p{L}\p{N} .+#_-]*$/u.test(target))return null
    if(bilibili)return {kind:'open',target:'https://search.bilibili.com/all?keyword='+encodeURIComponent(target)}
    // An exact known site name is a navigational query. Expose the resolved
    // domain before sending and keep an explicit engine request literal.
    const match=!engine&&homepages.find(([name])=>name.test(target))
    return match?{kind:'open',target:match[1],siteName:target}:{kind:'search',target}
  }
  const navigate=action.match(open)
  if(!navigate&&!via?.[1]?.endsWith('开'))return null
  const target=destination(action.slice(navigate?.[0].length??0))
  return target?{kind:'open',target}:null
}

// A complete, ordered request. Each clause is consumed once. In particular,
// never turn "search X, then do an unsupported thing" into an outbound query.
export type WebTask={
  intent?:WebIntent
  refine?:string
  result?:number
  view?:'title'|'text'|'results'
  scroll?:'up'|'down'
  current?:true
  summarize?:true
  file?:string
}

export function localSearchSite(url:string){
  if(!URL.canParse(url))return
  const page=new URL(url)
  if(page.origin==='https://search.bilibili.com'&&page.pathname==='/all'||page.origin==='https://www.bilibili.com')return 'B 站'
  if(page.origin==='https://www.baidu.com'&&(page.pathname==='/'||page.pathname==='/s'))return '百度'
}
const again=/^(?:再|改|接着|继续|换个词|换个关键词|站内|在这里|在这个网站|在当前站点|在站内)\s*(?:再)?\s*((?:搜索|搜|检索).+)$/u
// Inspect a connector once, then trim its suffix. Adjacent optional
// whitespace groups in a single lookahead cause expensive backtracking on
// long pasted input, and blindly splitting would also lose quoted queries.
const taskStart=/^(?:(?:打?开|进入|访问|点开|点击|查看|看看|看下|读一下)\s*第|读取|读一下|阅读|看看|看下|查看|告诉我|列出|展示|显示|往[上下]|向[上下]|[上下]翻|[上下]滑|总结|概括|归纳|保存|另存|存为|写入|把|将)/
function clauses(line:string){
  const parts:string[]=[]
  let start=0
  for(const m of line.matchAll(/[，,。；;]|然后|之后|接着|并且|并|再/g)){
    if(m.index<start)continue
    const tail=line.slice(m.index+m[0].length).trimStart().replace(/^(?:然后|之后|接着|并且|并|再)/,'').trimStart().replace(polite,'')
    if(!taskStart.test(tail))continue
    parts.push(line.slice(start,m.index).trim())
    if(parts.length>=5)return []
    start=line.length-tail.length
  }
  return [...parts,line.slice(start).trim()]
}
const ranked=/^(?:再|继续)?(?:打?开|点开|点击|进入|访问|查看|看看|看下|读一下)\s*第\s*([一二三123])\s*(?:条|个|项)(?:搜索结果|结果|链接|视频|网页|页面|文章)?\s*(.*)$/
const readClause=/^(?:重新)?(?:读取|读一下|阅读|读|看看|看下|查看|告诉我|列出|展示|显示)(?:一下)?\s*(?:(?:这个|该|当前|此|刚才打开的|刚打开的)?(?:网页|页面|首页|页|视频|文章))?(?:的)?(标题|正文|内容|简介|标题和(?:正文|简介|内容)|标题与(?:正文|简介|内容)|看到了什么|前三条(?:结果|标题|搜索结果)?|搜索结果|结果标题|结果)?$/
const summaryClause=/^(?:总结|概括|归纳)(?:一下)?(?:这个|该|当前|此)?(?:页面|网页|页|视频|文章|搜索结果)?(?:的)?(?:可见)?(?:内容|要点|正文)?$/
const saveClause=/^(?:(?:把|将)(标题和正文|网页内容|标题|正文|内容|结果|摘要))?(?:保存为|另存为|写入|存为)\s*[:：]?\s*([\p{L}\p{N}_][\p{L}\p{N}_. ()-]{0,94}\.(?:txt|md))$/iu

export function webTask(text:string):WebTask|null{
  if(!text.isWellFormed()||text.length>2048||unsafe.test(text)||containsSecretLike(text)||privateWebInput(text))return null
  const line=text.trim().replace(/[。！!]$/,'').trim().replace(polite,'')
  const parts=clauses(line.replace(/^(?:再|继续)(?=(?:打?开|点开|点击|查看|看看|看下|读一下|总结|概括|向上|向下|往上|往下))/,''))
  if(!line||!parts.length)return null
  const task:WebTask={}
  const first=webIntent(parts[0])
  if(first){task.intent=first;parts.shift()}
  else{
    const refinement=parts[0].match(again)
    if(refinement){
      // Use the literal-query parser here. The destination comes only from
      // the prior verified page and is resolved independently by the server.
      const literal=webIntent('用百度'+refinement[1])
      if(literal?.kind!=='search')return null
      task.refine=literal.target
      parts.shift()
    }
  }
  let phase=0
  for(let part of parts){
    const ordinal=part.match(ranked)
    if(ordinal){
      if(phase!==0)return null
      // An ordinal makes a full site name a literal search, not a shortcut
      // to the site's homepage, where no ordered search results exist.
      if(task.intent?.siteName)task.intent={kind:'search',target:task.intent.siteName}
      if(task.intent?.kind==='open'&&!task.intent.target.startsWith('https://search.bilibili.com/all?keyword='))return null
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
      if(task.view==='results'&&(task.result||task.intent?.kind==='open'&&!task.intent.target.startsWith('https://search.bilibili.com/all?keyword=')))return null
      if(!task.intent&&!task.refine&&!task.result&&!task.scroll&&/当前|这个页面|此页|重新读取/.test(part))task.current=true
      phase=2
      continue
    }
    if(phase<3&&summaryClause.test(part)){
      if(!task.intent&&!task.refine&&!task.result&&!task.scroll&&/当前|这个页面|此页/.test(part))task.current=true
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
