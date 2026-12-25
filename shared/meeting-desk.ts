// Local, deterministic candidate extraction. As with nanoMuse's evidence
// review, keep source fragments intact and only offer a bounded action.
// A suggestion is not a standing instruction. Scheduling belongs to Live.
export type MeetingQuote={line:number;speaker:string;text:string;time:string}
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
export function deadlineOf(text:string,day:string,priorDay=''){
  const dm=text.match(datePart)?.[0]??''
  const clock=text.match(clockPart)
  const deadline=(dm+(clock?.[0].trim()??'')).trim()
  const none={deadline,due:''}
  if(!clock||!day||/大概|左右|待定|暂定|视情况/.test(text))return none
  const base=new Date((!dm&&priorDay?priorDay:day)+'T12:00:00')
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

// SRT, WebVTT (including voice tags), and plain speaker-labelled text.
// Preserve line numbers for review. A cue without a speaker remains unassigned.
export function* fragments(raw:string){
  let time='',voice=''
  const lines=raw.replace(/^\uFEFF/,'').split(/\r?\n/)
  for(const [i,line] of lines.entries()){
    let text=line.trim()
    if(!text){time='';voice='';continue}
    if(/^(?:WEBVTT|NOTE\b|\d+$)/i.test(text))continue
    const cue=text.match(/^((?:\d+:)?\d\d:\d\d)(?:[.,]\d+)?\s*-->/)
    if(cue){time=cue[1];voice='';continue}
    const stamp=text.match(/^\[?(\d{1,2}:\d\d(?::\d\d)?)\]?\s+/)
    if(stamp){time=stamp[1];text=text.slice(stamp[0].length)}
    const voiceTag=text.match(/^<v(?:\.[^\s>]+)?\s+([^>]{1,24})>/)
    if(voiceTag){voice=voiceTag[1];text=text.slice(voiceTag[0].length).replace(/<\/v>$/,'')}
    const label=text.match(/^([\p{L}\d ._·-]{1,20})\s*[:：]\s*(?!\d\d(?:\s|$))/u)
    const quoted=text.match(/^([\p{L}\d·]{1,12})\s+(?=[“「"])/u)
    let speaker=voice
    if(label&&!/^(责任人|负责人|待办|任务|行动项|注意|结论|更正|决定|截止时间)$/.test(label[1])&&(!/\d$/.test(label[1])||/^(?:发言人|说话人|Speaker)\s*\d+$/i.test(label[1]))){
      speaker=label[1].trim()
      text=text.slice(label[0].length)
    }else if(quoted){speaker=quoted[1];text=text.slice(quoted[0].length)}
    if(!text){voice=speaker;continue}
    for(const [index,part] of (text.match(/[^。！？；!?;]+[。！？；!?;]?/g)??[]).entries()){
      let sentence=part.trim()
      const next=index>0&&sentence.match(/^([\p{L}·]{2,8})[：:](?!\d)/u)
      if(next&&!/^(更正|注意|任务|待办|责任人|负责人|行动项)$/.test(next[1])){
        speaker=next[1]
        sentence=sentence.slice(next[0].length).trim()
      }
      if(sentence&&!/^[”」"]$/.test(sentence))yield {line:i+1,speaker,text:sentence,time,id:(i+1)+'-'+index}
    }
    if(stamp)time=''
  }
}
const work=/(?:提交|送审|整理|跟进|对接|答复|回复|回客户|核对|核查|查证|复核|盘点|比对|查阅|排查|确认|更新|检查|联系|准备|完成|交付|发给|给出|提供|报价|发出|处理|起草|审核|汇总|安排|给.{1,18}意见)/
const revision=/更正|改到|改为|改成|改至|改期|顺延|推迟|延到|提前至|提前到|延期至|延期到/
const cancel=/取消|作废|不用再|不再(?:需要|跟进|提交|处理)|无需再|撤销(?:任务|安排|承诺)|先不做/
const unsure=/能否|能不能|是否|可不可以|可以吗|[?？]|要不要|建议|希望|或许|可能|考虑|争取|不确定|有空再/
const negative=/不要|不必|不会|不能|未承诺|不承诺|并未|未同意|并不|没说|不负责|别再|不能确认|没有承诺|假设/
function conditionOf(text:string){
  const start=text.match(/(?:如果|假如|只有|前提是|除非|一旦|若|等到|待)[^，。；,]{1,55}(?=[，,]|我(?:来|会)|才|再)/)?.[0]
    ??text.match(/(?:收到|拿到|取得|通过|确认|获批|核准|等)[^，。；,]{0,36}?(?:以后|之后|后|再)/)?.[0]
  const hold=text.match(/(?:先别|暂不|先不|不得|禁止|不要)[^，。；,]{1,32}/)?.[0]
  return [start,hold].filter(Boolean).join('，')
}
function names(speaker:string,body:string){
  const named=body.match(/(?:^|[，,])\s*(?:由|请|让|交给|负责人[：:]|责任人[：:])\s*([\p{L}·]{2,10}?)(?=负责|跟进|来|在|今天|明天|下?周|于|提交|完成|整理|核对|处理|[，,])/u)
    ??body.match(/^([\p{L}·]{2,8}?)(?=负责|承诺|答应)/u)
  if(named)return named[1]
  if(/^(?:未知|发言人|说话人|Speaker|主持人|匿名)/i.test(speaker))return ''
  return speaker
}
function matching(items:MeetingItem[],quote:MeetingQuote,body:string){
  const open=items.filter(x=>x.kind!=='cancelled'&&x.kind!=='change'&&x.kind!=='question'&&x.owner&&x.owner===quote.speaker)
  if(!open.length)return
  const subjects=body.match(/合同|报价|交期|交付|发票|会议|报告|预算|订单|清单|附件|邮件|材料|回款|成本|客户|采购|运费|排产|方案|发货|测试|文档|需求/g)
  if(!subjects)return open.length===1?open[0]:undefined
  const matched=open.filter(x=>subjects.some(s=>x.action.includes(s)))
  return matched.length===1?matched[0]:undefined
}
export function identify(raw:string,day:string):MeetingItem[]{
  if(raw.length>transcriptLimit)throw Error('本次会议最多处理 30,000 字符。')
  const items:MeetingItem[]=[]
  const seen=new Set<string>()
  for(const quote of fragments(raw)){
    const body=quote.text.replace(/^[“「"]|[”」"]$/g,'')
    const signature=quote.speaker+'\n'+body
    if(seen.has(signature))continue
    const question=unsure.test(body)
    const cancelled=cancel.test(body)&&!/不取消|别取消|未取消|取消不了|取消吗/.test(body)
    const changed=revision.test(body)
    const owner=names(quote.speaker,body)
    const condition=conditionOf(body)
    const explicit=/我(?:会|来|负责|承诺|答应|将|去)|负责|承诺|我.{0,12}前|由.+(?:来|处理)|安排给/.test(body)
    const info=deadlineOf(body,day)
    if(/不取消|未取消|别取消|没有取消|暂不取消|不改期|不要改|不改到|不能改/.test(body))continue
    if((changed||cancelled)&&!question&&!negative.test(body)&&!condition){
      const target=matching(items,quote,body)
      if(target&&target.owner===owner){
        seen.add(signature)
        target.quotes.push(quote)
        if(cancelled)target.kind='cancelled'
        else{
          target.kind='revised'
          if(target.deadline)target.action=target.action.replace(target.deadline+'前','').replace(target.deadline,'')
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
    const kind=proposal?'change':question||assigned||!explicit?'question':'commitment'
    const action=body.replace(/[。！]$/,'').trim()
    items.push({id:quote.id,owner:kind==='question'&&!explicit?'':owner,action,condition,kind,quotes:[quote],...info})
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

export function meetingDraft(item:MeetingItem,meeting:string,day:string){
  const marker='会议跟进 '+meeting+'/'+item.id
  const goal='跟进 '+item.owner+' 的事项。'+item.action+(item.condition?' 条件与限制为'+item.condition:'')+'。只提醒我核对进度和完成凭证，不代为执行或外发。'
  const notes=[
    marker,'会议日期　'+day,'责任人　'+item.owner,
    item.due?'核查时间　'+item.due.replace('T',' '):'未设定具体核查时间',
    item.condition?'等待条件或限制　'+item.condition:'',
    '建议先核对　'+nextCheck(item),
    ...item.quotes.map(q=>'第 '+q.line+' 行'+(q.time?' '+q.time:'')+'　'+(q.speaker||'未标注发言人')+'　'+q.text)
  ].filter(Boolean).join('\n')
  return {marker,goal,notes,reviewAt:item.due?new Date(item.due).toISOString():''}
}
