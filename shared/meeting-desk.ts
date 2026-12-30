// Local, deterministic candidate extraction. As with nanoMuse's evidence
// review, keep source fragments intact and only offer a bounded action.
// A suggestion is not a standing instruction. Scheduling belongs to Live.
import {parseSubtitles,subtitleLabel} from './meeting-subtitles.ts'
export type MeetingQuote={line:number;speaker:string;text:string;time:string;id?:string}
export type MeetingItem={
  id:string; owner:string; action:string; deadline:string; due:string; condition:string
  kind:'commitment'|'question'|'change'|'cancelled'|'revised'
  quotes:MeetingQuote[]
}
export const transcriptLimit=30_000
const pad=(n:number)=>String(n).padStart(2,'0')
export const localDate=(date=new Date())=>[date.getFullYear(),pad(date.getMonth()+1),pad(date.getDate())].join('-')
function number(text:string){
  if(/^\d+$/.test(text))return Number(text)
  const digit=(s:string)=>'零一二三四五六七八九'.indexOf(s.replace('两','二'))
  if(!text.includes('十'))return digit(text)
  const [tens,unit]=text.split('十')
  return (tens?digit(tens):1)*10+(unit?digit(unit):0)
}
const datePart=/(?:(?:20\d{2}[-/年])?\d{1,2}[-/月]\d{1,2}[日号]?|今天|今日|明天|明日|后天|(?:本|这|下)?(?:周|星期)[一二三四五六日天])/
const clockPart=/(凌晨|上午|早上|中午|下午|傍晚|晚上|今晚|明早|明晚)?\s*(\d{1,2}|[零一二三四五六七八九十两]{1,3})(?:[:：](\d\d)|[点时](半|\d{1,2}|[零一二三四五六七八九十两]{1,3})?分?)/
const dates=new RegExp(datePart.source,'g')
const clocks=new RegExp(clockPart.source,'g')
const relativeClock=/明早|明晚|今晚/
const moveTo=/改到|改为|改成|改至|改期至|顺延至?|推迟到?|延到|提前至|提前到|延期至|延期到/
// An explicit "from" is a precondition on the *current* appointment. It
// cannot be discarded when the next caption arrives late, after a reschedule.
export function matchesPreviousTime(text:string,day:string,prior:string){
  const parts=text.split(moveTo)
  if(parts.length!==2)return true
  const [before]=parts
  const date=datePart.test(before)
  const clock=clockPart.test(before)
  if(!clock&&!date)return true
  if(!prior)return false
  if(clock)return deadlineOf(before,day,prior.slice(0,10)).due===prior
  return deadlineOf(before+' 12:00',day).due.slice(0,10)===prior.slice(0,10)
}
export function deadlineOf(text:string,day:string,priorDay=''){
  // “从周一改到周三下午五点” contains an old day and a new time.
  // Do not silently combine the first day with the last clock.
  const after=text.split(moveTo)
  const target=after.length===2&&(datePart.test(after[1])||relativeClock.test(after[1]))?after[1]:text
  if(after.length>2||(target.match(dates)?.length??0)>1||(target.match(clocks)?.length??0)>1||
    /或(?:者)?|任选|二选一/.test(text))return {deadline:'',due:''}
  const date=target.match(datePart)
  const dm=date?.[0]??''
  const clock=target.match(clockPart)
  // Preserve the separator in e.g. "2030-01-02 15:00". The rendered
  // deadline must still be locatable when the speaker later changes it.
  const gap=date&&clock?target.slice(date.index!+dm.length,clock.index):''
  const deadline=(dm+(clock&&!gap.trim()?gap+clock[0]:clock?.[0].trim()??'')).trim()
  const none={deadline,due:''}
  if(!clock||!day||/大概|左右|待定|暂定|视情况/.test(text))return none
  const base=new Date((!dm&&!relativeClock.test(clock[1]??'')&&priorDay?priorDay:day)+'T12:00:00')
  if(!Number.isFinite(base.getTime()))return none
  if(/周|星期/.test(dm)){
    const target='一二三四五六日'.indexOf(dm.slice(-1).replace('天','日'))
    let delta=target-((base.getDay()+6)%7)
    if(dm.startsWith('下')||(delta<0&&!/^(本|这)/.test(dm)))delta+=7
    base.setDate(base.getDate()+delta)
  }else if(/\d/.test(dm)){
    const parts=dm.match(/\d+/g)!.map(Number)
    const [month,date]=parts.slice(-2)
    const year=parts.length===3?parts[0]:base.getFullYear()
    base.setFullYear(year,month-1,date)
    if(base.getMonth()!==month-1||base.getDate()!==date)return none
  }else if(dm==='后天')base.setDate(base.getDate()+2)
  else if(/明/.test(dm+clock[1]))base.setDate(base.getDate()+1)
  const period=clock[1]??''
  let hour=number(clock[2])
  const minute=clock[3]?Number(clock[3]):clock[4]==='半'?30:clock[4]?number(clock[4]):0
  if((!period&&!clock[3]&&hour<8)||hour>23||minute>59||hour<0||minute<0)return none
  if(/下午|傍晚|晚上|今晚|明晚/.test(period)&&hour<12)hour+=12
  if(period==='中午'&&hour<6)hour+=12
  if(period==='凌晨'&&hour===12)hour=0
  const due=localDate(base)+'T'+pad(hour)+':'+pad(minute)
  if(new Date(due).getHours()!==hour)return none
  return {deadline,due}
}

function revisedAction(action:string,deadline:string){
  const omit=(text:string,part:string)=>{
    const start=text.indexOf(part)
    const before=text.slice(0,start).trimEnd().replace(/([我会将])[在于]$/,'$1')
    return before+text.slice(start+part.length).replace(/^\s*(?:之?前)?\s*/,'')
  }
  if(action.includes(deadline))return omit(action,deadline)
  // A single deadline can also be spoken across two clauses.
  const date=action.match(datePart)?.[0],clock=action.match(clockPart)?.[0].trim()
  return date&&clock&&date+clock===deadline?omit(omit(action,clock),date):action
}

// SRT, WebVTT (including voice tags), and plain speaker-labelled text.
// Preserve line numbers for review. A cue without a speaker remains unassigned.
export function* fragments(raw:string){
  const subtitles=parseSubtitles(raw)
  if(subtitles){
    // Reject partial evidence on broken timelines. Comments and cue IDs
    // must never reach the room's automatic reminder grammar.
    if(subtitles.invalid.length)return
    let sourceLine=0,index=0
    for(const {speaker,time,text,line} of subtitles.lines){
      if(line!==sourceLine){sourceLine=line;index=0}
      for(const sentence of sentences(text,speaker))yield {...sentence,time,line,id:line+'-'+index++}
    }
    return
  }
  let time='',voice=''
  const lines=raw.replace(/^\uFEFF/,'').split(/\r?\n/)
  for(const [i,line] of lines.entries()){
    let text=line.trim()
    if(!text){time='';voice='';continue}
    if(/^(?:WEBVTT|NOTE\b|\d+$)/i.test(text))continue
    const cue=text.match(/^((?:\d+:)?\d\d:\d\d)(?:[.,]\d+)?\s*-->/)
    if(cue){time=cue[1];voice='';continue}
    const stamp=text.match(/^\[?(\d{1,2}:\d\d(?::\d\d)?)\]?\s+/)
    if(stamp){time=stamp[1];voice='';text=text.slice(stamp[0].length)}
    const voiceTag=text.match(/^<v(?:\.[^\s>]+)?\s+([^>]{1,24})>/)
    if(voiceTag){voice=voiceTag[1];text=text.slice(voiceTag[0].length).replace(/<\/v>$/,'')}
    const stamped=stamp?.[0].startsWith('[')
    // A device is an audio source, never a person's name or duty owner.
    if(stamped)text=text.replace(/^【(?:会议应用|麦克风)】\s*/,'')
    const timed=stamped&&subtitleLabel(text)
    const label=text.match(/^([\p{L}\d ._·-]{1,20})\s*[:：]\s*(?!\d\d(?:\s|$))/u)
    const quoted=text.match(/^([\p{L}\d·]{1,12})\s+(?=[“「"])/u)
    let speaker=voice
    if(timed){speaker=timed.name;text=timed.body}
    else if(!stamped&&label&&subtitleLabel(text)){
      speaker=label[1].trim()
      text=text.slice(label[0].length)
    }else if(quoted){speaker=quoted[1];text=text.slice(quoted[0].length)}
    if(!text){voice=speaker;continue}
    let index=0
    for(const sentence of sentences(text,speaker))yield {...sentence,line:i+1,time,id:(i+1)+'-'+index++}
    if(stamp)time=''
  }
}
function* sentences(text:string,speaker:string){
  for(const [index,part] of (text.match(/[^。！？；!?;]+[。！？；!?;]?/g)??[]).entries()){
    let sentence=part.trim()
    const next=index>0&&sentence.match(/^([\p{L}·]{2,8})[：:](?!\d)/u)
    if(next&&!speaker.startsWith('发言人待核（')&&subtitleLabel(sentence)){
      speaker=next[1]
      sentence=sentence.slice(next[0].length).trim()
    }
    if(sentence&&!/^[”」"]$/.test(sentence))yield {speaker,text:sentence}
  }
}
const work=/(?:提交|送审|整理|跟进|对接|答复|回复|回客户|核对|核查|查证|复核|盘点|比对|查阅|排查|确认|更新|检查|联系|准备|完成|交付|发给|给出|提供|报价|发出|处理|起草|审核|汇总|安排|给.{1,18}意见)/
const revision=/更正|改到|改为|改成|改至|改期|顺延|推迟|延到|提前至|提前到|延期至|延期到/
const cancel=/取消|作废|撤回|撤销|不用再|不再(?:需要|跟进|提交|处理)|无需再|先不做/
const unsure=/能否|能不能|是否|可不可以|吗|[?？]|要不要|建议|希望|或|可能|考虑|争取|不确定|有空再|应该可以|估计|也许|暂定|还没|据说|听说|转述|据称|假设|例如|比如|说过?[，,：:]?我|说[，,：:]/
const negative=/不要|不必|不会|不能|未承诺|不承诺|并未|未同意|并不|没说|不负责|别再|不能确认|没有承诺|假设/
// An explicit correction can invalidate an earlier statement. It cannot
// establish a replacement deadline, owner, or approval by itself.
const reported=/据说|听说|听到|转述|代为|别人|如果|假如|可能|建议|[“”「」"？?]|(?:他|她|他们|我们)刚才|(?:否认|不|别|没|没有|尚未|并未)(?:要|能|会)?(?:撤回|说错|说反|收回)/
export const withdrawnDecision=/(?:撤回|收回|取消|撤销|作废).{0,36}(?:决定|决议|结论)|(?:决定|决议|结论)(?:已经|已|予以|正式|先)?(?:撤回|收回|作废|撤销|取消)(?=[，,。！？；;]|$)/
export function spokenCorrection(text:string){
  if(!/(?:说|讲|弄|搞)[错反]|我.{0,5}报错了|口误|记错了|(?:更正|纠正|不对)(?:一下)?[，,：:]?不是/.test(text))return
  const wrong=text.match(/不是\s*([^，,。！？；;]{1,40}?)(?=而是|[，,。！？；;]|$)/)?.[1].trim()
  const direct=text.match(/^(?:(?:等一下|不对|不好意思)[，,])?(?:(?:我|刚才|刚刚|之前|前面|那个|这个|这里|有点|是我)[，,]?){0,3}(?:(?:说|讲|弄|搞)[错反]|报错|口误|记错|不对|(?:更正|纠正)(?:一下)?)了?/)
  const names=text.slice(direct?.[0].length??0).split('不是',1)[0].split(/[，,]/)
    .map(part=>part.split(/是|为/,1)[0].trim()).filter(Boolean)
  return {wrong,names,clear:!!wrong&&!!direct&&!reported.test(text)}
}
function retractsPromise(text:string){
  return !reported.test(text)&&/^(?:(?:刚才|刚刚)(?:说的)?(?:那个|这个)?(?:先|暂时)?不(?:发|交|做|提交|处理|跟进)了[，,])?(?:我(?:现在|本人)?)?(?:撤回|收回|撤销|取消)(?:我)?(?:刚才|刚刚|前面|之前|上一条)(?:说过|给出|做出)?(?:的)?(?:承诺|安排|任务)[。！]?$/.test(text)
}
export function matchesCorrection(original:string,wrong:string,names:string[]=[]){
  const at=original.indexOf(wrong)
  if(at<0||names.some(name=>!original.includes(name))||/(?:不|未|没有)(?:是|采用|使用|选择)?$/.test(original.slice(0,at)))return false
  const numeric=/[0-9零一二三四五六七八九十百千万亿两.]/
  return !(numeric.test(wrong[0])&&numeric.test(original[at-1]??''))&&
    !(numeric.test(wrong.at(-1)!)&&numeric.test(original[at+wrong.length]??''))
}
function conditionOf(text:string){
  const start=text.match(/(?:如果|假如|只有|前提是|除非|一旦|若|等到|待)[^，。；,]{1,55}(?=[，,]|我(?:来|会)|才|再)/)?.[0]
    ??text.match(/(?:收到|拿到|取得|通过|确认|获批|核准|等)[^，。；,]{0,36}?(?:以后|之后|后|再)/)?.[0]
  const hold=text.match(/(?:先别|暂不|先不|不得|禁止|不要)[^，。；,]{1,32}/)?.[0]
  return [start,hold].filter(Boolean).join('，')
}
export const namedSpeaker=(speaker:string)=>!!speaker&&!/^(?:未知|发言人|说话人|Speaker|主持人|匿名|会议助理|系统|未标注|未识别)|^(?:unknown(?: speaker)?|unidentified(?: speaker)?|anonymous|guest|participant|来宾|访客)(?:[ _-]*\d+)?$/i.test(speaker)
const delegated=/(?:由|交给|转给|委托|让|请|提醒|转告|询问|问|催促|安排)[\p{L}·]{1,12}(?=负责|跟进|来|在|今天|明天|下?周|于|提交|完成|整理|核对|核查|复核|检查|处理)|[，,]\s*(?!我)[\p{L}·]{2,8}负责/u
function names(speaker:string,body:string){
  if(speaker.startsWith('发言人待核（'))return ''
  const named=body.match(/(?:^|[，,])\s*(?:由|请|让|交给|负责人[：:]|责任人[：:])\s*([\p{L}·]{2,10}?)(?=负责|跟进|来|在|今天|明天|下?周|于|提交|完成|整理|核对|处理|[，,])/u)
    ??body.match(/^(?!我|今天|明天|后天|本周|下周)([\p{L}·]{2,8}?)(?=负责|承诺|答应)/u)
  if(named)return named[1]
  // A promise to ask another person does not assign their work to the
  // speaker. Keep the complete clause for manual review without an owner.
  if(!namedSpeaker(speaker)||/^(?:我们|咱们|大家|我会计|[他她你]们?(?:会|将|来|答应|负责|承诺))/.test(body)||delegated.test(body))return ''
  return speaker
}
// Names, regions and document numbers are meaningful even if both
// utterances say "合同". Remove scheduling vocabulary, not the qualifiers.
const topics=/合同|报价|交期|交付|发票|会议|报告|预算|订单|清单|附件|邮件|材料|回款|成本|客户|采购|运费|排产|方案|发货|测试|文档|需求|库存|设备|产线|付款|停机|质量|数据|销量|毛利|利润|供应商|政策|文件|记录|补货|工单|账单|回执/g
function objectName(text:string,topic:string){
  const clause=text.split(/[，,。；;！!]/).find(x=>x.includes(topic))??''
  return clause.normalize('NFKC').replace(dates,'').replace(clocks,'')
    .replace(/更正一下|更正|核对|核查|检查|复核|盘点|排查|查阅|比对|查证|跟进|整理|准备|提交|处理|完成|提醒|安排|任务|时间|我会|我来|我负责|我承诺|我将|我答应|我去|我确认|我决定|取消|撤回|撤销|作废|正式|已经|改期|推迟|延期|提前|顺延|改[到至为成]|延到/g,'')
    .replace(/[\s我从到在于将把的前已至：:]/g,'')
}
// Only a short, literal qualifier can distinguish parallel duties. A bare
// category or extra prose is insufficient proof of a different object.
export function meetingObjectLabel(text:string,topic:string){
  const name=objectName(text,topic)
  return name.includes(topic)&&text.includes(name)&&/^[\p{L}\d_-]{2,28}$/u.test(name)?name:topic
}
export function sameMeetingObject(original:string,change:string,subject:string){
  const ids=(t:string):string[]=>t.replace(dates,'').match(/[a-z]+[-_]?\d+|\d{4,}|[a-z]+/ig)??[]
  const oldIds=ids(original)
  if(ids(change).some(id=>!oldIds.includes(id)))return false
  if(!subject)return true // Time-only correction; the caller requires a unique owner and target.
  return original.includes(subject)&&change.includes(subject)&&objectName(original,subject)===objectName(change,subject)
}
export function timeOnlyChange(body:string){
  const rest=body.replace(dates,'').replace(clocks,'')
    .replace(/更正一下|更正|改期|改[到成至为]|推迟|延期|延到|提前|顺延|给出结论|给意见|[，,。！\s至从到前给：:]/g,'')
  return !rest
}
function matching(items:MeetingItem[],quote:MeetingQuote,body:string){
  const open=items.filter(x=>x.kind!=='cancelled'&&x.kind!=='change'&&x.kind!=='question'&&x.owner&&x.owner===quote.speaker)
  if(!open.length)return
  const subjects=body.match(topics)
  if(!subjects){
    // Without a named object only a plain adjustment of time can be linked.
    return timeOnlyChange(body)&&open.length===1?open[0]:undefined
  }
  const matched=open.filter(x=>subjects.every(s=>sameMeetingObject(x.quotes[0].text,body,s)))
  return matched.length===1?matched[0]:undefined
}

// A long recording is read-only. Keep its unresolved commitments indexed
// by speaker, without passing the full recording to the editable desk.
export const longMinuteLimits={statement:1200,evidence:8,activePerSpeaker:48}
type History={active:Map<string,Set<MeetingItem>>;names:WeakMap<MeetingItem,Map<string,string>>;limited:boolean}
function defer(active:Set<MeetingItem>,item:MeetingItem){
  active.delete(item)
  item.kind='question'
  item.deadline=item.due=''
}
function reviewChange(history:History,quote:MeetingQuote,body:string,complete:boolean){
  const active=history.active.get(quote.speaker)
  if(!active?.size||/刚才的决定|决议|提议|据说|听说|转述|也许|是否|吗|呢/.test(body))return
  const subjects=[...new Set(body.match(topics)??[])]
  if(!subjects.length&&!timeOnlyChange(body)&&!/(撤回|取消|作废|撤销).{0,8}(安排|承诺|任务|提醒)/.test(body))return
  // A speaker with an unusually large backlog cannot be resolved reliably.
  // Each discarded commitment is visited at most once, not on every change.
  if(active.size>longMinuteLimits.activePerSpeaker){
    for(const item of active)defer(active,item)
    history.limited=true
    return
  }
  // A generic "合同" can refer to either "甲方合同" or "乙方合同".
  // Never attach the same change to two distinct pieces of evidence.
  const keys=subjects.map(subject=>({subject,name:objectName(body,subject)}))
  const possible=[...active].filter(item=>!keys.length||keys.some(({subject,name})=>{
    const first=item.quotes[0].text
    if(!first.includes(subject))return false
    const cached=history.names.get(item)??new Map<string,string>()
    if(!cached.has(subject)){
      cached.set(subject,objectName(first,subject))
      history.names.set(item,cached)
    }
    const original=cached.get(subject)
    return original===name||original===subject||name===subject
  }))
  if(complete&&possible.length===1&&matching(possible,quote,body))return possible[0]
  for(const item of possible)defer(active,item)
}
export function identify(raw:string,day:string):MeetingItem[]{
  if(raw.length>transcriptLimit)throw Error('本次会议最多处理 30,000 字符。')
  return collect(raw,day)
}
export function minuteCandidates(raw:string,day:string){
  if(raw.length<=transcriptLimit)return {items:identify(raw,day),limited:false}
  const history:History={active:new Map(),names:new WeakMap(),limited:false}
  return {items:collect(raw,day,history),limited:history.limited}
}
function collect(raw:string,day:string,history?:History):MeetingItem[]{
  const items:MeetingItem[]=[]
  const seen=new Set<string>()
  let previous=''
  for(const quote of fragments(raw)){
    // A pathological unpunctuated block cannot safely establish a task.
    // Keep it in the source and avoid running the scheduling grammar on it.
    if(history&&quote.text.length>longMinuteLimits.statement){history.limited=true;continue}
    const body=quote.text.replace(/^[“「"]|[”」"]$/g,'')
    const signature=quote.speaker+'\n'+promiseText(quote.text)
    const question=unsure.test(body)||/[“”「」"]/.test(quote.text)
    const cancelled=cancel.test(body)&&!/不取消|别取消|未取消|取消不了|取消吗/.test(body)
    const changed=revision.test(body)
    // A → B → A is a second change back to A, not a repeated caption.
    if(previous===signature)continue
    previous=signature
    if(seen.has(signature)&&!changed&&!cancelled)continue
    const owner=names(quote.speaker,body)
    const condition=conditionOf(body)
    const info=deadlineOf(body,day)
    const timedSelf=!!info.due&&/^我(?:在|于)?\s*(?:今[天日晚]|明[天日早晚]|后天|(?:下|本|这)?(?:周|星期)|\d)/.test(body)&&
      /(?:点半?|时|分|[:：]\d\d)\s*(?:之?前)?\s*(?:去|来)?(?:核对|核查|复核|盘点|排查|查证|查阅|比对|整理|准备|提交|完成|联系|检查)/.test(body)&&
      !/可能|也许|如果|有没有|(?:想|能|要|好|行)吗|看看|讨论|大概|考虑|预计|待定|的话|不|没/.test(body)
    const explicit=timedSelf||/我(?:会(?!计)|来(?!了)|负责|承诺|答应|将|去)|负责|承诺|由.+(?:来|处理)|安排给/.test(body)||
      !!info.deadline&&/我.{0,12}前/.test(body)&&work.test(body)
    if(withdrawnDecision.test(body)||/(?:不|未|别|没有|无法|不能|尚未)(?:取消|撤回|撤销|作废)|不改期|不要改|不改到|不能改/.test(body))continue
    const retract=retractsPromise(quote.text)
    const correction=spokenCorrection(quote.text)
    if((retract||correction?.clear)&&namedSpeaker(quote.speaker)){
      const active=history?.active.get(quote.speaker)
      const pool=history?[...active??[]]:items.filter(item=>(item.kind==='commitment'||item.kind==='revised')&&
        !item.condition&&item.owner===quote.speaker&&item.quotes[0].speaker===quote.speaker)
      const possible=retract?pool:pool.filter(item=>matchesCorrection(item.quotes.at(-1)!.text,correction!.wrong!,correction!.names))
      if(possible.length===1){
        const item=possible[0]
        item.kind=retract?'cancelled':'change'
        item.quotes.push(quote)
        item.deadline=item.due=''
        active?.delete(item)
        seen.delete(quote.speaker+'\n'+promiseText(item.quotes[0].text))
        seen.add(signature)
        continue
      }
      // There may be two projects or two people using the same display name.
      // Keep each original separate, with no inferred new date or owner.
      for(const item of possible){
        item.kind='question'
        item.deadline=item.due=''
        active?.delete(item)
      }
    }
    if((changed||cancelled)&&!question&&!negative.test(body)&&!condition&&owner===quote.speaker){
      const target=history?reviewChange(history,quote,body,cancelled||!!info.due):matching(items,quote,body)
      if(target&&target.owner===owner&&(cancelled||info.deadline&&matchesPreviousTime(body,day,target.due))){
        seen.add(signature)
        if(history&&target.quotes.length>=longMinuteLimits.evidence)history.limited=true
        target.quotes.push(quote)
        if(cancelled){
          target.kind='cancelled'
          target.deadline=target.due=''
          history?.active.get(owner)?.delete(target)
          seen.delete(quote.speaker+'\n'+promiseText(target.quotes[0].text))
        }
        else{
          target.kind='revised'
          if(target.deadline)target.action=revisedAction(target.action,target.deadline)
          Object.assign(target,deadlineOf(body,day,target.due.slice(0,10)))
        }
        continue
      }
    }
    const proposal=changed||cancelled
    const candidate=explicit||!!info.deadline&&work.test(body)||/^(?:请|由|行动项|待办|负责人|责任人)/.test(body)&&work.test(body)
    if(!proposal&&!candidate&&!(question&&(work.test(body)||/挪到|交期|合同|发货|付款|回款|到账|订单|推迟/.test(body))))continue
    if(!proposal&&negative.test(body.split(/[，,]/)[0])&&!question)continue
    seen.add(signature)
    const assigned=!!owner&&quote.speaker!==owner
    const kind=proposal?'change':question||assigned||!explicit||!owner?'question':'commitment'
    const action=body.replace(/[。！]$/,'').trim()
    const item:MeetingItem={id:quote.id,owner:kind==='question'&&!explicit?'':owner,action,condition,kind,quotes:[quote],...info}
    items.push(item)
    if(history&&kind==='commitment'&&owner&&!condition){
      const active=history.active.get(owner)??new Set<MeetingItem>()
      active.add(item)
      history.active.set(owner,active)
    }
  }
  return items
}

// Suggested verification steps, labelled separately from the transcript.
export function nextCheck(item:MeetingItem){
  const t=item.quotes.map(q=>q.text).join(' ')
  if(item.kind==='cancelled')return '核对取消范围。已创建的职责须另行停止。'
  if(item.kind==='change')return '找原承诺人确认变更涉及的事项和新时间，保留旧安排直到确认。'
  const ask=item.owner?'向'+item.owner+'核对':'先确认负责人，再核对'
  if(/合同|交期|延期|推迟|挪到|分批|发货/.test(t))return ask+'生效合同、交付条款及双方书面确认，检查是否允许变更。'
  if(/报价|成本|价格|预算/.test(t))return ask+'报价单版本、有效期、税费口径和审批记录。'
  if(/回款|付款|到账|发票/.test(t))return ask+'结算单及到账回执，区分计划与实际到账。'
  if(/意见|客户|答复|回复/.test(t))return ask+'最终意见及可披露范围，确认可否回复。'
  return ask+'交付物和验收记录，在有依据前保持待核状态。'
}

// Positions help the reader locate a quote but change when the transcript is
// edited. Both legacy (line-index) and new markers retain the quoted evidence.
const quoteText=(q:MeetingQuote)=>(q.speaker||'未标注发言人')+'　'+q.text
export const meetingAnchor=(item:MeetingItem)=>quoteText(item.quotes[0])
// Recognizers can append a full stop. Apply the same equivalence in the
// archive, the live room and the transactional duplicate check.
export const promiseText=(quote:string)=>quote.replace(/。$/,'')
type Duty={notes:string;status:string;id?:string}
export function matchMeetingDuties<T extends Duty>(items:readonly MeetingItem[],meeting:string,day:string,jobs:readonly T[],autoCount=0){
  const prefix='会议跟进 '+meeting+'/'
  const autoPrefix='会议核查 '+meeting+'/'
  const counts=new Map<string,number>()
  for(const item of items){
    const key=promiseText(meetingAnchor(item))
    counts.set(key,(counts.get(key)??0)+1)
  }
  const byQuote=new Map<string,{job:T;date:string;quotes:string[];auto:boolean}[]>()
  let found=0
  let unresolved=false
  const active=(j:T)=>j.status!=='paused'&&j.status!=='revoked'
  for(const job of jobs){
    const auto=!!job.id&&job.notes.startsWith(autoPrefix+job.id+'\n')
    if(!auto&&!job.notes.includes(prefix))continue
    if(auto)found++
    // Live notes can be edited. A displaced or combined marker still signals
    // an existing duty, but no longer identifies a single block of evidence.
    if(!auto&&!job.notes.startsWith(prefix)||job.notes.includes('\n会议跟进 ')||job.notes.includes('\n会议核查 ')){
      if(active(job))unresolved=true
      continue
    }
    const [,date,...lines]=job.notes.split('\n')
    const quotes=auto?lines:lines.flatMap(line=>{
      const text=line.match(/^第 \d+ 行(?: \d{1,2}:\d\d(?::\d\d)?)?　(.+)$/u)?.[1]
      return text?[text]:[]
    })
    const key=quotes[0]&&promiseText(quotes[0])
    if(!key||!counts.has(key)){
      if(active(job))unresolved=true
      continue
    }
    const list=byQuote.get(key)??[]
    list.push({job,date,quotes,auto})
    byQuote.set(key,list)
  }
  // A missing or edited marker can no longer prove that this task is new.
  if(found<autoCount)unresolved=true
  return items.map(item=>{
    const key=promiseText(meetingAnchor(item))
    const records=byQuote.get(key)??[]
    const live=records.filter(r=>active(r.job))
    // Do not infer a replacement from an occupied line number. An unmatched
    // running duty may be the original version of any newly edited sentence.
    const ambiguous=counts.get(key)!==1||live.length>1||!live.length&&unresolved
    const bound=ambiguous?undefined:live[0]
    const expectedDate=bound?.auto?'提醒时间（北京时间） '+item.due.replace('T',' '):'会议日期　'+day
    const evidence=bound?.auto&&item.quotes.length>2?[item.quotes[0],item.quotes.at(-1)!]:item.quotes
    const revised=!!bound&&(bound.date!==expectedDate||bound.quotes.length!==evidence.length||
      evidence.some((q,i)=>promiseText(bound.quotes[i])!==promiseText(quoteText(q))))
    return {related:records.map(r=>r.job),running:bound?.job,revised,ambiguous}
  })
}

export function meetingDraft(item:MeetingItem,meeting:string,day:string){
  const marker='会议跟进 '+meeting+'/'+item.id
  const goal='跟进 '+item.owner+' 的事项。'+item.action+(item.condition?' 条件与限制为'+item.condition:'')+'。只提醒我核对进度和完成凭证，不代为执行或外发。'
  const notes=[
    marker,'会议日期　'+day,'责任人　'+item.owner,
    item.due?'核查时间　'+item.due.replace('T',' '):'未设定具体核查时间',
    item.condition?'等待条件或限制　'+item.condition:'',
    '建议先核对　'+nextCheck(item),
    ...item.quotes.map(q=>'第 '+q.line+' 行'+(q.time?' '+q.time:'')+'　'+quoteText(q))
  ].filter(Boolean).join('\n')
  return {marker,goal,notes,reviewAt:item.due?new Date(item.due).toISOString():''}
}
