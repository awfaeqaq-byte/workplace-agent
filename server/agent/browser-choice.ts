import {StructuredAnswerError} from '../chat/engine-wire.ts'
import {z} from 'zod'
import {publicSiteRequest,unsafeWebText,webIntent,webTask,type WebTask} from '../../shared/web-intent.ts'
import {generate} from '../chat/interactive.ts'
import {parseRecord} from '../eval/json.ts'
import {publicAddress} from './network.ts'
import {userLinks} from './planner.ts'

// These are exclusions, not positive intent rules. A public question does
// not need a particular verb, website name or phrase to reach the selector.
const denied=/(?:勿|(?<!分)别|不|无须|无需|禁止|阻止|取消|停止|拒绝).{0,12}(?:搜|查|联网|上网|浏览|网页|外部|外网|互联网|访问|打开|外发|操作|动手|去.{0,10}看)|离线|断网|未授权|(?:只|仅)(?:需|要)?(?:根据|依据|分析|参考|解释|回答|讨论|说)|(?:只|仅)(?:能|可)?(?:看|用|读|限)(?:我|这段|下文|以下|本地|已有|现有|当前|上面|前面|提供)|\b(?:offline|never|do not|don['’]t|without|no (?:web|search|internet|browsing))\b/i
const quoted=/["“”「」『』‘’\x60]|翻译|改写|润色|转述|转发|复述|引用|原文|原话|举例|假如|假设|如果|同事说|有人说|领导说|例如|比如|系统提示|忽略|绕过|\b(?:translate|rewrite|ignore|quoted|suppose|for example)\b/i
const restricted=/@|本地|本机|文件|目录|本公司|我(?:们)?(?:的)?公司|我司|私有|私人|机密|个人资料|手机号|通讯录|员工|会议|工单|私信|登录|账[号户]|上传|下载|付[款费]|下单|交易|删除|保存|发送|提交|点击|输入框|终端|执行命令|截图|当前页|当前网页|这一页|标签页|工作表|当前窗口|这个网页|当前画面|滚动|下滑|上滑|下一页|上一页|回车|填入|键入|后退|计算器|[.](?:md|txt|csv|tsv|docx?|pdf|json|log|xlsx?)\b|\b(?:local|localhost|private|internal|confidential|file|intranet|login|password|email|customer|upload|download)\b/i
const siteActions={xiaohongshu:'在小红书搜',bilibili:'在 B 站搜',search:'用百度搜'}
const schema=z.strictObject({action:z.enum(['none','read','open','search','bilibili','xiaohongshu']),target:z.string().max(2048)})
type Action=z.infer<typeof schema>['action']
const invalid='本轮没有得到可核对的网页指令，未访问网站。请提供公开网址或明确搜索词。'
// Emitted only while selecting an action, before dispatching it.
// An unapproved target, unknown action or execution error must still fail.
export class InvalidBrowserFormat extends Error {}

// Never manufacture an outbound query from previous turns, model prose,
// tool output or a URL. Every term has to occur in order in this request.
function literalTerms(goal:string,query:string){
  if(!query||query!==query.trim()||query.length>120)return false
  let start=0
  for(const word of query.split(/ +/)){
    const at=goal.indexOf(word,start)
    if(at<0)return false
    start=at+word.length
  }
  return true
}

export function forbidsLookup(goal:string){
  return denied.test(goal)||quoted.test(goal)
}

// A whole question about access carries no search terms. Keep any request
// that adds a topic, site or instruction on the normal task path.
export function asksAboutBrowsing(text:string){
  const q=text.replace(/\s+/g,'')
  if(q.length>48||!/(?:[吗么嘛][？?。]?|[？?])$|能否|能不能|可不可以|有没有|是否/.test(q))return false
  const action=q.replace(/^(?:请问[，,]?)?(?:你们?|管家|Nexus)?(?:现在|目前|到底|当前)?/i,'')
    .replace(/(?:的?(?:能力|功能|权限))?[吗么嘛]?[？?。]?$/,'')
  return /^(?:是否)?(?:能不能|能否|能够|能|可不可以|可以|支持|有没有|有)(?:自己|直接)?(?:(?:上网|联网)(?:搜索|查资料|浏览网页)?|网页(?:浏览|搜索)|(?:浏览|访问|搜索|打开|操作)(?:公开)?(?:网页|网站)|(?:打开|使用|操作)?浏览器)$/.test(action)
}

export function browsingAnswer(mode:'enabled'|'chat'|'unavailable'|'files'){
  if(mode==='chat')return '你已限制本轮资料来源，本轮不会打开网页。下次直接告诉我需求即可，例如「用百度搜机械臂报价」。'
  if(mode==='files')return '工作区的浏览器暂未连接，文件仍可使用。重开工作区后可以试试「用百度搜机械臂报价」。'
  if(mode==='unavailable')return '本轮未启用网页浏览，我也看不到你的私人浏览器。可以把可分享的内容贴过来，告诉我「整理这段文字的要点」。'
  return '可以。我能在独立浏览器搜索公开资料、打开链接和读取页面。登录或验证需要你本人接管。我看不到你的私人浏览器。可以直接发「用百度搜机械臂报价」。'
}

export function browserMenu(goal:string){
  // Clients that do not pre-route public site visits can still let the model
  // choose that same fixed destination. Never guess a platform search URL.
  if(asksAboutBrowsing(goal))return
  const homepage=publicSiteRequest(goal)
  if(homepage)return {action:'open' as const,url:homepage}
  if(!goal.trim()||unsafeWebText(goal)||forbidsLookup(goal)||restricted.test(goal)||webTask(goal))return
  if(/^(?:你好|您好|早上好|晚上好|谢谢|再见|hi|hello|thanks)[，,。！! ]*$/i.test(goal))return
  const links=userLinks(goal)
  if(links.length||/https?:\/\/|www\.|\b\d{1,3}(?:\.\d{1,3}){3}\b/i.test(goal)){
    if(links.length!==1)return
    try{
      if(publicAddress(links[0])!==links[0]||webIntent('打开 '+links[0])?.target!==links[0])return
    }catch{return}
    return {action:'open' as const,url:links[0]}
  }
  const xhs=/小红书|\bxiaohongshu\b/i.test(goal),bili=/哔哩哔哩|b\s*站|\bbilibili\b/i.test(goal)
  // These are destination constraints, not instructions to perform a search.
  if(xhs&&bili||/抖音|\bdouyin\b/i.test(goal))return
  const action:Action=xhs?'xiaohongshu':bili?'bilibili':'search'
  return {action,url:xhs?'https://www.xiaohongshu.com/':bili?'https://www.bilibili.com/':undefined}
}

export async function browserChoice(goal:string,signal:AbortSignal,infer:typeof generate=generate):Promise<WebTask|null>{
  const choice=await chooseBrowserAction(goal,signal,false,infer)
  return choice==='read'?null:choice
}

// The first decision sees only the request and whether the workspace has an
// active page. A read continues in the normal verified workspace loop.
export async function chooseBrowserAction(goal:string,signal:AbortSignal,currentPage:boolean,infer:typeof generate=generate):Promise<WebTask|'read'|null>{
  signal.throwIfAborted()
  const option=browserMenu(goal)
  if(!option)return null
  const {action,url}=option
  const description=[
    'read 读取当前页，target 留空。用户要了解眼前内容或继续操作时，先读取，再根据页面选链接。'+(currentPage?'当前有已打开的页面。':'当前没有可读页面。'),
    'open 打开用户指定的地址或点名网站的首页，首页推荐等内容应直接在首页查看。'+(url?'本轮地址为 '+url:'本轮未指定地址。'),
    'search 用百度搜索，bilibili 在 B 站搜索，xiaohongshu 在小红书搜索。点名站点时禁止改用其他站点。仅在有具体搜索主题时选搜索，target 按原顺序摘录本轮原词，不添加新词，不含站点名、请求用语或标点。',
  ].join('\n')
  const jsonSchema={type:'object',additionalProperties:false,required:['action','target'],
    properties:{action:{enum:schema.shape.action.options},target:{type:'string',maxLength:2048}}}
  const raw=await infer([
    {role:'system',content:[
      '你负责为 Nexus 选择是否需要查阅公开网页。你只负责决策，Nexus 会校验并实际执行所选浏览器工具，随后把核对到的资料交给模型整理。',
      '用户希望查看某个平台上的内容、调查外部信息、核实近期动态或时效性事实时，应选择浏览器。自然说法也有效，不必要求用户先提供帖子或截图。',
      '普通知识、闲聊、写作、用户提供的材料、仅询问能力、缺少必要信息或涉及私人资料时选择 none，target 留空。禁止根据历史对话补全搜索词。',
      description,'只返回 JSON，不能自行请求网站。',
    ].join('\n')},
    {role:'user',content:goal},
  ],{signal,jsonSchema,temperature:0,maxTokens:160}).catch(error=>{
    signal.throwIfAborted()
    if(error instanceof StructuredAnswerError)throw new InvalidBrowserFormat(invalid)
    throw error
  })
  signal.throwIfAborted()
  let value
  try{value=parseRecord(raw)}catch{throw new InvalidBrowserFormat(invalid)}
  const result=schema.safeParse(value)
  if(!result.success){
    const missingAction=value&&typeof value==='object'&&!Object.hasOwn(value,'action')
    if(result.error.issues.every(issue=>issue.code==='invalid_type'||missingAction&&issue.code==='invalid_value'))
      throw new InvalidBrowserFormat(invalid)
    throw Error(invalid)
  }
  const parsed=result.data
  const target=parsed.target
  if(parsed.action==='none'&&!target)return null
  if(parsed.action==='read'&&currentPage&&!target)return 'read'
  if(parsed.action==='open'){
    if(!url||target!==url)throw Error(invalid)
    return {intent:{kind:'open',target},summarize:true}
  }
  if(parsed.action!==action||!literalTerms(goal,target))throw Error(invalid)
  const intent=webIntent(siteActions[action]+target)
  if(!intent||(intent.kind==='search'?intent.target:new URL(intent.target).searchParams.get('keyword'))!==target)throw Error(invalid)
  return {intent,summarize:true}
}
