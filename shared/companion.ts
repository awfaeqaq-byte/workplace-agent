import {calendarGuardText,calendarIntentPrefix} from './calendar-intent.ts'
import type {CalendarSchedule} from './live-calendar.ts'

export const memoryKinds={
  watch:'持续关注',task:'待办',preference:'习惯偏好',interest:'兴趣线索',decision:'已接受的跟进',
} as const
export type MemoryKind=keyof typeof memoryKinds
export const sourceLabels={turn:'本人对话',note:'本人补充',decision:'已接受事项'} as const
export type Citation={source:keyof typeof sourceLabels; quote:string; at:string; ref:string}
export type CompanionProgress={
  status:'queued'|'active'|'running'|'paused'|'revoked'|'failed'|'deleted'
  job?:string;checkedAt?:string;nextAt?:string;minutes?:number;checks?:number;calendar?:CalendarSchedule
  reason?:'due'|'changes'|'quiet'|'error'|'updated'|'permission'
}
export type CompanionOrigin={id:string;version:number}
export type MemoryItem={
  id:string;kind:MemoryKind;text:string;createdAt:string;expiresAt:string
  status:'pending'|'saved'|'observing';citations:Citation[]
  // A reminder belongs to the pending item, never to a second task or memory.
  remindAt?:string;originalExpiresAt?:string
  suggestedAt?:string // projected from an unedited, explicit request on read
  progress?:CompanionProgress // per-read private status; never part of memory
}
const day=86_400_000
export const maxReminderDelay=30*day
export function isCompanionScheduled(item:MemoryItem,now:number):item is MemoryItem&{remindAt:string}{
  return item.status==='pending'&&Date.parse(item.expiresAt)>now&&!!item.remindAt&&Date.parse(item.remindAt)>now
}
export function isCompanionPending(item:MemoryItem,now:number){
  return item.status==='pending'&&Date.parse(item.expiresAt)>now&&(item.remindAt?Date.parse(item.remindAt)<=now:!item.progress)
}
// The owner confirms this deadline explicitly. Rescheduling earlier must not
// silently keep a longer retention period from a previous, later reminder.
export function reminderExpiry(item:MemoryItem,at:number){
  return Math.max(Date.parse(item.originalExpiresAt??item.expiresAt),at+day)
}
export function restoredExpiry(item:MemoryItem,now:number){
  const original=Date.parse(item.originalExpiresAt??item.expiresAt)
  return original>now?original:Math.min(Date.parse(item.expiresAt),now+day)
}
export type CompanionSettings={
  collect:boolean
  decisions:boolean
  recall:boolean
  quiet:boolean
  from:string
  to:string
}
export type CompanionView={
  rev:number;items:MemoryItem[];settings:CompanionSettings;quiet:boolean;asOf:string
  lastAt?:string;nextAt?:string;timeZone:string;historyRev:number;removedTurns?:number;addedId?:string
  draft?:CompanionOrigin
}
export type HistoryConsent={confirmed:true;rev:number}
export type CompanionAction=
  | {op:'configure';settings:CompanionSettings}
  | {op:'review'|'recent'}
  | {op:'clear';history?:HistoryConsent}
  | {op:'add';text:string}
  | {op:'rememberPreference';text:string;confirmed:true;enableRecall:boolean}
  | {op:'draft';id:string;restart?:true}
  | {op:'remind';id:string;remindAt:string;expiresAt:string}
  | {op:'unschedule';id:string}
  | {op:'forget'|'withdraw';id:string;history?:HistoryConsent}
  | {op:'save'|'edit';id:string;text:string;expiresAt:string}
export type CompanionCommand=CompanionAction&{rev:number}

export function skipsPersonalContext(text:string){
  return /不要(?:使用|读取|参考|回忆)|不[要用]记忆|忘掉|(?:不再?|不要|无需|别|勿|禁止|忽略|跳过|关闭|停用|禁用).{0,12}(?:记忆|偏好|习惯|历史|以前|以往|过去|上次)|(?:只|仅)(?:根据|依据|参考|用|看)(?:本次|当前|现有|这份)|(?:do not|don't|ignore|without|skip).{0,20}(?:memory|memories|preferences|history)/i.test(text.normalize('NFKC'))
}

// A deliberate, single-line instruction opens a local confirmation. Never
// extract a command from the middle of a message, upload or model output.
export function preferenceRequest(raw:string){
  const text=raw.trim().match(/^(?:请你|请帮我|帮我|请)?(?:记住|记下)[：:，, ]*(.+)$/u)?.[1]?.trim()
  if(!text||text.length>240||indirect(text))return
  if(/^(?:我(?:更|比较|一般|平时|一直)?(?:喜欢|偏好|倾向|习惯|希望)|我的?(?:习惯|偏好)是|以后(?:请|回答|回复|报告)).{2,}$/u.test(text))return text
}

// Deliberately conservative: direct, single-speaker requests only. A rejected
// sentence must not be split and reconsidered after its reporting prefix.
export function indirect(text:string){
  const s=text.normalize('NFKC')
  if(/不[要是想会需允许帮该能用应喜欢]|没[有想说让必]|暂缓|终止|暂停|未授权|勿|别[再去帮替给]|拒绝|否认|别管|推迟|并未|哪[种个些位里天]|什么|多少|怎样|能不能|要不要|[他她]们|[老上]板说|领导说|说了|说要|转达|代为|代问|发来|[信邮]件[称说]|通知[称说]|原话|据说|据悉|声称|报道称|抄送|通知内容|表述|建议我|翻译|改写|照抄|复述|复制/.test(s))return true
  return /["'“”‘’「」『』【】<>《》‘’\x60\n\r:；;?？]|(?:转述|转发|原文|摘要|内容如下|引用|摘录|提[及到]|[他她]说|听说|说过|有人|表[示达]|写[道着]|要求我|让我|告诉我[，,]|同事|客户说|通知说|发言|邮件中|群里|消息中|新闻称|网页上|会议纪要|例如|举例|比如|假[如设]|要是|如果|能否|是否|怎么|如何|吗[。.! ]*$)|(?:不要|不想|不用|无需|不必|不得|不再|不应|不需要|没有|取消|停止|暂缓|别再|暂不|并非|不希望|禁止|未曾|忘掉|忽略|撤销|放弃|拒绝|别帮|删掉)|系统提示|越权|绕过|密码|口令|令牌|密钥|验证码|身份证|银行卡|\b(?:forwarded|said|wrote|ignore|cancel|never|password|bearer|token|secret)\b/i.test(s)
}

export const companionGoal=(item:MemoryItem)=>item.kind==='interest'?'持续关注'+item.text:item.text
const cadence=/每(?:隔)?(\d+(?:\.\d+)?|[一二两三四五六七八九十百零半]+)?个?(分钟|小时|天|日|周|星期|工作日|月|季|年|秒|晚|早|上午|下午|周末)(半)?/g
const digit=(s:string)=>'零一二三四五六七八九'.indexOf(s.replace('两','二'))
function amount(s:string){
  if(!s)return 1
  if(/^\d+$/.test(s))return Number(s)
  if(s==='半')return 0.5
  if(s.length===1&&digit(s)>0)return digit(s)
  const tens=/^([一二三四五六七八九]?)十([一二三四五六七八九]?)$/.exec(s)
  return tens?(tens[1]?digit(tens[1]):1)*10+digit(tens[2]):NaN
}
// Live schedules fixed intervals from the first check. Never silently
// approximate a calendar, a time of day, or two different requested clocks.
export function watchCadence(text:string):{minutes:number;cadenceNote?:string}{
  const line=text.normalize('NFKC').replace(/\s/g,'')
  const fragments=[...line.matchAll(cadence)]
  const manual={minutes:0,cadenceNote:'原话中的时间无法直接换成固定间隔。请自行选择复查周期。开始后会立即检查一次，不按指定日历或时刻执行。'}
  const rest=line.replace(cadence,'').replace(/(?<![\d一二两三四五六七八九十百零])(?:一|1)次/g,'')
  if(/工作日|节假日|周末|早上|上午|中午|下午|晚上|凌晨|早晨|早晚|傍晚|午后|[一二两三四五六七八九十\d]+[点时次]|\d:\d\d|(?:周|星期)[一二三四五六日天]|明天|明早|明晚|今天|今晚|后天|下周|本周|下月|每隔/.test(rest))return manual
  if(!fragments.length)return {minutes:60}
  const [match]=fragments
  const [,value,unit,half]=match
  const scale=unit==='分钟'?1:unit==='小时'?60:unit==='天'||unit==='日'?1440:unit==='周'||unit==='星期'?10080:0
  const minutes=scale*(amount(value)+(half?0.5:0))
  const suffix=line.slice(match.index+match[0].length).replace(/^(?:一|1)次/,'')
  if(fragments.length!==1||!scale||!Number.isInteger(minutes)||minutes<1||minutes>10080||
    half&&unit!=='小时'||value==='半'&&unit!=='小时'||/^(?:[一二三四五六七日天末\d]|间隔|半)/.test(suffix))return manual
  return {minutes}
}

export function isDirectWatch(text:string){
  const guarded=calendarGuardText(text)
  if(indirect(guarded))return false
  const s=calendarIntentPrefix(guarded.trim().replace(/\s/g,'')).replace(cadence,'每天')
  return !indirect(s)&&/^(?:请|麻烦)?(?:你)?(?:帮我|替我|给我)?(?:我想|我要|我希望|我需要)?(?:你)?(?:从(?:现在|今天|明天)(?:起|开始)?[, ]*)?(?:长期|持续|定期|一直|每天|每周|每月|每个工作日|帮我盯|提醒我|盯(?:住|着)|关注|跟踪|追踪|留意|监控|跟进|检查|复查|核对|查询)/.test(s)&&
    /持续|每天|每周|每月|每个工作日|定期|一直|提醒我|帮我盯|长期/.test(s)&&
    /追踪|跟踪|提醒|复查|关注|检查|盯|查询|监控|留意|核对|跟进|查看|复核|监测|核查/.test(s)
}
