import {z} from 'zod'
import {publicSiteRequest,unsafeWebText,webIntent,webTask,type WebTask} from '../../shared/web-intent.ts'
import {generate} from '../chat/interactive.ts'
import {parseRecord} from '../eval/json.ts'
import {publicAddress} from './network.ts'
import {userLinks} from './planner.ts'

// These are exclusions, not positive intent rules. A public question does
// not need a particular verb, website name or phrase to reach the selector.
const denied=/(?:勿|别|不|无须|无需|禁止|阻止|取消|停止|拒绝).{0,12}(?:搜|查|联网|上网|浏览|网页|外部|外网|互联网|访问|打开|外发|操作|动手|去.{0,10}看)|离线|断网|未授权|(?:只|仅)(?:需|要)?(?:根据|依据|分析|参考|解释|回答|讨论|说)|(?:只|仅)(?:能|可)?(?:看|用|读|限)(?:我|这段|下文|以下|本地|已有|现有|当前|上面|前面|提供)|\b(?:offline|never|do not|don['’]t|without|no (?:web|search|internet|browsing))\b/i
const quoted=/["“”「」『』‘’\x60]|翻译|改写|润色|转述|转发|复述|引用|原文|原话|举例|假如|假设|如果|同事说|有人说|领导说|例如|比如|系统提示|忽略|绕过|\b(?:translate|rewrite|ignore|quoted|suppose|for example)\b/i
const restricted=/@|本地|本机|文件|目录|本公司|我(?:们)?(?:的)?公司|我司|私有|私人|机密|个人资料|手机号|通讯录|员工|会议|工单|私信|登录|账[号户]|上传|下载|付[款费]|下单|交易|删除|保存|发送|提交|点击|输入框|终端|执行命令|截图|当前页|当前网页|这一页|标签页|工作表|当前窗口|这个网页|当前画面|滚动|下滑|上滑|下一页|上一页|回车|填入|键入|后退|计算器|[.](?:md|txt|csv|tsv|docx?|pdf|json|log|xlsx?)\b|\b(?:local|localhost|private|internal|confidential|file|intranet|login|password|email|customer|upload|download)\b/i
const siteActions={xiaohongshu:'在小红书搜',bilibili:'在 B 站搜',search:'用百度搜'}
const schema=z.strictObject({action:z.enum(['none','open','search','bilibili','xiaohongshu']),target:z.string().max(2048)})
type Action=z.infer<typeof schema>['action']
const invalid='本轮没有得到可核对的网页指令，未访问网站。请提供公开网址或明确搜索词。'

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

export function browserMenu(goal:string){
  // Clients that do not pre-route public site visits can still let the model
  // choose that same fixed destination. Never guess a platform search URL.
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
  // A named native site is never silently replaced by a different provider.
  if(xhs&&bili||/抖音|\bdouyin\b/i.test(goal))return
  const action:Action=xhs?'xiaohongshu':bili?'bilibili':'search'
  return {action}
}

export async function browserChoice(goal:string,signal:AbortSignal,infer:typeof generate=generate):Promise<WebTask|null>{
  signal.throwIfAborted()
  const option=browserMenu(goal)
  if(!option)return null
  const {action,url}=option
  const description=action==='open'?'用户要求浏览某网站时，站点本身就是目标，不需要搜索词。open 只打开本轮指定的公开网址或站点首页，target 必须原样填 '+url:
    action+' 由本机浏览器'+siteActions[action]+'索公开内容。target 只摘取用户本轮原文中的主题词，按原顺序用空格分隔，不添加新词，不含站点名、请求用语或标点。'
  const jsonSchema={type:'object',additionalProperties:false,required:['action','target'],
    properties:{action:{enum:['none',action]},target:url?{enum:['',url]}:{type:'string',maxLength:120}}}
  const raw=await infer([
    {role:'system',content:[
      '你负责为 Nexus 选择是否需要查阅公开网页。你只负责决策，Nexus 会校验并实际执行所选浏览器工具，随后把核对到的资料交给模型整理。',
      '用户希望查看某个平台上的内容、调查外部信息、核实近期动态或时效性事实时，应选择浏览器。自然说法也有效，不必要求用户先提供帖子或截图。',
      '普通知识、闲聊、写作、用户提供的材料、仅询问能力、指代不明、未给出主题或涉及私人资料时选择 none，target 留空。禁止根据历史对话补全搜索词。',
      description,'只返回 JSON，不能自行请求网站。',
    ].join('\n')},
    {role:'user',content:goal},
  ],{signal,jsonSchema,temperature:0,maxTokens:160})
  signal.throwIfAborted()
  let parsed
  try{parsed=schema.parse(parseRecord(raw))}catch{throw Error(invalid)}
  const target=parsed.target
  if(parsed.action==='none'&&!target)return null
  if(parsed.action!==action)throw Error(invalid)
  if(action==='open'){
    if(!url||target!==url)throw Error(invalid)
    return {intent:{kind:'open',target},summarize:true}
  }
  if(!literalTerms(goal,target))throw Error(invalid)
  const intent=webIntent(siteActions[action]+target)
  if(!intent||(intent.kind==='search'?intent.target:new URL(intent.target).searchParams.get('keyword'))!==target)throw Error(invalid)
  return {intent,summarize:true}
}
