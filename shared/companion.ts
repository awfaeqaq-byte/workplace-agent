export const memoryKinds={
  watch:'持续关注',task:'待办',preference:'习惯偏好',interest:'兴趣线索',decision:'已接受的跟进',
} as const
export type MemoryKind=keyof typeof memoryKinds
export const sourceLabels={turn:'本人对话',note:'本人补充',decision:'已接受事项'} as const
export type Citation={source:keyof typeof sourceLabels; quote:string; at:string; ref:string}
export type MemoryItem={
  id:string;kind:MemoryKind;text:string;createdAt:string;expiresAt:string
  status:'pending'|'saved'|'observing';citations:Citation[]
  // A reminder belongs to the pending item, never to a second task or memory.
  remindAt?:string;originalExpiresAt?:string
  suggestedAt?:string // projected from an unedited, explicit request on read
}
const day=86_400_000
export const maxReminderDelay=30*day
export function isCompanionScheduled(item:MemoryItem,now:number):item is MemoryItem&{remindAt:string}{
  return item.status==='pending'&&Date.parse(item.expiresAt)>now&&!!item.remindAt&&Date.parse(item.remindAt)>now
}
export function isCompanionPending(item:MemoryItem,now:number){
  return item.status==='pending'&&Date.parse(item.expiresAt)>now&&(!item.remindAt||Date.parse(item.remindAt)<=now)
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
}
export type HistoryConsent={confirmed:true;rev:number}
export type CompanionAction=
  | {op:'configure';settings:CompanionSettings}
  | {op:'review'|'recent'}
  | {op:'clear';history?:HistoryConsent}
  | {op:'add';text:string}
  | {op:'draft';id:string}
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

export function isDirectWatch(text:string){
  const s=text.normalize('NFKC').trim()
  return !indirect(s)&&/^(?:请|麻烦)?(?:你)?(?:帮我|替我|给我)?(?:我想|我要|我希望|我需要)?(?:你)?(?:从(?:现在|今天|明天)(?:起|开始)?[, ]*)?(?:长期|持续|定期|一直|每天|每周|每月|每个工作日|帮我盯|提醒我|盯(?:住|着)|关注|跟踪|追踪|留意|监控|跟进|检查|复查|核对|查询)/.test(s)&&
    /持续|每天|每周|每月|每个工作日|定期|一直|提醒我|帮我盯|长期/.test(s)&&
    /追踪|跟踪|提醒|复查|关注|检查|盯|查询|监控|留意|核对|跟进/.test(s)
}
