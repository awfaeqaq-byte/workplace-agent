import type {LiveJob} from './live.ts'
import {fragments,longMinuteLimits,matchesCorrection,minuteCandidates,spokenCorrection,transcriptLimit,withdrawnDecision,type MeetingItem,type MeetingQuote} from './meeting-desk.ts'

export type AudioSource='mic'|'tab'|'room'|'file'
export type TranscriptLine={source:AudioSource|'caption'|'mac'|'feishu';at:number;text:string;speaker?:string;reviewed?:true}
export const minuteCategories={decision:'已决定',action:'跟进事项',open:'待确认',change:'变更与撤回',topic:'讨论重点'}
export type MinuteKind=keyof typeof minuteCategories
export const revisionNames={withdrawn:'已撤回',corrected:'口头更正',rescheduled:'时间有变',unclear:'需核对变更'}
export type MinuteItem={kind:MinuteKind;text:string;refs:number[];fragmentIds?:string[];owner?:string;deadline?:string
  speaker?:string;revision?:keyof typeof revisionNames}
export type MinuteBrief={method:'local'|'codex';title:string;items:MinuteItem[];limited?:boolean}
export type MinuteRecord={id:string;day:string;raw:string;audio:boolean;autoCount:number}
export {meetingIntent,meetingLink,type MeetingIntent} from './meeting-links.ts'
export type MinuteSource=Pick<MinuteRecord,'id'|'audio'|'autoCount'>
export type StoredMinutes={id:string;day:string;title:string;at:string;content:string;source?:MinuteSource|null}

// A free-form note which happens to mention a meeting is not a duty marker.
// Keep only the meeting and the original speaker's first quote as identity.
const uuid=/^[a-f\d]{8}-[a-f\d]{4}-[1-8][a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/
export const reminderRoles={mine:'跟进范围　我本人负责，只提醒我核查进度。',other:'跟进范围　由我私下核实，不通知或指派给其他人。'}
export function meetingClaim(notes:string,jobId?:string){
  if(!notes.startsWith('会议跟进 ')&&!notes.startsWith('会议核查 '))return
  const [marker,date,...rows]=notes.split('\n')
  const parts=/^会议(跟进|核查) ([a-f\d-]+)\/([a-f\d-]+)$/.exec(marker)
  if(!parts||!uuid.test(parts[2]))return
  const [,kind,room,id]=parts
  const automatic=kind==='核查'
  if(automatic){
    if(!jobId||jobId!==id||!/^提醒时间（北京时间） \d{4}-\d\d-\d\d \d\d:\d\d$/.test(date))return
  }else if((!uuid.test(id)&&!/^\d+-\d+$/.test(id))||!/^会议日期　\d{4}-\d\d-\d\d$/.test(date)||!/^责任人　.+/.test(rows[0]))return
  const quotes=automatic?rows:rows.flatMap(row=>{
    const match=/^第 [1-9]\d* 行(?: \d{1,2}:\d\d(?::\d\d)?)?　(.+)$/.exec(row)
    return match?[match[1]]:[]
  })
  if(!quotes.length||quotes.some(q=>!/^.+　.+$/.test(q)))return
  return {room,anchor:quotes[0],evidence:quotes.join('\n')}
}

const two=(n:number)=>String(n).padStart(2,'0')
export function offsetLabel(ms:number){
  const sec=Math.max(0,Math.floor(ms/1000))
  return (sec>=3600?two(Math.floor(sec/3600))+':':'')+two(Math.floor(sec/60)%60)+':'+two(sec%60)
}
export function speakerLabel(speaker?:string){
  return !speaker||speaker.startsWith('发言人待核（')?speaker:'发言人 '+speaker
}
export function formatTranscript(lines:TranscriptLine[]){
  const dual=lines.some(l=>l.source==='mac')&&lines.some(l=>l.source==='mic')
  // Separate decoders can deliver the shorter utterance first. Sort only
  // contiguous capture runs in the rendered copy, never live edit indices.
  const audio=(l:TranscriptLine)=>l.source==='mic'||l.source==='mac'
  const ordered=dual?lines.slice():lines
  if(dual)for(let i=0;i<ordered.length;){
    if(!audio(ordered[i])){i++;continue}
    const from=i
    while(i<ordered.length&&audio(ordered[i]))i++
    const run=ordered.slice(from,i).sort((a,b)=>a.at-b.at)
    for(const [j,line] of run.entries())ordered[from+j]=line
  }
  return ordered.map(l=>{
    if(l.source==='caption'&&!l.reviewed)return l.text
    const name=l.source==='mac'&&l.speaker?'发言人待核（'+l.speaker+'）':
      l.source==='room'||l.source==='feishu'?l.speaker:undefined
    const origin=dual&&audio(l)?l.source==='mic'?'【麦克风】':'【会议应用】':''
    return '['+offsetLabel(l.at)+'] '+origin+(name?name+'：':'')+l.text
  }).join('\n')
}

const unsure=/可能|暂定|还没|没(?:有)?决定|尚未|未决定|未确定|有待|待定|还需|暂不|先别|不确定|建议|提议|希望|计划|拟定|预计|如果|除非|前提|假设|比如|据说|听说|据称|也许|是否|能否|需不需要|能不能|待确认|待核实|待审批|待回复|明确后|通过后|不代表|吗|[?？“”「」"]/
const decided=/决定|决议|达成一致|确认采用|确认通过|拍板|一致同意|正式通过|最终确定|最终选定|敲定|结论[：:]/
const uncertainDecision=/没(?:有)?|并未|尚未|未能|[不未]|还没|不可|暂缓|拒绝/
export function decisionText(t:string){
  const i=t.search(decided)
  return i!==-1&&!unsure.test(t)&&!withdrawnDecision.test(t)&&!spokenCorrection(t)&&!uncertainDecision.test(t.slice(Math.max(0,i-7),i+2))&&!/暂不决定|决定不了|决定[了的]?[吗么呢吧]|谁决定|再决定|决定权|决定因素/.test(t)
}

function short(s:string,n=180){
  if(s.length<=n)return s
  const chars=Array.from(s.slice(0,2*n+1))
  return chars.length<=n?s:chars.slice(0,n-1).join('')+'…'
}
const clean=(s:string)=>s.replace(/\s+/g,' ').trim()
export const minuteExcerpt=(line:string)=>short(clean(line),320)
// Only the generated evidence block is eligible. Private notes and summary
// prose can contain arbitrary text and must never become proposed actions.
export function minuteReferences(content:string){
  const rows=content.split(/\r?\n/)
  const header=rows.lastIndexOf('## 发言依据')
  const quotes=new Map<string,string>()
  if(header<0)return quotes
  for(const row of rows.slice(header+1)){
    if(!row||row==='>')continue
    const part=/^> 第 ([1-9]\d{0,6}) 行　(.+)$/.exec(row)
    if(!part||quotes.has(part[1]))return new Map<string,string>()
    quotes.set(part[1],part[2].replace(/\\([<>\\*_[\]!|#~\x60/])/g,'$1'))
  }
  return quotes
}
const visible=(s:string)=>short(clean(s))
const filler=/^(?:嗯|啊|好[的吧]?|谢谢|收到|喂|大家好|再见|测试一下)[。，！ ]*$/
function row(item:MeetingItem,long:boolean):MinuteItem{
  const initial=item.quotes[0],last=item.quotes.at(-1)!
  const evidence=long&&item.quotes.length>longMinuteLimits.evidence?[initial,...item.quotes.slice(1-longMinuteLimits.evidence)]:item.quotes
  const refs=[...new Set(evidence.map(q=>q.line))]
  const fragmentIds=evidence.flatMap(q=>q.id?[q.id]:[])
  const text=visible(item.quotes.length>1?item.action+' · '+last.text:initial.text)
  const owner=item.owner||undefined
  if(item.kind==='cancelled')return {kind:'change',text,refs,owner,fragmentIds,revision:'withdrawn'}
  const qualified=item.kind==='commitment'||item.kind==='revised'
  const kind=qualified&&owner&&!item.condition&&!unsure.test(initial.text)&&!unsure.test(last.text)?'action':'open'
  return {kind,refs,text,fragmentIds,...kind==='action'?{owner,deadline:item.deadline||undefined}:{speaker:initial.speaker},
    ...item.kind==='revised'?{revision:'rescheduled' as const}:item.kind==='change'?{revision:'unclear' as const}:{}}
}

function previousDecision(text:string){
  // Require a first-person withdrawal, or the identified decision itself
  // followed by “撤回”. Questions, denials and reported speech stay open.
  if(unsure.test(text)||/转述|听到|(?:不|没|未|别)(?:要|能|会|有)?(?:撤回|收回|取消|撤销|作废)/.test(text))return
  const clause=text.split(/[，,。！；]/,1)[0]
  if(/^(?:我(?:们)?(?:确认)?|现在)?(?:撤回|收回|取消|撤销)(?:刚才|刚刚|前面|上面|之前|上一条)(?:的)?(?:决定|决议|结论)$/.test(clause))return ''
  return clause.match(/^(?:刚才|刚刚|之前|前面)(?:那个|那项|这个|这项)?(.{2,32}?)的(?:决定|决议|结论)(?:已经|已|先)?(?:撤回|收回|取消|撤销|作废)$/)?.[1]
    ??clause.match(/^(?:我(?:们)?)?(?:撤回|收回|撤销|取消)(?:刚才|刚刚|之前|前面)?(?:那个|那项)?(.{2,32}?)的(?:决定|决议|结论)$/)?.[1]
}
export function localMinutes(raw:string,day:string):MinuteBrief{
  const long=raw.length>transcriptLimit
  const candidates=minuteCandidates(raw,day)
  const items:MinuteItem[]=[],seen=new Set<string>(),groups=new Map<MinuteKind,MinuteItem[]>()
  const history=new Map<string,{recent:MinuteItem[];overflow:boolean}>()
  let limited=candidates.limited
  const key=(i:MinuteItem)=>i.kind+'|'+(i.owner??i.speaker??'')+'|'+i.text
  function remove(item:MinuteItem){
    const index=items.indexOf(item)
    if(index<0)return
    const group=groups.get(item.kind)!
    group.splice(group.indexOf(item),1)
    items.splice(index,1)
    seen.delete(key(item))
  }
  function add(item:MinuteItem){
    if(seen.has(key(item)))return
    const group=groups.get(item.kind)??[]
    const limit=item.kind==='topic'?5:24
    if(group.length>=limit){
      limited=true
      if(!long&&!item.revision)return
      // Reserve half of each section for the latest information. An early
      // flood of topics must not hide a final decision or cancellation.
      remove(group[Math.floor(limit/2)])
    }
    seen.add(key(item))
    group.push(item)
    groups.set(item.kind,group)
    items.push(item)
  }
  function track(item:MinuteItem){
    add(item)
    if(!item.speaker)return
    const record=history.get(item.speaker)??{recent:[],overflow:false}
    if(record.recent.length>=longMinuteLimits.activePerSpeaker){record.recent.shift();record.overflow=true}
    record.recent.push(item)
    history.set(item.speaker,record)
  }
  function correction(f:MeetingQuote,revision:'corrected'|'withdrawn',wrong?:string,names?:string[]){
    const record=history.get(f.speaker)
    const pool=record?.overflow?items.filter(item=>item.speaker===f.speaker&&item.kind==='decision'):record?.recent
    const targets=wrong===undefined?[]:pool?.filter(item=>(revision==='corrected'||item.kind==='decision')&&
      (!wrong||matchesCorrection(item.text,wrong,names)))??[]
    const current={text:visible(f.text),speaker:f.speaker,refs:[f.line],fragmentIds:f.id?[f.id]:[]}
    if(record&&!record.overflow&&targets.length===1&&!/^(?:未知|发言人|说话人|Speaker|主持人|匿名)/i.test(f.speaker)){
      const original=targets[0]
      remove(original)
      record.recent.splice(record.recent.indexOf(original),1)
      add({...current,kind:'change',revision,refs:[...new Set([...original.refs,f.line])],
        fragmentIds:[...original.fragmentIds??[],...current.fragmentIds]})
      return
    }
    for(const item of targets){
      if(item.kind!=='decision')continue
      remove(item)
      item.kind='open'
      add({...item,revision:'unclear'})
    }
    add({...current,kind:'open',revision:'unclear'})
  }
  const consumed=new Set(candidates.items.flatMap(a=>a.quotes.map(q=>q.id)))
  for(const a of candidates.items){
    if(a.kind==='change'&&a.quotes.length===1&&decisionText(a.action))continue
    add(row(a,long))
  }
  for(const f of fragments(raw)){
    const text=visible(f.text)
    if(!text||filler.test(text))continue
    const refs=[f.line],fragmentIds=[f.id]
    if(long&&f.text.length>longMinuteLimits.statement){add({kind:'open',text,refs,fragmentIds});continue}
    if(withdrawnDecision.test(f.text)){
      correction(f,'withdrawn',previousDecision(f.text))
      continue
    }
    const revised=spokenCorrection(f.text)
    if(revised&&!consumed.has(f.id)){
      correction(f,'corrected',revised.clear?revised.wrong:undefined,revised.names)
      continue
    }
    if(decisionText(f.text)){
      track({kind:'decision',speaker:f.speaker,text,refs,fragmentIds})
      continue
    }
    if(consumed.has(f.id))continue
    if(unsure.test(f.text)||/负责人|风险|阻塞|卡在|问题|缺少|延迟|未完成|暂缓|需要确认|仍需|负责|取消|撤回|改期|更正/.test(text)){
      add({kind:'open',text,refs,fragmentIds})
    }else if(text.length>=4)track({kind:'topic',speaker:f.speaker,text,refs,fragmentIds})
  }
  items.sort((a,b)=>a.refs[0]-b.refs[0])
  const lead=items.find(x=>x.kind==='decision')??items.find(x=>x.kind==='topic')??items.find(x=>!x.revision)
  const title=lead?short(lead.text.replace(/[。！？]$/,''),35):'会议记录'
  return {method:'local',title,items,...limited?{limited}:{}}
}

export function minuteCounts(brief:MinuteBrief){
  return Object.entries(minuteCategories).map(([kind,label])=>({kind,label,items:brief.items.filter(x=>x.kind===kind)}))
}

// Review coverage against the original transcript, not a rendered page of
// four items. Local evidence is sentence-level, model references are by line.
export function inspectMinutes(raw:string,brief:MinuteBrief){
  const quoted=new Set(brief.items.flatMap(item=>item.fragmentIds??[]))
  const lines=new Set(brief.items.flatMap(item=>item.fragmentIds?.length?[]:item.refs))
  const evidence=new Map<string,MeetingQuote>(),unlisted:MeetingQuote[]=[]
  for(const f of fragments(raw)){
    if(f.id&&quoted.has(f.id))evidence.set(f.id,f)
    else if(!lines.has(f.line)&&!filler.test(f.text))unlisted.push(f)
  }
  const changes=brief.items.filter(item=>!!item.revision||item.kind==='change')
  const cited=new Set(brief.items.flatMap(item=>item.refs))
  const clipped=new Set<number>()
  raw.split('\n').forEach((line,i)=>{
    if(cited.has(i+1)&&line.length>320&&minuteExcerpt(line)!==clean(line))clipped.add(i+1)
  })
  return {unlisted,evidence,changes,clipped}
}
export function minutesMarkdown(brief:MinuteBrief,raw:string,day:string,notes='',audio=false){
  const lines=raw.split('\n')
  // Export data, never an active HTML tag, embedded image, or supplied link.
  const quote=(s:string)=>s.replace(/[<>\\*_[\]!|#~\x60]/g,'\\$&').replace(/:\/\//g,':\\/\\/')
  const md=['# '+quote(brief.title),'',day+' · '+(brief.method==='local'?'本机提炼':'Codex 整理')+' · 待核对']
  if(audio)md.push('','含机器转写。请复核人名、数字和时点。')
  if(notes.trim())md.push('','## 我的补充','',...notes.trim().split('\n').map(s=>'> '+quote(s)))
  for(const {label,items} of minuteCounts(brief)){
    if(!items.length)continue
    md.push('','## '+label,'')
    for(const item of items){
      const meta=[item.revision&&revisionNames[item.revision],item.owner||speakerLabel(item.speaker),item.deadline].filter(Boolean).join(' · ')
      md.push('- '+(meta?'〔'+quote(meta)+'〕 ':'')+quote(item.text)+' 〔第 '+item.refs.join('、')+' 行〕')
    }
  }
  if(brief.limited)md.push('','仅列部分要点，完整内容请核对原始记录。')
  const evidence=[...new Set(brief.items.flatMap(x=>x.refs))].sort((a,b)=>a-b)
  if(evidence.length){
    md.push('','## 发言依据','')
    for(const ref of evidence)md.push('> 第 '+ref+' 行　'+quote(minuteExcerpt(lines[ref-1]??'')),'>')
  }
  return md.join('\n')+'\n'
}

// Re-extract from the verified evidence only. A Markdown heading, an LLM
// summary or a private annotation cannot appoint a person or set a deadline.
export function archivedItems(record:Pick<StoredMinutes,'content'|'day'>){
  const refs=[...minuteReferences(record.content)]
  const raw=refs.map(([,text])=>text).join('\n')
  const {items}=minuteCandidates(raw,record.day)
  const used=new Set(items.flatMap(item=>item.quotes.map(q=>q.id)))
  for(const quote of fragments(raw)){
    if(!used.has(quote.id)&&/[？?]$/.test(quote.text))
      items.push({id:quote.id,kind:'question',owner:'',action:quote.text,due:'',deadline:'',condition:'',quotes:[quote]})
  }
  return items.map(item=>{
    const clipped=item.quotes.some(q=>refs[q.line-1][1].endsWith('…'))
    const quotes=item.quotes.map(q=>({...q,line:Number(refs[q.line-1][0])}))
    return {...item,quotes,clipped}
  }).sort((a,b)=>a.quotes[0].line-b.quotes[0].line)
}

export type ArchivedItem=ReturnType<typeof archivedItems>[number]
export type MeetingOutcome={state:'tracking'|'closed';at:string}
// A new data source or a calendar schedule is a separate investigation.
// Never project the last meeting result onto a newly edited duty.
export function privateMeetingScope(j:LiveJob){
  return !j.bid&&!j.policy&&!j.crm&&!j.query&&!j.urls.length&&!j.research&&!j.feed&&!j.workFile&&!j.onSignal&&!j.onFileChange&&!j.calendar
}
export function meetingOutcome(job:LiveJob):MeetingOutcome|undefined{
  const run=job.runs[0],signal=run?.signal
  if(!signal?.startsWith('meeting:')||job.status==='revoked'||!privateMeetingScope(job)||
    run.goal!==job.goal||run.evidence[0]?.excerpt!==job.notes)return
  const task=job.book?.cases.find(c=>c.origin===signal)
  if(task?.state==='tracking'||task?.state==='closed')return {state:task.state,at:task.changedAt}
}
export function meetingSchedule(job:LiveJob&{meetingOriginalAt?:string},origin:string){
  if(!origin.startsWith('meeting:')||job.runs[0]?.signal!==origin||!meetingOutcome(job))return
  return {original:job.meetingOriginalAt,current:job.reviewAt}
}
export type ArchivedJob=Pick<LiveJob,'id'|'status'|'nextAt'|'reviewAt'|'reviewedAt'|'error'>&{
  summary?:string;checkedAt?:string;role?:keyof typeof reminderRoles|'auto';owner?:string;condition?:string;outcome?:MeetingOutcome
  /** Only on a verified, current, self-assigned reminder. Not an authorization token. */
  calendarRev?:number
}
export type ArchiveProgress={
  id:string;at:string;sourceId:string
  rows:Array<{item:ArchivedItem;prior?:ArchivedJob;eligible:boolean;ambiguous:boolean;revised:boolean}>
}
