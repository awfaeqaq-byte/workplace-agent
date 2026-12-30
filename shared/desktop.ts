import type {TurnStatus} from './runtime-turn.ts'
export type DesktopPlan={summary:string;value:string}&(
  {action:'run';readOnly?:true}|{action:'open'}|{action:'answer';query?:true}
)
// Scoped to one request and the current displayed document. Link refs are
// transient handles, never URLs or selectors provided by the model.
export type DesktopObservation={
  state:'seen'|'opened'|'missing'|'ambiguous'|'blocked'|'stale'
  host:string;title:string;text:string;links:{ref:string;label:string}[]
  target?:string
}
export type FeedAction='inspect'|'next'|'previous'
export type FeedResult={
  state:'playing'|'paused'|'loading'|'login'|'verification'|'unavailable'|'unchanged'|'wrongPage'
  changed:boolean
}
export type DesktopHandoff={token:string;expiresAt:number}
export type DesktopDraft='watch'|'studio'
export type DesktopJob={
  id:string;command:string;output:string;started:number;ended?:number
  code:number|null;reason:'running'|'exited'|'stopped'|'timeout'|'output_limit'|'failed'
}
export type DesktopState={
  ticket:string;available:boolean;connected:boolean
  files:{path:string;size:number}[];job:DesktopJob|null
  feedSupported?:boolean;feed?:FeedResult;screenSupported?:boolean
  desktopChoiceSupported?:boolean;observationSupported?:boolean;observation?:DesktopObservation;reply?:string
  // A single live response may offer an editor. Never persist this on DesktopTask.
  draft?:DesktopDraft
  suggestedUrl?:string
  taskSupported?:boolean;operationsSupported?:boolean;terminalTaskSupported?:boolean;task?:DesktopTask
  handoffSupported?:boolean;browsingSupported?:boolean;visionSupported?:boolean;codexVisionSupported?:boolean
}
export type DesktopPage={title:string;url:string;text:string}
// Safe on reconnect. No page content, account identity, view handle or prompt.
export type DesktopTask=TurnStatus<'read'|'open'|'analyze'|'choose'|'visit'|'feed'|'terminal'|'browse',
  'awaiting_login'|'awaiting_verification'|'handoff_timeout'|'awaiting_image'|'image_timeout'|'checking'|'searching'|'returning'|'scrolling'|'locating'|'summarized'|'incomplete'|
  'executing'|'exited'|'command_failed'|'timeout'|'output_limit'|
  'navigating'|'navigated'|'checking_feed'|'switching_feed'|FeedResult['state']|
  'reading'|'thinking'|'opening'|DesktopObservation['state']|
  'no_match'|'selection_failed'|'summary_unavailable'|'opened_no_summary'>
export const desktopKeys=['Enter','Backspace','Tab','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Escape','Delete','Home','End','PageUp','PageDown','Space'] as const
export type DesktopInput=
  | {kind:'click'|'move';x:number;y:number}
  | {kind:'drag';points:{x:number;y:number}[]}
  | {kind:'wheel';x:number;y:number;deltaX:number;deltaY:number}
  | {kind:'key';key:string}
  | {kind:'text';text:string}
  | {kind:'history';action:'back'|'forward'|'reload'}

// Only for explicit address-bar input. Never repair redirects or the URL
// of an existing page. The browser service still checks each destination.
export function desktopAddress(value:string):string{
  const invalid='网址格式不正确。请输入公开网页地址，例如 www.baidu.com。'
  if(typeof value!=='string'||value.length>4096||/[\p{Cc}\p{Cf}]/u.test(value))throw Error(invalid)
  const text=value.trim()
  if(!text)return ''
  const scheme=text.match(/^https?:\/\//i)?.[0]??''
  const rest=text.slice(scheme.length)
  const authority=rest.split(/[/?#]/,1)[0]
  if(authority.includes('@'))throw Error('请使用不含账号或凭证的公开网页地址。')
  const host=authority.replace(/(?<=[a-z0-9])\\\.(?=[a-z0-9])/gi,'.')
  const suffix=rest.slice(authority.length)
  if(!host||(!scheme&&!host.includes('.'))||host.includes('..')||/\\/.test(host+suffix))throw Error(invalid)
  let url:URL
  try{url=new URL((scheme||'https://')+host+suffix)}catch{throw Error(invalid)}
  if(url.href.length>4096)throw Error(invalid)
  if(url.port)throw Error('公开网页仅支持 HTTP 和 HTTPS 的默认端口。')
  return url.href
}

const desktopTarget=/^(?:(?:请|帮我|麻烦你)\s*){0,2}(?:让管家\s*)?(?:(?:在|用|使用|让)\s*)?(?:(?:(?:你|管家|自己|你自己|管家自己)的)?云电脑|本机(?:电脑|终端|工作区)?|这台\s*Mac|本地终端|本地电脑)\s*(?:[上里]\s*)?/iu
const desktopAction=/^(?:执行|运行|跑|用(?!户|法|途|的)|处理|生成|创建|打开|新建|统计|读取|整理|分析|计算|写入|保存|检查|转换|搜索|查询|制作|[：:])/u

// Match the whole request. Extra instructions must never be swallowed by a panel shortcut.
const inspectionTopics=[
  /^(?:运行|连接|工作)?(?:状态|情况|是什么状态)(?:怎么样|如何|怎样)?$/u,
  /^(?:是否|还)?(?:怎么样|在线|可用|能用|可以用|运行正常|正常|就绪|在运行|在工作)了?$/u,
  /^(?:有(?:没有|什么|哪些)?)?(?:正?在运行的|运行中的|上次的?|最近的?)?任务(?:状态|进度|列表|完成了|结束了|跑完了|在运行|在跑)?$/u,
  /^(?:正?在)?(?:跑|运行|执行|做)(?:什么|哪些)(?:任务)?$|^[还正]?在(?:跑|运行|执行)任务$/u,
  /^(?:专属)?浏览器(?:是否)?(?:已经|已)?(?:连接状态|状态|连接|连上|打开|开启|连接上)了?$/u,
  /^都?有(?:什么|啥)$|^(?:都?有(?:什么|哪些|啥|多少个?|几个|没有)?)?(?:专属)?文件(?:夹|列表|清单)?$/u,
]
function cleanRequest(text:string){
  return text.replace(/\s+/gu,'').replace(/[。！？!?.]+$/u,'').replace(/(?:可以吗|好吗|[吗呢吧呀啊嘛]|(?<!什)么)$/u,'')
    .replace(/^(?:请问|请你?|麻烦你?|帮我|给我|让我|我想|[我你]?(?:可以|能不能|能否|能)){1,3}/u,'')
    .replace(/(你的|你自己的|管家的)电脑/u,'$1云电脑')
    .replace(/(你的|你自己的|管家的)桌面$/u,'$1云电脑桌面')
}
function inspection(request:string):'open'|'status'|'files'|undefined{
  if(/^(?:你|管家)(?:现在)?有(?:没有)?(?:自己的)?云电脑$/u.test(request))return 'status'
  const target=/^(?:(在|把|打开|看一?看|看一眼|看到|看|查看|查查|查询|查|检查|展示|显示|列出)(?:一?下)?)?(?:(?:你|管家|自己|你自己|管家自己)的|你)?(?:这台)?云电脑/u.exec(request)
  if(!target)return
  const detail=request.slice(target[0].length)
  if(target[1]==='把')return /^(?:的?(?:面板|桌面))?打开$/u.test(detail)?'open':undefined
  if(target[1]==='打开'&&/^(?:的?(?:面板|桌面|界面))?(?:看看|看一?下)$/u.test(detail))return 'open'
  if(!detail||/^(?:的|打开)?(?:面板|桌面|窗口|界面)$/u.test(detail))return 'open'
  if(target[1]==='打开')return
  const topic=detail.replace(/^(?:上|里面?|[：:])?的?(?:查询|检查|查看|列出)?(?:现在|目前|当前)?的?/u,'')
  if(inspectionTopics.some(pattern=>pattern.test(topic)))return /文件/u.test(topic)&&!/多少|几个|有没有/u.test(topic)?'files':'status'
}
export function desktopInspection(text:string):boolean{
  return !!inspection(cleanRequest(text))
}

// A local intent can only open the review surface. It cannot approve execution.
export function localTask(text:string){
  const request=text.trim()
  const target=desktopTarget.exec(request)
  if(!target||desktopInspection(request))return false
  const task=request.slice(target[0].length)
  if(/[?？]$|(?:吗|呢)[。！!]*$|怎么|如何|什么|哪里|哪儿/u.test(task))return false
  if(/^[：:]\s*(?:请)?(?:不|别|禁止|无需)/u.test(task))return false
  if(/^(?:运行|执行|处理)(?:原理|机制|速度|环境|能力)/u.test(task))return false
  return desktopAction.test(task)
}

export type DesktopIntent='open'|'hide'|'status'|'files'|'terminal'|'browser'|'plan'

// A visible desktop adds context to the normal chat, not a blanket command mode.
// Only concrete requests for a local tool, artifact or command go to proposal review.
function desktopDraft(request:string){
  if(/怎么|如何|什么|哪里|原理|教程|用途|区别|不要|不用|不必|无需|禁止|先别/u.test(request))return false
  if(/电脑|网页|网址|网站|浏览器|搜索|上网|小红书|哔哩哔哩|b站|bilibili|https?:\/\/|发送给|发给|转发/iu.test(request))return false
  const task=request.replace(/^(?:在|用|使用)?(?:桌面上?|工作目录里?|终端里?)(?:帮我)?/u,'')
  if(/^(?:用|使用)(?:python3?|node(?:\.js)?|shell|bash)(?:来|帮我|给我)?(?:计算|算|统计|汇总|执行|运行|跑|处理|生成|编写|创建|新建|检查|分析|写入|写一?个脚本|读取|打印|整理|转换|合并|输出|画|制作)/iu.test(task))return true
  if(/^(?:运行|执行|跑)(?:一下)?(?:[a-z0-9./_~-]|命令|脚本|代码|程序|这段|这个)/iu.test(task))return true
  if(/^(?:把|将).{1,80}(?:存[为成到在]|写入).+/u.test(task))return true
  return /^(?:生成|创建|新建|写|制作|整理|转换|合并|统计|计算|读取|处理|打开|查看|分析|导出).{0,80}(?:文件|目录|表格|csv|excel|\.(?:txt|md|py|js|json|tsv|pdf|xlsx?|html|log|xml|zip|png|jpe?g))/iu.test(task)
}

export function desktopPanel(text:string,shown:boolean):Exclude<DesktopIntent,'plan'>|undefined{
  const request=cleanRequest(text)
  const view=inspection(request)
  if(view)return view
  if(shown&&/^(?:(?:收起|隐藏|最小化)(?:你的)?云电脑(?:面板|桌面)?|把(?:你的)?云电脑(?:收起来?|隐藏|最小化))$/u.test(request))return 'hide'
  const action=/^(?:打开|切换到|切到|查看|看一?看|看一?下|显示|列出|启动)(?:一下)?/u
  const target=request.replace(action,'')
  const shortcut=target.replace(/^在?(?:你的|管家的)?云电脑[上里]?的?/u,'')
  if(shown||shortcut!==target){
    const app=shortcut===target?shortcut:shortcut.replace(action,'')
    if(app==='终端')return 'terminal'
    if(app==='浏览器'||app==='专属浏览器')return 'browser'
    if(/^(?:专属)?文件(?:夹|列表|清单)?$/u.test(app))return 'files'
  }
}

export function desktopIntent(text:string,shown:boolean):DesktopIntent|undefined{
  const panel=desktopPanel(text,shown)
  if(panel)return panel
  const request=cleanRequest(text)
  if(localTask(text))return 'plan'
  if(shown&&!/[?？]|(?:吗|呢)[。！!]*$/u.test(text.trim())&&desktopDraft(request))return 'plan'
}
