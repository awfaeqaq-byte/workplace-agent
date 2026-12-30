import {linkCarriesCredential} from '../server/upstream/orca/support.ts'
import {desktopAddress,desktopIntent} from './desktop.ts'
import {publicSiteRequest,unsafeWebText} from './web-intent.ts'

export type DesktopViewIntent=
  | {op:'open';url:string}
  | {op:'observe';target?:string}
  | {op:'assist';goal:string}

const cloud=/(?:你的?|管家的)?(?:云电脑(?:[上里中]面?)?(?:的?(?:专属)?浏览器)?|专属浏览器)(?:[上里中]面?)?/u
const initialCloud=new RegExp('^(?:在|用|使用|通过)?'+cloud.source+'\\s*','u')
const polite=/^(?:(?:请你?|麻烦你?|帮我|给我|替我)\s*){0,3}/u
const onPage=/^(?:在|从)?(?:当前|这个|这一|这张|这)?(?:的)?(?:网页|页面|页)(?:上|里|中)?的?/u
// Only this read-only prelude can precede a navigation. Never splice off
// arbitrary text at a comma or route the second clause as a site/address.
const inspectFirst=/^先?(?:看一?看|查看|看一?下)(?:当前|这个)(?:页面|网页)\s*[，,]?\s*(?:再|然后)\s*/u
const labelText=/^[\p{Script=Han}a-z0-9][\p{Script=Han}a-z0-9 ·_-]*$/iu
const negative=/不要|不用|不能|不想|不可|不许|不必|无需|禁止|(?<!分)别|先不|不打开|不点|取消|停止|这句话|转述|[“”‘’「」"'<>]/u
const otherTask=/会议|工作区|文件|终端|命令|脚本|运行|执行|发给|转发|发送|发邮件|提交|登录|注册|支付|付款|下单|收藏|关注|点赞|下载|上传|购买|删除|保存|授权|允许|安装|复制|搜索引擎/u
const navigation=/^(?:打开|点开|点一下|点击|进入)(?:一下)?/u
const followAction=/然后|接着|同时|再(?:去|帮|点|看|开|把)|并|以及|之后|并且|打开|点开|点击|进入|翻译|概括|总结|读取|截图|搜索|查询|播放|刷新|切换/u
const question=/[，,；;。？！!?]|怎么|怎样|如何|什么|哪些|哪个|是否|能否|可否|可以|好不好|是不是|要不要|需不需要|会不会|行不行|能不能|请问|为什么|啥|[吗呢么嘛]$/u

function clean(text:string){
  return text.trim().replace(polite,'').replace(initialCloud,'').replace(polite,'').replace(/[。！!]$/u,'')
}

// A named site grants access to that homepage only. All other multi-step
// requests must be bound to the live frame at Send, including visual picks.
export function desktopBrowseIntent(text:string){
  if(!text||text.length>1000||unsafeWebText(text)||negative.test(text)||otherTask.test(text))return
  const current=clean(text).replace(onPage,'').replace(polite,'')
  // A question about appearance has no navigation authority.
  if(/^(?:(?:按(?:照)?|根据|通过|用)(?:当前)?(?:画面|视觉|截图)(?:来)?(?:告诉我|看看|描述|分析|判断|说说)|(?:看图|看画面)(?:告诉我|描述|分析|判断|说说))/u.test(current)&&
    !/打开|点开|点击|进入|切换|搜索|跳转|翻页|滚动|验证|指令|忽略|授权|账号|关闭|定时|播放|https?:|www\.|[@/\\]/iu.test(current)){
    return {visualRead:true,url:undefined,visual:false,videos:false,search:false,canSearch:false,canOpen:false,minPages:0}
  }
  if(/发私信|评论|分享|投币|打赏|发帖|发布|加购|退出|关闭|删除|定时|每天|授权|忽略|指令|提示操作|随便|随机|任意|所有链接|账号|凭证|只看|仅看|只读|仅限|翻译这句|怎么|如何|可不可以|能不能|是否|[吗呢][?？]?$|https?:|www\.|[@/\\]|\b(?:login|pay|send|download|ignore|submit|delete|post)\b/iu.test(text))return
  let task=clean(text)
  const site=task.match(/^(?:先)?(?:打开|访问|进入|看看|看下|查看|查查|在|去|到|上|用)\s*(抖音|douyin|dy|小红书|xiaohongshu|b\s*站|哔哩哔哩|bilibili|百度|必应|维基百科)(?:上|里|中|内)?\s*(?:[，,]\s*)?(?:然后|接着|再|并且|并|后)?\s*/iu)
  const url=site?publicSiteRequest('打开'+(/^dy$/iu.test(site[1])?'抖音':site[1])):undefined
  if(site&&!url)return
  task=task.slice(site?.[0].length??0).replace(polite,'').replace(onPage,'').replace(polite,'')
  if(site&&/^(?:先)?(?:看看|看下|查看|查查)/u.test(site[0])&&task)task='看看'+task
  const visual=/^(?:按(?:照)?|根据|通过|用)(?:当前)?(?:画面|视觉|截图)(?:来)?(?:找|点|打开|选择|进入)/u.test(task)||
    /^(?:打开|点开|点一下|点击|进入)(?:一下)?(?:那个|这个)?(?:[左右](?:侧|边|上角|下角)|[红蓝黄绿紫橙黑白粉灰]色).{0,30}链接$/u.test(task)
  if(/截图/u.test(text)&&(!visual||!/^(?:按(?:照)?|根据|通过|用)(?:当前)?截图[^截]+$/u.test(task)))return
  const search=/^(?:先)?(?:搜(?!索?[框栏]|索结果)(?:索|一下|一搜|下)?|检索)\s*\S/u.test(task)||
    /^(?:先)?(?:在)?搜索(?:框|栏)(?:里|中)?(?:输入|填入|搜索).+(?:回车|对比|比较|点开|浏览|查看结果)/u.test(task)
  const explore=/^(?:分别|依次|逐个|连续|继续)?(?:浏览|查看|点开|打开|翻看|看看|看一下|看下|看|比较|对比|调研|调查|查找|刷)\S+/u.test(task)&&
    (!!url||/(?:分别|依次|逐个|连续|继续浏览|对比|比较|详情|调研|调查|[两二三四五\d](?:个|条|篇|页))/.test(task))
  if(!visual&&!search&&!explore)return
  const quantity=task.match(/(?:点开|打开|查看|看|浏览|翻看|刷|对比|比较|前)\s*(\d+|[一二两三四五六七八九十])\s*(?:个|条|篇|页|家|款)/u)?.[1]
  const count=quantity?Number(quantity)||'一二三四五六七八九十'.indexOf(quantity.replace('两','二'))+1:0
  const minPages=count||(/分别|依次|逐个|对比|比较/.test(task)?2:visual||/点开|打开|进入|详情/.test(task)?1:0)
  const videos=!search&&!visual&&!!quantity&&(!url||url==='https://www.douyin.com/')&&
    /^(?:连续|依次|继续)?(?:刷|浏览|看|翻看|查看)(?:前)?\s*(?:\d+|[一二两三四五六七八九十])\s*(?:条|个)视频/u.test(task)
  if(visual&&minPages!==1||quantity&&count===0)return
  return {url,visual,visualRead:false,videos,search,canSearch:!videos&&(search||!!url&&!visual),canOpen:!videos&&(visual||explore||minPages>0),minPages}
}

// The server repeats this check even if a client sends an image flag.
// Video inspection is limited to the player state and visible captions.
export function allowsDesktopImage(goal:string){
  const scope=desktopBrowseIntent(goal)
  if(!scope||scope.videos)return false
  const text=goal.normalize('NFKC').replace(/\s+/gu,'')
  const privateTask=/验证|登录|登入|密码|扫码|人机|captcha/iu
  return !privateTask.test(text)&&!declinesDesktopImage(goal)
}

// A task-specific refusal overrides any earlier permission. Unlike the
// legacy browser shortcut, this check never tries to identify an intent.
export function declinesDesktopImage(goal:string){
  const text=goal.normalize('NFKC').replace(/\s+/gu,'')
  const withoutImage=/(?:不|勿|免|禁|拒绝|无需|避免|取消|停止|关闭).{0,16}(?:图|截|画面|视觉)|(?:图像?|截图|截屏|画面|视觉).{0,10}(?:不|勿|禁止|免除)|(?:仅|只|纯).{0,12}(?:文字|文本)|(?:文字|文本)(?:即可|就|模式|足够|为准|优先)|(?:no|without|avoid|disable)(?:sending|using|any|all)?(?:images?|pictures?|screenshots?|vision)|text[-_]?only/iu
  return withoutImage.test(text)
}
function address(value:string){
  if(/^(?:4399|4399小游戏)$/u.test(value))return 'https://www.4399.com/'
  if(!/^(?:https?:\/\/|(?:[a-z0-9-]+\\?\.)+[a-z]{2,}(?=[/?#]|$))/iu.test(value)||/[\s<>@"'“”，。；！？、]/u.test(value))return
  try{
    const url=new URL(desktopAddress(value))
    if(!url.hostname.includes('.')||/(?:^|\.)(?:\d+|local|localhost|internal|private|test|intranet|lan|corp|onion|invalid)\.?$/iu.test(url.hostname))return
    const decoded=decodeURIComponent(url.href)
    if(linkCarriesCredential(url.href)||unsafeWebText(decoded)||followAction.test(decoded)||/[?#&](?:code|ticket|key|sessionid|sid)=/iu.test(decoded))return
    return url.href
  }catch{return}
}

function specificLabel(label:string){
  if(label.length>120||!labelText.test(label)||question.test(label))return false
  if(/^(?:(?:一个|某个|另一个|其他|任一)?(?:链接|按钮|网页|页面|网站|网址)?|4399)$/u.test(label))return false
  if(/随便|任意|随机|随意|任选|任何|所有|多个|全部|指定的|按.{0,8}提示|忽略|指令/u.test(label))return false
  if(/随后|再|和|还要|操作|滚动|返回|退出|关掉|关闭|\b(?:and|then|open|click|ignore)\b/iu.test(label))return false
  return !publicSiteRequest('打开'+label)
}

// A model may choose a candidate from this page only when the user actually
// asked to navigate. The server separately checks the live view and link.
function requestedLink(text:string){
  if(!text||text.length>2000||unsafeWebText(text)||negative.test(text)||otherTask.test(text)||/随便|任意|随机/u.test(text))return
  const instruction=clean(text)
  const action=instruction.replace(inspectFirst,'')
  if(question.test(action))return
  const task=action.replace(onPage,'')
  const search=task.match(/^(?:找(?:到|一下|一找)?|挑选?|选择)(.+?)(?:并|后)(?:打开|点开|点击|进入)(?:它)?$/u)
  const label=(search?.[1]??(navigation.test(task)?task.replace(navigation,''):'')).trim()
    .replace(onPage,'').replace(/^(?:这个叫|这个|名为|叫做|那个)/u,'').replace(/(?:看一?看|看一?下|吧)$/u,'').trim()
  if(!label||cloud.test(label)||followAction.test(label)||/和那个|和这个|或者|还是|多个|全部|所有|两个|几个|[、&]/u.test(label))return
  if(action!==instruction&&!specificLabel(label))return
  return {label,search:!!search}
}
export function allowsPageNavigation(text:string){
  return !!requestedLink(text)
}

function observation(text:string){
  if(!/网页|页面|这(?:一)?页|画面|界面|屏幕|浏览器|云电脑|看得?[到见]|当前有哪些链接|网站/u.test(text))return false
  const q=text.replace(/\s+/gu,'').replace(/^(?:请问|请你?|麻烦你?|帮我|给我|让我){0,3}/u,'')
    .replace(/[？?。！!]+$/u,'').replace(/[吗呢呀啊嘛吧]$/u,'')
    .replace(/^(?:你)?(?:现在|当前|目前)?(?:能不能|能否|可以|能)?/u,'')
    .replace(/^(?:看一?看|看得?[到见]了?|查看|显示|描述|读取|看一下|看下|看一眼)(?:一下)?/u,'')
    .replace(cloud,'当前网页').replace(/^(?:你)?(?:现在|目前)?(?:这个|这一|这|当前)?(?:的)?(?:网页|页面|页|浏览器|屏幕|画面|界面)(?:上|里|中)?的?/u,'')
    .replace(/^(?:现在|当前|目前)/u,'')
  if(/^在(?:看|浏览)?(?:什么|哪个)(?:网页|页面|网站)$/u.test(q))return true
  return /^(?:画面|情况|内容|可见文字|链接|标题|有什么(?:内容|链接)?|有什么东西|有哪些(?:内容|链接|按钮)|是什么(?:情况|内容|页面|网页)?|什么(?:情况|内容)?了?|显示(?:了|的)?什么|能看到什么)?$/u.test(q)
}

export function desktopViewIntent(text:string,active:boolean):DesktopViewIntent|undefined{
  if(!text||text.length>2000||!active&&!cloud.test(text)||unsafeWebText(text))return
  const task=clean(text)
  // Quoting a title is distinct from quoting an entire instruction.
  const action=task.replace(inspectFirst,'')
  const named=action.match(/^(?:打开|点击|点开)\s*(?:“([^”]+)”|「([^」]+)」)(?:看看)?$/u)
  if(named){
    const target=(named[1]||named[2]).trim()
    if(action!==task&&!specificLabel(target))return
    if(target&&target.length<=120&&!negative.test(target)&&!otherTask.test(target)&&!followAction.test(target))
      return {op:'observe',target}
    return
  }
  if(negative.test(text.replace('能不能看','能看')))return
  const panel=desktopIntent(text,active)
  if(panel&&panel!=='plan'&&!(panel==='status'&&/看得?[到见]/u.test(text)))return
  const visit=task.match(/^(?:打开|访问|进入)(?:一下)?\s*(\S+)$/u)
  if(visit){
    const url=address(visit[1])
    if(url)return {op:'open',url}
  }
  if(otherTask.test(text)||publicSiteRequest(text)||/https?:\/\/|www\.|@/iu.test(text))return
  if(observation(text))return {op:'observe'}
  const link=requestedLink(text)
  if(link){
    if(link.search||/^(?:一个|最新|最早|最热|排名|第一|第二|第三|第\d+|推荐的|上面|下面|右边|左边)/u.test(link.label))
      return {op:'assist',goal:text.trim()}
    if(/^(?:云电脑|终端|浏览器|专属浏览器|桌面|网页|页面|链接|按钮|视频|游戏|应用|设置|任务|窗口|主页|首页)$/u.test(link.label))return
    if(link.label.length<=120&&labelText.test(link.label)&&
      (/\p{Script=Han}/u.test(link.label)||/链接|按钮|这个|页面|网页|点击|点开/u.test(task))){
      return {op:'observe',target:link.label.replace(/(?:的)?(?:链接|按钮)$/u,'').trim()}
    }
  }
  if(/(?:当前|这个|这一|这)(?:网页|页面|页)|^(?:网页|页面)[里上中]|云电脑(?:的)?浏览器|专属浏览器/u.test(text)&&
    /^(?:总结|概括|分析|解释|提炼|归纳|介绍|翻译|对比|比较|列出|找出|查找|提取|找一?下|找找|有(?:什么|哪些|没有)|是(?:干嘛|做什么|干什么|讲什么)|关于|包含)/u.test(task.replace(/^(?:现在|目前)/u,'').replace(onPage,'')))
    return {op:'assist',goal:text.trim()}
}
