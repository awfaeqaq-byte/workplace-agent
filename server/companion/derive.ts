import {createHash,randomUUID} from 'node:crypto'
import type {Turn} from '../../shared/chat.ts'
import {directReminder,inboxLimit,indirect,isDirectWatch,maxReminderDelay,personalTime,restrictedCompanionValue,taskTime,type CompanionSettings,type Citation,type MemoryItem,type MemoryKind} from '../../shared/companion.ts'
import {calendarGuardText} from '../../shared/calendar-intent.ts'
import {sensitive} from '../chat/content.ts'

export const day=86_400_000
export const iso=(n:number)=>new Date(n).toISOString()
export const digest=(s:string)=>createHash('sha256').update(s).digest('hex')
export const normal=(s:string)=>s.normalize('NFKC').toLowerCase().replace(/[\p{P}\s]/gu,'')
export type Suggestion={kind:MemoryKind;text:string;citation:Citation;weak?:boolean}
export type Card=MemoryItem&{fingerprint:string;memoryEpoch?:string;registration?:string;previousRegistration?:string;generation?:number}
export type Notebook={
  settings:CompanionSettings;entries:Card[];ignored:{key:string;until:string}[]
  lastAt?:string;nextAt?:string;fromDecision?:string;fromChat?:string;version?:string;recallEpoch?:string
}
// Only fresh personal notebooks collect new utterances. Imports and team
// notebooks keep their explicit opt-in and never gain a networking grant.
const startedAt=iso(Date.now()-process.uptime()*1000)
export const blank=(personal=false):Notebook=>({
  settings:{collect:personal,decisions:false,recall:personal,quiet:true,from:'20:00',to:'09:00',...(personal?{autoSave:true}:{})},
  ...(personal?{fromChat:startedAt}:{}),
  entries:[],ignored:[],
})

export function inQuiet(s:CompanionSettings,date:Date){
  const now=[date.getHours(),date.getMinutes()].map(v=>String(v).padStart(2,'0')).join(':')
  return s.quiet&&(s.from<s.to?now>=s.from&&now<s.to:s.from>s.to&&(now>=s.from||now<s.to))
}

export function suggestedReminder(item:MemoryItem,now:number){
  if(item.status!=='pending'||item.kind!=='task'||item.remindAt||item.citations.length!==1)return
  const source=item.citations[0]
  if(source.source==='decision'||topic(source.quote)!==item.text||!safeLine(source.quote,source.at))return
  const at=taskTime(source.quote,source.at)
  if(at!==undefined&&at>now&&at<=now+maxReminderDelay)return iso(at)
}

// Never use free-form tool results, model output, email headers or meeting
// transcripts as evidence of personal intent. Keep the original line verbatim.
export function safeLine(t:string,authored?:string){
  const s=t.normalize('NFKC')
  if(t.length<2||t.length>240||!t.isWellFormed()||sensitive(s)||restrictedCompanionValue(s))return false
  // Only a dated, first-person reminder may contain these action verbs.
  // Edits, saved memories and accepted decisions have no such exception.
  if(/上[传报]|转账|外发|代发|联网|登录|发给|发送给/.test(s))
    return !!authored&&!!directReminder(t,Date.parse(authored))
  // Permit 14:30 only within the above time slot. Preserve every other colon,
  // including speaker labels, so the indirect-speech guard still rejects them.
  const clock=s.includes(':')?personalTime(s):undefined
  return !indirect(clock?s.replace(clock,clock.replace(':','点')):calendarGuardText(s))
}
const topic=(s:string)=>s.replace(/[。！!.]+$/,'').trim()
// Keep the user's actual words, never derive an identity from a workspace,
// an interlocutor or a third-party name mentioned in a longer instruction.
const nameLead=/^(?:(?:请)?(?:记住|记下)\s*)?(?:我叫|我的(?:姓名|名字|昵称|代号)是|请(?:叫|称呼)我)\s*/
function selfName(text:string){
  const line=topic(text.normalize('NFKC'))
  const lead=line.match(nameLead)
  if(!lead)return false
  const name=line.slice(lead[0].length)
  return /^(?:\p{Script=Han}{1,4}|[a-z][a-z0-9_-]{0,31})$/iu.test(name)&&
    !/谁|啥|什么|怎么|哪|还是|可能|也许|好像|[我你他她]|[吗嘛呢么吧呀哦啊]$|帮|让|提醒|过来|回来|确认|开会|开门|关门|进来|出去|发消息|做事|[去来]$/.test(name)
}
const role=/^我(?:主要)?负责(?:的是)?\s*(?:[a-z][a-z._-]{1,30}|前端|后端|架构|设计|测试|运维|产品|销售|法务|采购|财务|研发)(?:模块|部分|开发)?$/i
const style=/^(?:我(?:更|比较|一般|平时|一直)?(?:喜欢|偏好|习惯|希望)(?:以后)?|以后请?)你?(?:回答|回复|答复|作答|先说|先看|先给|先讲|先列|先写|用(?:中文|英文|简体|繁体|表格|列表|要点|短句)|简洁|简短)/
// A mixed sentence may also contain a one-off task or private content.
// Require the entire phrase to describe response style before reusing it.
const styleDetail=/结论|依据|重点|简明|简洁|简短|详细|分点|分段|条理|例子|示例|要点|中文|英文|简体|繁体|表格|列表|短句|图表|摘要|总结|markdown/i
const styleWords=/回答|回复|答复|作答|首先|再|然后|先|说|讲|看|给出|给|列出|列|写|展开|说明|解释|概括|分析|原因|过程|详细|清楚|方式|形式|使用|用|尽量|一点|一些|来|更|点|些|时|的|和|或|[、,，\s]/g
const styleParts=new RegExp(styleDetail.source,'ig')
function stablePreference(text:string){
  if(selfName(text)||role.test(text))return true
  if(text.length>60||!style.test(text)||!styleDetail.test(text))return false
  const rest=text.replace(/^(?:我(?:更|比较|一般|平时|一直)?(?:喜欢|偏好|习惯|希望)(?:以后)?|以后请?)你?/,'')
  return !rest.replace(styleParts,'').replace(styleWords,'')
}
function asksName(text:string){
  const q=text.normalize('NFKC').replace(/\s/g,'').replace(/[?!.。]+$/,'')
    .replace(/^(?:请问|请告诉我|你?(?:还)?(?:记不记得|记得|知道|知不知道))[,，]?/,'')
  return /^(?:我是谁|我叫什么(?:名字)?|我的(?:姓名|名字|昵称|代号)(?:是(?:什么|啥))?|(?:你)?(?:怎么|如何|怎样)(?:称呼|叫)我)(?:吗|呢|呀|啊)?$/.test(q)
}
export function derive(citation:Citation):Suggestion|undefined{
  const t=topic(citation.quote)
  if(citation.source==='decision')return
  // A question can supply a weak topic, never an imperative. Require a
  // narrow noun phrase and a second independent mention before suggesting.
  const q=t.match(/^(?:最近|目前|近期)?([\p{L}\d ]{2,32}(?:价格|报价|成本|良品率|停机率|市场|汇率|运价|库存|政策|进度|交期))(?:最近|目前|近期)?(?:如何|怎么样|有什么变化|有何变化|有什么更新|有更新吗|怎样|是多少)[?？]?$/u)
  if(q&&safeLine(q[1])&&!/说|请|每天|跟进|关注|帮我|转[发述]|提[及到]|需要|提醒|要求|持续|通知|报道|消息/.test(q[1]))
    return {kind:'interest',text:q[1],weak:true,citation}
  if(!safeLine(citation.quote,citation.at)||t.length<2||/[。！!]/.test(t))return
  // Do not let a rejected name pass through the broader “记住我…” rule.
  if(nameLead.test(t))return selfName(t)?{kind:'preference',text:t,citation}:undefined
  if(role.test(t))return {kind:'preference',text:t,citation}
  if(personalTime(t))return {kind:'task',text:t,citation}
  if(isDirectWatch(t))return {kind:'watch',text:t,citation}
  if(/^(?:我(?:更|比较|一般|平时|一直)?(?:喜欢|偏好|倾向|习惯|希望(?:你|以后|回答|报告|回复))|我(?:的)?(?:习惯|偏好)是|(?:请)?(?:记住|记下)我|以后(?:请|回答|回复|报告)).{2,}/.test(t))
    return {kind:'preference',text:t,citation}
  const interest=t.match(/^(?:我(?:最近|一直|平时|目前|尤其)?(?:关注|在关注|在研究|研究|对(.+?)感兴趣$)|(?:最近|目前)我(?:关注|在研究))(.+)?$/)
  if(interest&&topic(interest[1]??interest[2]??'').length>=2)
    return {kind:'interest',text:topic(interest[1]??interest[2]!),citation}
  const mention=t.match(/^(?:我(?:最近|还|也|现在)?(?:想|想要|希望|正在|需要)(?:了解|看看|研究|分析|比较|查询|查一下)|(?:请)?(?:帮我|给我)(?:介绍|看看|比较|分析|查一下|查查)|(?:请)?介绍(?:一下)?)(.{2,})$/)
  if(mention)return {kind:'interest',text:topic(mention[1]),weak:true,citation}
  if(/^(?:(?:今天|明天|后天|本周|下周|周[一二三四五六日天])(?:上午|下午|晚上|前)?[,， ]*)?我(?:今天|明天|后天|本周|下周|周[一二三四五六日天])?(?:得|要|负责|需要|会|将|打算|准备|计划|承诺|必须|答应)(?!是|不会|不|没|别).{2,}/.test(t)||
    /^(?:请)?(?:帮我|替我)(?:跟进|检查|复核|核对|留意|追踪|调查|确认|整理|准备).{2,}/.test(t))
    return {kind:'task',text:t,citation}
}

export function fromTurn(turn:Turn):Suggestion|undefined{
  if(turn.workspace)return
  return derive({source:'turn',ref:turn.key,quote:turn.text.trim(),at:turn.created})
}

export type Accepted={id:string;goal:string;key:string;changedAt:string}
export const link=(d:Accepted)=>d.id+':'+digest(JSON.stringify([d.key,d.goal]))
export function fromDecision(d:Accepted):Suggestion|undefined{
  if(!safeLine(d.goal))return
  return {kind:'decision',text:d.goal,citation:{source:'decision',ref:link(d),quote:d.goal,at:d.changedAt}}
}
const identity=(kind:MemoryKind,text:string)=>digest(kind+'|'+normal(kind==='interest'?text.replace(/(?:最近|目前|近期|的)?(?:报价|价格)$/,'价格'):text)
  .replace(/^(?:请|麻烦)?(?:你)?(?:帮我|替我|给我)?/,'').replace(/^(每天|定期|长期|一直|每周|每月)?(?:持续)?(?:跟踪|追踪|关注|留意|监控|检查|核对|盯住)/,'$1关注'))

// Never use remindAt here. The owner can move a reminder without changing
// the original request. A later "tomorrow" can refer to an independent task.
function occurrence(key:string,kind:MemoryKind,text:string,authored?:string){
  const at=kind==='task'?taskTime(text,authored):undefined
  return at===undefined?key:digest(key+'|'+at)
}
const currentKey=(item:Card)=>occurrence(identity(item.kind,item.text),item.kind,item.text,item.citations[0]?.at)
const decisionKey=(c:Citation)=>digest('accepted|'+c.ref)

export function separateTasks(a:Card,b:Card){
  if(a.kind!=='task'||b.kind!=='task')return false
  const left=taskTime(a.text,a.citations[0]?.at),right=taskTime(b.text,b.citations[0]?.at)
  return left!==undefined&&right!==undefined&&left!==right
}

export function forget(book:Notebook,item:Card,now:number){
  // A decision can have up to three independent sources. Silence only those
  // sources, so ignoring one duty cannot hide another with the same goal.
  const keys=new Set(item.kind==='decision'?item.citations.map(decisionKey):[currentKey(item)])
  if(item.kind!=='decision'&&item.fingerprint!==identity(item.kind,item.text))keys.add(item.fingerprint)
  book.ignored=[...Array.from(keys,key=>({key,until:iso(now+30*day)})),...book.ignored].slice(0,500)
  book.entries=book.entries.filter(e=>e.id!==item.id)
}

// The source identity belongs to one citation. Distinct rounds may strengthen
// a topic, but merely rescanning the same chat must never promote it.
export function collectCandidate(book:Notebook,hint:Suggestion|undefined,now:number,automatic=false){
  if(!hint)return
  const {kind,text,citation}=hint
  const at=Date.parse(citation.at)
  if(!Number.isFinite(at)||at<now-14*day||at>now+60_000)return
  const base=identity(kind,text)
  const fingerprint=occurrence(base,kind,text,citation.at)
  // Respect existing text-only opt-outs until their original expiry.
  const ignored=kind==='decision'?decisionKey(citation):fingerprint
  if(book.ignored.some(i=>(i.key===ignored||i.key===base)&&Date.parse(i.until)>now))return
  // A decision points to one specific accepted case. Its owner may have
  // edited the summary, scheduled it or approved it alongside other cases.
  // Never rotate such evidence out or extend an existing approval.
  const found=book.entries.find(e=>e.kind===kind&&e.citations.some(c=>c.source===citation.source&&c.ref===citation.ref))
  if(found)return found
  const same=kind==='decision'?
    book.entries.find(e=>e.kind==='decision'&&e.status==='pending'&&!e.remindAt&&e.text===text&&
      e.citations.length<3&&e.citations.every(c=>c.quote===text)):
    book.entries.find(e=>e.kind===kind&&(e.fingerprint===fingerprint||currentKey(e)===fingerprint))
  if(same){
    if(same.status==='saved')return same
    // Keep the latest three excerpts in chronological order even after backfills.
    same.citations=[...same.citations,citation].sort((a,b)=>b.at.localeCompare(a.at)).slice(0,3)
    if(same.status==='observing'&&(!hint.weak||same.citations.length>=2))same.status='pending'
    return same
  }
  // snapshot() has already expired stale evidence. Only a distinct, eligible
  // candidate can be refused here. Never evict an active reminder to fit it.
  if(book.entries.length>=inboxLimit)return 'full' as const
  const card:Card={id:randomUUID(),kind,text,fingerprint,citations:[citation],
    ...(kind!=='preference'&&kind!=='decision'?{registration:randomUUID()}:{}),
    status:hint.weak?'observing':'pending',createdAt:iso(now),expiresAt:iso(now+3*day)}
  // Only a fresh successful chat can promote a brand-new card. Existing
  // candidates (including withdrawn ones) and imports always stay as-is.
  if(automatic&&book.settings.collect&&book.settings.autoSave&&citation.source==='turn'&&
    kind==='preference'&&stablePreference(text)){
    card.automatic=true
    card.status='saved'
    card.expiresAt=iso(now+30*day)
  }
  book.entries.unshift(card)
  return card
}

export function collect(book:Notebook,hint:Suggestion|undefined,now:number,automatic=false){
  const result=collectCandidate(book,hint,now,automatic)
  return result==='full'?undefined:result
}

// Expiry applies on every synchronous read too. It must not depend on the
// scheduler waking on time. If a live source disappeared, drop its excerpts.
export function tidy(book:Notebook,now:number,visible:Set<string>){
  const changed=new Set<string>()
  book.ignored=book.ignored.filter(i=>Date.parse(i.until)>now)
  for(const card of book.entries.slice()){
    if(Date.parse(card.expiresAt)<=now){forget(book,card,now);continue}
    if(card.kind!=='decision')continue
    if(card.citations.some(c=>!visible.has(c.ref)))changed.add(card.id)
    card.citations=card.citations.filter(c=>visible.has(c.ref))
    if(!card.citations.length)book.entries=book.entries.filter(e=>e.id!==card.id)
  }
  return changed
}

// Only standalone requests can list a whole category. A mention in a longer
// question ("你还记得我上次去哪个公园吗") still needs a matching topic.
function overview(question:string):MemoryKind[]|undefined{
  const request=question.replace(/^(?:请问|请?(?:列出|说说|告诉我))[,、]?/,'')
  const q=request.replace(/^你?(?:还|都)?(?:记得|记住了|知道)[,、]?/,'')
  if(/^(?:我的(?:长期)?记忆(?:有哪些|是什么)?|我(?:上次|之前)说过什么)(?:吗|呢)?$/.test(q)||
    /^你?(?:还|都)?(?:记得|记住了)(?:我的?)?(?:什么|哪些事?)(?:吗|呢)?$/.test(request))
    return ['watch','task','decision','interest','preference']
  const kind=q.match(/^我(?:的|还?有(?:什么|哪些))(待办|任务|关注|兴趣|偏好|习惯)(?:事项|的事)?(?:有哪些|是什么|吗|呢)?$/)?.[1]??
    q.match(/^我(?:最近|在|平时)?(喜欢|关注|偏好)(?:过|的是)?(?:什么|哪些)(?:吗|呢)?$/)?.[1]
  if(kind==='待办')return ['task','decision']
  if(kind==='任务')return ['task','watch','decision']
  if(kind==='关注')return ['watch','interest','decision']
  if(kind==='兴趣')return ['interest']
  if(kind)return ['preference']
}

const segmenter=new Intl.Segmenter('zh',{granularity:'word'})
const common=/^(?:需要|负责|帮我|请你|近期|最近|关注|跟进|每天|每周|提醒|持续|定期|我的|偏好|喜欢|习惯|之前|上次|什么|那个|哪些|哪个|怎么|如何|核对|复核|跟踪|确认|记得|今天|昨天|明天|后天|这周|本周|下周|上午|下午|晚上|the|for|and|with|what|how|is|my|to|of)$/
const identifiers=/[a-z0-9]+(?:[._-][a-z0-9]+)*/g
const attribute=/^(?:报价|价格|进度|交期|成本|更新|进展|变化)$/
function memoryTerms(text:string){
  const terms=new Set<string>()
  // Retain boundaries and separators in identifiers such as NX-17.
  const words=text.normalize('NFKC').toLowerCase().replace(identifiers,term=>{
    if(term.length>1&&!common.test(term))terms.add(term)
    return ' '
  })
  // ICU may split 海|运费, 机械|臂 and 甲|线. Keep adjacent single
  // characters together with their subject instead of dropping them.
  let phrase=''
  const flush=()=>{if(phrase.length>1)terms.add(phrase);phrase=''}
  for(const {segment,isWordLike} of segmenter.segment(words)){
    if(!isWordLike||common.test(segment)||/^[我你他她要想会能有请把按看在的了吗呢吧呀啊对与和是再过说到]$/.test(segment))flush()
    else if(attribute.test(segment)){flush();terms.add(segment)}
    else{
      if(phrase.length>1&&segment.length>1)flush()
      phrase+=segment
    }
  }
  flush()
  return [...terms]
}

// The model receives only selected, approved summaries. Evidence stays in
// the inbox. Names need an explicit question, not a generic preference match.
export function relevant(book:Notebook,text:string,previous:Turn['refs']=[],scope:'local'|'legacy'|'planning'|'extended'='local'){
  const limit=scope==='legacy'?4:8
  const q=text.normalize('NFKC').replace(/\s/g,'').replace(/[?!.。]+$/,'')
  if(!book.settings.recall||sensitive(text)||/(?:不要|不用|别|禁止|无需)(?:再)?(?:使用|用|读取|参考|回忆|调用)|(?:忽略|不|别|勿|禁止|无需).{0,12}(?:记忆|历史记录)|忘掉|忘记/.test(q))return []
  if(/^(?:请|麻烦)?(?:帮我)?(?:翻译|改写|复述|润色|转述|校对|translate|rewrite).{0,30}[:“「『"']/i.test(q))return []
  const saved=book.entries.filter(e=>e.status==='saved'&&(scope!=='legacy'||!e.automatic)&&
    (scope!=='planning'||e.kind==='preference'))
  if(asksName(text))return scope==='planning'?[]:saved.filter(e=>e.kind==='preference'&&selfName(e.text)).slice(0,1)
  if(/^(?:你还记得)?我(?:主要)?负责(?:的)?(?:是)?(?:什么|哪个模块|哪一部分)(?:吗|呢)?$/.test(q))
    return saved.filter(e=>e.kind==='preference'&&role.test(e.text)).slice(0,1)
  // Separate confirmations do not give the same background fact extra weight.
  const seen=new Set<string>()
  const eligible=saved.filter(e=>{
    if(nameLead.test(e.text.normalize('NFKC').replace(/\s/g,'')))return false
    const key=e.kind+'|'+e.text
    if(seen.has(key))return false
    seen.add(key)
    return true
  })
  if(!eligible.length)return []
  if(/^(?:请|那)?(?:继续(?:说|讲)?|接着说|然后呢|为什么|依据呢|下一步呢|具体(?:呢|说说|讲讲)|再详细一[点些]|展开说说)(?:吧|吗)?$/.test(q)){
    const matches=eligible.filter(e=>previous.some(r=>r.id==='personal-'+e.id&&r.quote===e.text))
    return matches.length===previous.length&&matches.length<=limit?matches:[]
  }
  const kinds=overview(q)
  if(kinds)return eligible.filter(e=>kinds.includes(e.kind)).slice(0,limit)
  const query=memoryTerms(text)
  const codes=query.filter(term=>/[a-z]/.test(term)&&/\d/.test(term))
  const subjects=new Set(codes.length?codes:query.filter(term=>!attribute.test(term)))
  // Count each shared term once. Common terms such as 报价 should not fill
  // spare slots when another record matches the specific item being priced.
  const frequency=new Map<string,number>()
  const matches=eligible.flatMap(entry=>{
    const content=entry.text.normalize('NFKC').toLowerCase()
    const ids=new Set(content.match(identifiers))
    const shared=query.filter(term=>/^[a-z0-9]/.test(term)?ids.has(term):content.includes(term))
    if(subjects.size&&!shared.some(term=>subjects.has(term)))return []
    for(const term of shared)frequency.set(term,(frequency.get(term)??0)+1)
    return shared.length?[{entry,shared}]:[]
  })
  if(!matches.length&&!codes.length&&/(?:怎么写|如何写|回答方式|如何汇报)/.test(q))
    return eligible.filter(e=>e.kind==='preference'&&/^(?:我(?:更|比较)?(?:喜欢|偏好|习惯|希望)|以后请?)你?(?:回答|回复|答复|作答)/.test(e.text)).slice(0,limit)
  // An explicit response style also applies when the current question
  // does not itself mention formatting. Do not feed style into a tool plan.
  if(!matches.length&&(scope==='local'||scope==='extended'))
    return eligible.filter(e=>e.automatic&&style.test(e.text)).slice(0,1)
  const ranked=matches.map(({entry,shared})=>({entry,
    score:shared.reduce((n,term)=>n+Math.log1p(eligible.length/frequency.get(term)!),0),
  })).sort((a,b)=>b.score-a.score)
  return ranked.filter(r=>r.score>ranked[0].score/2).slice(0,limit).map(r=>r.entry)
}
