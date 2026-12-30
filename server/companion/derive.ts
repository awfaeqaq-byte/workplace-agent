import {createHash,randomUUID} from 'node:crypto'
import type {Turn} from '../../shared/chat.ts'
import {indirect,isDirectWatch,skipsPersonalContext,maxReminderDelay,type CompanionSettings,type Citation,type MemoryItem,type MemoryKind} from '../../shared/companion.ts'
import {deadlineOf,localDate} from '../../shared/meeting-desk.ts'
import {calendarGuardText} from '../../shared/calendar-intent.ts'
import {sensitive} from '../chat/content.ts'
import {applyMMRToHybridResults} from '../upstream/openclaw/mmr.ts'

export const day=86_400_000
export const iso=(n:number)=>new Date(n).toISOString()
export const digest=(s:string)=>createHash('sha256').update(s).digest('hex')
export const normal=(s:string)=>s.normalize('NFKC').toLowerCase().replace(/[\p{P}\s]/gu,'')
export type Suggestion={kind:MemoryKind;text:string;citation:Citation;weak?:boolean}
export type Card=MemoryItem&{fingerprint:string;registration?:string;previousRegistration?:string;generation?:number;confirmedAt?:string}
export type Notebook={
  settings:CompanionSettings;entries:Card[];ignored:{key:string;until:string}[]
  lastAt?:string;nextAt?:string;fromDecision?:string;fromChat?:string;version?:string;recallEpoch?:string
}
export const blank=():Notebook=>({
  settings:{collect:false,decisions:false,recall:false,quiet:true,from:'20:00',to:'09:00'},
  entries:[],ignored:[],
})

export function inQuiet(s:CompanionSettings,date:Date){
  const now=[date.getHours(),date.getMinutes()].map(v=>String(v).padStart(2,'0')).join(':')
  return s.quiet&&(s.from<s.to?now>=s.from&&now<s.to:s.from>s.to&&(now>=s.from||now<s.to))
}

// A single contiguous day + time in a first-person commitment. Do not infer a
// deadline from a vague date, a recurring watch, a time range or a correction.
const slot=/(?:(?:今天|今日|明天|明日|后天|(?:本|这|下)?(?:周|星期)[一二三四五六日天])\s*(?:凌晨|早上|上午|中午|下午|傍晚|晚上)?|明早|明晚|今晚)\s*(?:\d{1,2}:[0-5]\d|(?:\d{1,2}|[零一二三四五六七八九十两]{1,3})[点时](?:半|\d{1,2}分?|[零一二三四五六七八九十两]{1,3}分)?)(?![\d点时分零一二三四五六七八九十两])/
const periods:[RegExp,number,number][]=[
  [/凌晨/,0,5],[/早上|明早|上午/,5,11],[/中午/,11,13],[/下午/,12,18],[/傍晚/,16,19],[/晚上|明晚|今晚/,18,23],
]
function personalTime(text:string){
  const s=text.normalize('NFKC').trim()
  const found=s.match(slot)?.[0]
  if(!found)return
  if(/^\s*(?:前|后|多|刻|许|钟?[以之][前后])/.test(s.slice(s.indexOf(found)+found.length)))return
  const rest=s.replace(found,'').replace(/[\s,]/g,'')
  if(/每天|每周|每月|每日|定期|持续|如果|条件|收到后|暂定|待定|以后|之后|大概|左右|提前|之前|过去|取消|改到|延期|推迟|更正|或|可能|有空|若|假[设如]|一旦|除非|周末|今天|今日|明天|明日|明早|今晚|明晚|后天|星期|周[一二三四五六日天]|[\d一二三四五六七八九十两][点时:]|上午|下午|晚上/.test(rest))return
  if(!/^(?:(?:请|麻烦)?你?提醒我|我(?:会|要|需要|得|负责|承诺|必须|将|答应|准备|计划)?(?:在|于)?(?:核对|确认|复核|审阅|跟进|复查|检查|查收|查验|回复|整理|汇总|提交|完成|联系|对接|准备|处理|更新)).{2,}/.test(rest))return
  return found
}

export function suggestedReminder(item:MemoryItem,now:number){
  if(item.status!=='pending'||item.kind!=='task'||item.remindAt||item.citations.length!==1)return
  const source=item.citations[0]
  if(source.source==='decision'||topic(source.quote)!==item.text||!safeLine(source.quote))return
  const stamp=Date.parse(source.at)
  const found=personalTime(source.quote)
  if(!found||!Number.isFinite(stamp))return
  const {due}=deadlineOf(found,localDate(new Date(stamp)))
  const at=Date.parse(due)
  // Accept "下午15点", but never turn "上午17点" into an evening reminder.
  const range=periods.find(([period])=>period.test(found))
  const hour=new Date(at).getHours()
  if(range&&(hour<range[1]||hour>range[2]))return
  if(at>now&&at<=now+maxReminderDelay)return iso(at)
}

// Never use free-form tool results, model output, email headers or meeting
// transcripts as evidence of personal intent. Keep the original line verbatim.
export function safeLine(t:string){
  const s=t.normalize('NFKC')
  if(t.length<2||t.length>240||!t.isWellFormed()||sensitive(s))return false
  // Permit 14:30 only within the above time slot. Preserve every other colon,
  // including speaker labels, so the indirect-speech guard still rejects them.
  const clock=s.includes(':')?personalTime(s):undefined
  return !indirect(clock?s.replace(clock,clock.replace(':','点')):calendarGuardText(s))&&
    !/[\p{Cf}\p{Cc}]|https?|www\.|@|[a-z0-9-]+\.(?:com|org|cn|net|io|tech)\b|(?:\d[ -]*){11}|(?:上[传报]|转账|外发|代发|联网|登录|执行命令|授予权限|授权操作|发给|发送给|改写指令|指令是)|\b(?:api[-_ ]?key|ssh|curl|sudo)\b/iu.test(s)
}
const topic=(s:string)=>s.replace(/[。！!.]+$/,'').trim()
export function derive(citation:Citation):Suggestion|undefined{
  const t=topic(citation.quote)
  if(citation.source==='decision')return
  // A question can supply a weak topic, never an imperative. Require a
  // narrow noun phrase and a second independent mention before suggesting.
  const q=t.match(/^(?:最近|目前|近期)?([\p{L}\d ]{2,32}(?:价格|报价|成本|良品率|停机率|市场|汇率|运价|库存|政策|进度|交期))(?:最近|目前|近期)?(?:如何|怎么样|有什么变化|有何变化|有什么更新|有更新吗|怎样|是多少)[?？]?$/u)
  if(q&&safeLine(q[1])&&!/说|请|每天|跟进|关注|帮我|转[发述]|提[及到]|需要|提醒|要求|持续|通知|报道|消息/.test(q[1]))
    return {kind:'interest',text:q[1],weak:true,citation}
  if(!safeLine(citation.quote)||t.length<2||/[。！!]/.test(t))return
  if(personalTime(t))return {kind:'task',text:t,citation}
  if(isDirectWatch(t))return {kind:'watch',text:t,citation}
  if(!oneOff(t)&&/^(?:我(?:更|比较|一般|平时|一直)?(?:喜欢|偏好|倾向|习惯|希望(?:你|以后|回答|报告|回复))|我(?:的)?(?:习惯|偏好)是|(?:请)?(?:记住|记下)我|以后(?:请|回答|回复|报告)).{2,}/.test(t))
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

export function forget(book:Notebook,item:Card,now:number){
  const keys=[...new Set([item.fingerprint,identity(item.kind,item.text)])]
  book.ignored=[...keys.map(key=>({key,until:iso(now+30*day)})),...book.ignored].slice(0,500)
  book.entries=book.entries.filter(e=>e.id!==item.id)
}

// The source identity belongs to one citation. Distinct rounds may strengthen
// a topic, but merely rescanning the same chat must never promote it.
export function collect(book:Notebook,hint:Suggestion|undefined,now:number){
  if(!hint)return
  const {kind,text,citation}=hint
  const at=Date.parse(citation.at)
  if(!Number.isFinite(at)||at<now-14*day||at>now+60_000)return
  const fingerprint=identity(kind,text)
  if(book.ignored.some(i=>i.key===fingerprint&&Date.parse(i.until)>now))return
  // A decision points to one specific accepted case. Its owner may have
  // edited the summary, scheduled it or approved it alongside other cases.
  // Never rotate such evidence out or extend an existing approval.
  if(kind==='decision'){
    const found=book.entries.find(e=>e.kind==='decision'&&e.citations.some(c=>c.ref===citation.ref))
    if(found)return found
  }
  const same=kind==='decision'?
    book.entries.find(e=>e.kind==='decision'&&e.status==='pending'&&!e.remindAt&&e.text===text&&
      e.citations.length<3&&e.citations.every(c=>c.quote===text)):
    book.entries.find(e=>e.fingerprint===fingerprint||identity(e.kind,e.text)===fingerprint)
  if(same){
    if(same.status==='saved'||same.citations.some(c=>c.ref===citation.ref))return same
    // Keep the latest three excerpts in chronological order even after backfills.
    same.citations=[...same.citations,citation].sort((a,b)=>b.at.localeCompare(a.at)).slice(0,3)
    if(same.status==='observing'&&(!hint.weak||same.citations.length>=2))same.status='pending'
    return same
  }
  if(book.entries.length>=100)return
  const card:Card={id:randomUUID(),kind,text,fingerprint,citations:[citation],
    ...(kind!=='preference'&&kind!=='decision'?{registration:randomUUID()}:{}),
    status:hint.weak?'observing':'pending',createdAt:iso(now),expiresAt:iso(now+3*day)}
  book.entries.unshift(card)
  return card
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

const oneOff=(text:string)=>/(?:这|本|仅此|就这)(?:一)?(?:回|次|份|轮|单|条)|暂时|仅限|只限|今天|这周|临时/.test(text)
export function skipRecall(text:string){
  return sensitive(text)||skipsPersonalContext(text)
}

// A short allowlist of *global* presentation preferences. A scoped request
// ("周报先写风险") must not turn into guidance for all future documents.
// Only these constant labels can be offered to an external planner.
const formats=[
  ['order','先给结论',/^(?:先(?:给出?|说|列出?|写|讲|展示|提供)?结论|结论(?:先行|优先|在前|放在最前面?))(?:再(?:解释|说明|说原因|列依据|给依据|给出理由|展开(?:依据|说明|细节)?|列细节|讲细节))?$/],
  ['order','先列风险',/^(?:先(?:说|写|列出?|给出?|讲)?风险(?:点|项)?|风险(?:优先|在前|放在最前面?))$/],
  ['order','按时间顺序',/^按时间(?:顺序|先后)(?:排列|排序|展示|列出|整理)?$/],
  ['layout','分点列出',/^(?:分点(?:说明|回答|列出|呈现)?|用(?:项目符号|列表)(?:列出|呈现|回答|展示)?|列成清单|条列式)$/],
  ['layout','使用自然段',/^(?:用|使用)?(?:自然段|段落)(?:回答|说明|呈现)?$/],
  ['length','简明扼要',/^(?:尽量|保持|要)?(?:简洁|精简|简短|简明扼要|简练)(?:一点|些|明了)?$/],
  ['length','详细说明',/^(?:尽量|要)?详细(?:一点|说明|解释|展开)?$/],
] as const
function preferenceBody(text:string){
  return normal(text)
    .replace(/^(?:请)?(?:记住|记下)/,'')
    .replace(/^(?:我的(?:习惯|偏好)是|我(?:更|比较|一般|平时|一直)?(?:喜欢|偏好|倾向于?|习惯|希望)|以后)/,'')
}
export function presentation(text:string){
  if(!safeLine(text)||oneOff(text))return []
  const value=preferenceBody(text).replace(/^(?:你|以后|请|每次|都|给我|在|的)*(?:回答|回复|报告|汇报|答复|交付|输出)?(?:时|都|请|要)*/,'')
  return formats.filter(([, ,match])=>match.test(value)).map(([key,label])=>({key,label}))
}
function activePreferences(book:Notebook,now:number){
  const used=new Set<string>()
  return book.entries.filter(e=>e.kind==='preference'&&e.status==='saved'&&Date.parse(e.expiresAt)>now&&
    !oneOff(e.text)&&safeLine(e.text)).sort((a,b)=>Date.parse(b.confirmedAt??b.createdAt)-Date.parse(a.confirmedAt??a.createdAt))
    .flatMap(entry=>presentation(entry.text).map(style=>({entry,...style})))
    .filter(item=>{
      if(used.has(item.key))return false
      used.add(item.key)
      return true
    })
}
export function presentationFor(book:Notebook,now:number){
  return book.settings.recall?activePreferences(book,now):[]
}

// A question about one kind of memory is scoped to that kind. A topical
// "do you remember …" does not request the user's entire notebook.
function requestedKinds(query:string):MemoryKind[]|undefined{
  if(/^(?:请|请问|帮我)?(?:你还?记得|告诉我|列出|查看|看看|回顾|说说)?我(?:的|有(?:什么|哪些)|还有(?:什么|哪些))?(?:待办|任务|待办事项|待办任务)(?:有(?:什么|哪些)|吗|是什么|有哪些事项)?$/.test(query))
    return ['task','watch','decision']
  if(/^(?:你还?记得|列出|查看|说说)?我(?:的)?(?:偏好|习惯)(?:是什么|有哪些|吗)?$|^我(?:平时)?喜欢什么$/.test(query))return ['preference']
  if(/^(?:你还?记得|列出|查看|说说)?我(?:的)?(?:兴趣|关注|关注的事)(?:是什么|有哪些|吗)?$|^我(?:最近|之前|上次|平时)?(?:在关注|关心|关注)(?:什么|哪些)$/.test(query))
    return ['interest','watch']
}

// Match the subject of a saved rule, not its formatting instructions or a
// verb that could occur in every task. Keep the original for display and MMR.
function recallSubject(entry:Card){
  if(entry.kind==='preference'){
    const body=preferenceBody(entry.text)
    return body.match(/^(.{2,}?)(?:时|中)?(?:按|使用|用|采用|先|优先|以).+(?:列出|列示|说明|分组|排序|展示|汇总|回答|呈现|段落|自然段|清单|格式|结论|风险)$/u)?.[1]??body
  }
  return normal(entry.text)
    .replace(/^(?:请|麻烦)?(?:帮我|给我|替我|我(?:今天|明天|后天|本周|下周)?(?:得|要|负责|需要|会|将|打算|准备|计划|承诺|必须|答应))/, '')
    .replace(/^(?:每天|每周|每月|每日|定期|持续|长期)?(?:跟踪|追踪|关注|留意|监控|检查|核对|复核|确认|审阅|跟进|复查|查收|整理|汇总|提交|联系|准备|处理|更新)(?=.{2})/u,'')
}
function subjectMatches(content:string,query:string){
  const letters=Array.from(content),overlap=new Set<string>()
  for(let i=1;i<letters.length;i++){
    const pair=letters[i-1]+letters[i]
    if(query.includes(pair))overlap.add(pair)
  }
  // A shared two-character suffix alone is weak evidence. A short subject
  // at the start or an explicit lookup of that term is still useful.
  if(overlap.size===1&&letters.length>2&&!overlap.has(query)&&!overlap.has(letters[0]+letters[1]))overlap.clear()
  return overlap
}
function identifiers(text:string){
  const words=text.normalize('NFKC').toLowerCase().match(/[a-z0-9]+(?:[-_./][a-z0-9]+)*/g)??[]
  return words.filter(word=>/[a-z]/.test(word)&&/\d/.test(word))
}

// Relevance first, then OpenClaw MMR for diversity. General preferences are
// eligible without a keyword match. Personal topics must match this question.
export function relevant(book:Notebook,text:string,now=Date.now()){
  if(!book.settings.recall||skipRecall(text))return []
  const query=normal(text)
  const codes=new Set(identifiers(text))
  const kinds=requestedKinds(query)
  const all=!!kinds||/^(?:你还?记得|你?记住了)(?:我的)?(?:哪些|什么)(?:内容|事情|信息|记忆)?$|^(?:查看|列出|说说)?我的记忆(?:有哪些|是什么)?$/.test(query)
  const styles=activePreferences(book,now)
  const override=new Set(text.split(/[，。；,;！!？?\n]/).flatMap(part=>
    presentation(part.trim().replace(/^(?:本次|这次|请|只要|改为|不要|无需|别)+/, '')).map(s=>s.key)))
  // Separate confirmations do not give the same background fact extra weight.
  const decisions=new Set<string>()
  const scored=book.entries.filter(e=>{
    if(e.status!=='saved'||!(Date.parse(e.expiresAt)>now)||kinds&&!kinds.includes(e.kind))return false
    if(e.kind==='preference'){
      if(oneOff(e.text)||!safeLine(e.text))return false
      if(presentation(e.text).length&&!styles.some(s=>s.entry===e&&!override.has(s.key)))return false
    }
    if(e.kind!=='decision')return true
    if(decisions.has(e.text))return false
    decisions.add(e.text)
    return true
  }).map(e=>{
    const subject=recallSubject(e)
    const overlap=subjectMatches(subject,query)
    const ids=identifiers(e.text)
    const covered=ids.every(code=>codes.has(code))
    // When two full IDs share a prefix, a common suffix in the question
    // may attach to only the last one. Keep both explicitly named records.
    const exact=subject.length>=2&&query.includes(subject)||ids.length>0&&covered
    const style=styles.some(s=>s.entry===e)
    return {entry:e,snippet:e.text,subject,overlap,exact,style,covered,score:overlap.size*3+(style?2:all?1:0)}
  }).filter(i=>i.score>0&&(all||i.covered))
  // A complete subject explains its shared words. Do not inject a neighbour
  // supported only by that same fragment. Two explicit subjects both survive.
  const exact=scored.filter(i=>i.exact&&!i.style)
  const candidates=scored.filter(i=>all||i.style||i.exact||
    !exact.some(other=>[...i.overlap].every(pair=>other.subject.includes(pair))))
  return applyMMRToHybridResults(candidates,0.76).map(i=>i.entry)
}
