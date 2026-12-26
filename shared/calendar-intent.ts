import {isCalendarSchedule,type CalendarSchedule} from './live-calendar.ts'

// A hint does not imply consent to run. Unsupported calendars intentionally
// produce no clock or minute value, even if part of the text looks familiar.
export type CalendarCandidate={kind:'calendar';calendar:CalendarSchedule}|{kind:'manual';reason:string}
const manual=(reason='原话中的时间无法直接换成固定间隔。请选择指定时刻或固定间隔，核对后再开始。'):CalendarCandidate=>({kind:'manual',reason})
const repeat=/(?:每个?)?(?:周|星期)一(?:至|到|[-~])(?:周|星期)?五|(?:每个?)?工作日|每个?(?:周|星期)[一二三四五六日天](?!次)|每[天日]/
const stamp=/^(凌晨|早上|早晨|上午|中午|下午|傍晚|晚上)?(\d{1,2}|[零〇一二两三四五六七八九十]{1,3})(?::(\d\d)|[点时](整|钟|半|(?:\d{1,2}|[零〇一二两三四五六七八九十]{1,3})分?)?)/
const zoneName=/北京时间|中国标准时间|香港时间|UTC(?:时间)?|本地时间/gi
const chinese='零一二三四五六七八九'
function numberOf(raw:string){
  const text=raw.replace('两','二').replace('〇','零').replace(/分$/,'')
  if(/^\d+$/.test(text))return Number(text)
  if(text.length===1&&text!=='十')return chinese.indexOf(text)
  if(/^零[一二三四五六七八九]$/.test(text))return chinese.indexOf(text[1])
  const pair=/^([一二三四五六七八九]?)十([一二三四五六七八九]?)$/.exec(text)
  return pair?(pair[1]?chinese.indexOf(pair[1]):1)*10+chinese.indexOf(pair[2]):NaN
}

function clock(parts:RegExpMatchArray){
  const [,period,hours,mm,extra]=parts
  const minute=mm?Number(mm):extra==='半'?30:!extra||extra==='钟'||extra==='整'?0:numberOf(extra)
  let hour=numberOf(hours)
  if(!period&&!mm&&hour<8)return
  if(period==='中午'&&hour===1)hour=13
  if(['下午','傍晚','晚上'].includes(period)&&hour>0&&hour<12)hour+=12
  if(period==='凌晨'&&hour>5||['早上','早晨','上午'].includes(period)&&(hour<5||hour>11)||
    period==='中午'&&(hour<11||hour>13)||period==='下午'&&(hour<13||hour>18)||
    period==='傍晚'&&(hour<17||hour>19)||period==='晚上'&&hour<18)return
  const pad=(n:number)=>String(n).padStart(2,'0')
  return pad(hour)+':'+pad(minute)
}

function weekdays(label:string){
  if(label.includes('工作日')||/[至到~-]/.test(label))return [1,2,3,4,5]
  if(/^每[天日]$/.test(label))return [1,2,3,4,5,6,7]
  return ['一二三四五六日'.indexOf(label.slice(-1).replace('天','日'))+1]
}

export function calendarCandidate(text:string,timeZone:string):CalendarCandidate|undefined{
  const original=text.normalize('NFKC').replace(/\s/g,'')
  if(/每(?:个)?(?:月|季度?|年)|每(?:周|星期)(?!1次)[二两三四五六七八九十\d]+次/.test(original))
    return manual('原话中的时间无法直接换成固定间隔。暂不支持月度、年度或多次排程，请重新选择。')
  if(!repeat.test(original))return
  const names=original.match(zoneName)??[]
  if(names.length>1||/UTC(?:时间)?[+-]/i.test(original))return manual('时区无法确定，请手动选择复查时刻和时区。')
  const explicit=names[0]
  if(explicit){
    if(/^UTC/i.test(explicit))timeZone='UTC'
    else if(explicit==='香港时间')timeZone='Asia/Hong_Kong'
    else if(explicit!=='本地时间')timeZone='Asia/Shanghai'
  }
  const line=original.replace(zoneName,'').replaceAll('()','')
  const found=repeat.exec(line)!
  const label=found[0],before=line.slice(0,found.index),after=line.slice(found.index+label.length)
  const parts=after.match(stamp)
  if(!parts){
    if(/^每[天日]$/.test(label)&&!names.length&&
      !/[\d一二三四五六七八九十][点时:]|早晚|上午|下午|晚上|凌晨|中午|傍晚|早上|[节假]日|调休/.test(after))return
    return manual()
  }
  const rest=after.slice(parts[0].length)
  const other=before+rest
  if(/(?:本|下|这|隔|从|到|至|每\d+个?)$/.test(before)||
    /^(?:[分秒点时\d:半刻~-]|左右|前|后|[以之][前后]|至|到|整点|钟[前后])/.test(rest)||
    /每|假日|假期|放假|调休|调班|节日|顺延|除外|次日|隔天|隔日|单周|双周|隔周|明天|今晚|[本这下]周|下个?月|月底|工作日|休息日|(?:周|星期)[一二三四五六日天]|上午|下午|晚上|中午|凌晨|傍晚|左右|约莫|大概|约在|暂定|改到|改为|提前|[一二两三四五六七八九十\d][点时次]|[:：]|待定|或|跨日/.test(other))
    return manual()
  const zoneAtEnd=/^[,(]?\p{Script=Han}{1,12}时间/u.test(rest)&&!/^(?:核对|检查|跟踪|记录|核实|复查|关注|查看|查询)/.test(rest)
  if(before.endsWith('时间')||zoneAtEnd||
    /时区|当地|美东|美西|纽约|伦敦|东京|悉尼|[a-z_]+\/[a-z_]+|\b(?:UTC|GMT|[AP]\.?M|[A-Z]{1,4}T)\b/i.test(other))
    return manual('原话中的时区未能确认，请手动选择复查时刻和时区。')
  const at=clock(parts)
  if(!at)return manual()
  const calendar={at,weekdays:weekdays(label),timeZone}
  if(!isCalendarSchedule(calendar))return manual()
  return {kind:'calendar',calendar}
}

// The general intent guard forbids colons because speaker labels, quotations,
// URIs and credentials must stay blocked. Change only the separator of an
// unambiguous repeated H:MM clock. Never split a sentence into subcommands.
export function calendarGuardText(text:string){
  const normalized=text.normalize('NFKC')
  const match=repeat.exec(normalized)
  if(!match)return normalized
  const pos=match.index+match[0].length
  return normalized.slice(0,pos)+normalized.slice(pos).replace(
    /^(\s*(?:(?:北京时间|香港时间|UTC)\s*)?(?:(?:上午|下午|中午|凌晨|早上|晚上)\s*)?(?:[01]?\d|2[0-3])):([0-5]\d)(?![\d:])/i,'$1点$2')
}

export function calendarIntentPrefix(text:string){
  // Keep every other character for the existing negation and quotation checks.
  return text.replace(zoneName,'').replace(repeat,'每天')
}
