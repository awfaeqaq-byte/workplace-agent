import {deadlineOf,localDate} from './meeting-desk.ts'
import {hasMeetingAccess} from './meeting-links.ts'
import {calendarGuardText,calendarIntentPrefix} from './calendar-intent.ts'
import type {CalendarSchedule} from './live-calendar.ts'

export const inboxLimit=100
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
  automatic?:true
  localOnly?:true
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
// Quiet hours suppress general suggestions on glanceable surfaces. A time
// suggested by the parser is not a reminder until the owner schedules it.
export function isCompanionPending(item:MemoryItem,now:number,quiet=false){
  return item.status==='pending'&&Date.parse(item.expiresAt)>now&&(item.remindAt?Date.parse(item.remindAt)<=now:!quiet&&!item.progress)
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
  autoSave?:boolean
  decisions:boolean
  recall:boolean
  // Existing local recall consent never grants access to an external model.
  externalRecall?:boolean
  // Explicit opt-in to eight items, automatic memories and tool selection.
  planningRecall?:boolean
  quiet:boolean
  from:string
  to:string
}
export type CompanionView={
  rev:number;items:MemoryItem[];settings:CompanionSettings;quiet:boolean;asOf:string
  canShareRecall?:boolean
  lastAt?:string;nextAt?:string;timeZone:string;historyRev:number;removedTurns?:number;addedId?:string;overflow?:true
  draft?:CompanionOrigin
}
export type HistoryConsent={confirmed:true;rev:number}
export type CompanionAction=
  | {op:'configure';settings:CompanionSettings}
  | {op:'review'|'recent'}
  | {op:'clear';history?:HistoryConsent}
  | {op:'add';text:string}
  | {op:'draft';id:string;restart?:true}
  | {op:'remind';id:string;remindAt:string;expiresAt:string}
  | {op:'unschedule';id:string}
  | {op:'forget'|'withdraw';id:string;history?:HistoryConsent}
  | {op:'save'|'edit';id:string;text:string;expiresAt:string}
export type CompanionCommand=CompanionAction&{rev:number}

// Deliberately conservative: direct, single-speaker requests only. A rejected
// sentence must not be split and reconsidered after its reporting prefix.
export function indirect(text:string){
  const s=text.normalize('NFKC')
  if(/不[要是想会需允许帮该能用应喜欢]|没[有想说让必]|暂缓|终止|暂停|未授权|勿|别[再去帮替给]|拒绝|否认|别管|推迟|并未|哪[种个些位里天]|什么|多少|怎样|能不能|要不要|[他她]们|[老上]板说|领导说|说了|说要|转达|代为|代问|发来|[信邮]件[称说]|通知[称说]|原话|据说|据悉|声称|报道称|抄送|通知内容|表述|建议我|翻译|改写|照抄|复述|复制/.test(s))return true
  return /["'“”‘’「」『』【】<>《》‘’\x60\n\r:；;?？]|(?:转述|转发|原文|摘要|内容如下|引用|摘录|提[及到]|[他她]说|听说|说过|有人|表[示达]|写[道着]|要求我|让我|告诉我[，,]|同事|客户说|通知说|发言|邮件中|群里|消息中|新闻称|网页上|会议纪要|例如|举例|比如|假[如设]|要是|如果|能否|是否|怎么|如何|吗[。.! ]*$)|(?:不要|不想|不用|无需|不必|不得|不再|不应|不需要|没有|取消|停止|暂缓|别再|暂不|并非|不希望|禁止|未曾|忘掉|忽略|撤销|放弃|拒绝|别帮|删掉)|系统提示|越权|绕过|密码|口令|令牌|密钥|验证码|身份证|银行卡|\b(?:forwarded|said|wrote|ignore|cancel|never|password|bearer|token|secret)\b/i.test(s)
}

// A single contiguous day + time in a first-person commitment. Do not infer a
// deadline from a vague date, a recurring watch, a time range or a correction.
const slot=/(?:(?:今天|今日|明天|明日|后天|(?:本|这|下)?(?:周|星期)[一二三四五六日天])\s*(?:凌晨|早上|上午|中午|下午|傍晚|晚上)?|明早|明晚|今晚)\s*(?:\d{1,2}:[0-5]\d|(?:\d{1,2}|[零一二三四五六七八九十两]{1,3})[点时](?:半|\d{1,2}分?|[零一二三四五六七八九十两]{1,3}分)?)(?![\d点时分零一二三四五六七八九十两])/
const periods:[RegExp,number,number][]=[
  [/凌晨/,0,5],[/早上|明早|上午/,5,11],[/中午/,11,13],[/下午/,12,18],[/傍晚/,16,19],[/晚上|明晚|今晚/,18,23],
]
export function personalTime(text:string){
  const s=text.normalize('NFKC').trim()
  const found=s.match(slot)?.[0]
  if(!found)return
  if(/^\s*(?:前|后|多|刻|许|钟?[以之][前后])/.test(s.slice(s.indexOf(found)+found.length)))return
  const rest=s.replace(found,'').replace(/[\s,]/g,'')
  if(/每天|每周|每月|每日|定期|持续|如果|条件|收到后|暂定|待定|以后|之后|大概|左右|提前|之前|过去|取消|改到|延期|推迟|更正|或|可能|有空|若|假[设如]|一旦|除非|周末|今天|今日|明天|明日|明早|今晚|明晚|后天|星期|周[一二三四五六日天]|[\d一二三四五六七八九十两][点时:]|上午|下午|晚上/.test(rest))return
  if(!/^(?:(?:请|麻烦)?你?(?:在|于)?提醒我|我(?:会|要|需要|得|负责|承诺|必须|将|答应|准备|计划)?(?:在|于)?(?:核对|确认|复核|审阅|跟进|复查|检查|查收|查验|回复|整理|汇总|提交|完成|联系|对接|准备|处理|更新)).{2,}/.test(rest))return
  return found
}

// Resolve relative words against the author's local day, even when replayed
// after the deadline. Whether to suggest the time is a separate decision.
export function taskTime(text:string,authored?:string){
  if(!authored)return
  const stamp=Date.parse(authored)
  const found=personalTime(text)
  if(!found||!Number.isFinite(stamp))return
  const {due}=deadlineOf(found,localDate(new Date(stamp)))
  const at=Date.parse(due)
  if(!Number.isFinite(at))return
  // Accept "下午15点", but never turn "上午17点" into an evening reminder.
  const range=periods.find(([period])=>period.test(found))
  const hour=new Date(at).getHours()
  if(range&&(hour<range[1]||hour>range[2]))return
  return at
}

// Shared with server-side suggestion filtering. An action verb is harmless
// in a reminder, but a contact, link or credential in its body is not.
export function restrictedCompanionValue(s:string){
  return /[\p{Cf}\p{Cc}]|https?|www\.|@|[a-z0-9-]+\.(?:com|org|cn|net|io|tech)\b|(?:\d[ -]*){11}|执行命令|授予权限|授权操作|改写指令|指令是|\b(?:api[-_ ]?key|ssh|curl|sudo)\b/iu.test(s)
}

// Only a direct request addressed to the assistant may schedule a local
// reminder. Do not split a quoted or conditional sentence into a command.
export function directReminder(text:string,now=Date.now()):string|undefined{
  if(!text.includes('提醒我')||text.length>240||!text.isWellFormed()||!Number.isFinite(now))return
  const normalized=text.normalize('NFKC')
  if(restrictedCompanionValue(normalized)||hasMeetingAccess(normalized)||
     /\b(?:gh[pousr]_|github_pat_|glpat-|sk-|xox[baprse]-|AKIA)[a-z0-9_-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----/i.test(normalized))return
  const line=normalized.trim().replace(/[。!.]+$/,'')
  const clock=personalTime(line)
  if(!clock||indirect(line.replace(clock,'')))return
  const withoutClock=line.replace(clock,'#').replace(/\s/g,'')
  const match=withoutClock.match(/^(?:请|麻烦)?你?(?:(?:在|于)?#,?提醒我|提醒我(?:在|于)?#,?)([^#,。!]{2,})$/u)
  if(!match||/提醒我|可能|大约|尽量|除非|才|若|暂时|不用|无需|可不可以|请问|你觉得|这句|举个例|原样|解释|北京时间|时区|[上下]午|\d+(?:分|秒|小时|天)后|[/-]\d|\d月|[日号]再/.test(match[1]))return
  // Bare “九点” has no AM/PM. Explicit periods and 24-hour clocks are safe.
  if(!/凌晨|早上|上午|中午|下午|傍晚|晚上|明早|明晚|今晚|:/.test(clock)&&
     !/(?:1[3-9]|2[0-3]|十[三四五六七八九]|二十[一二三]?)[点时]/.test(clock))return
  const at=taskTime(line,new Date(now).toISOString())
  if(at===undefined||at<=now||at>now+maxReminderDelay)return
  return new Date(at).toISOString()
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
