// The browser and service share these calendar rules. A weekday always uses
// ISO numbering (Monday=1 ... Sunday=7) in the schedule's saved time zone.
export type CalendarSchedule={timeZone:string;at:string;weekdays:number[]}
const minute=60_000,day=86_400_000
const formatters=new Map<string,Intl.DateTimeFormat>()
const fields:Intl.DateTimeFormatOptions={year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}

function clock(timeZone:string){
  const hit=formatters.get(timeZone)
  if(hit)return hit
  // Reject local guesses, offset syntax and ambiguous abbreviations even if
  // this ICU build recognizes them. Accept UTC and named IANA zones only.
  if(typeof timeZone!=='string'||timeZone.length>80||!/^(?:UTC|[A-Za-z]+(?:\/[A-Za-z0-9_+-]+){1,2})$/.test(timeZone))
    throw RangeError('请选择 UTC 或有效的地区时区。')
  const zone=new Intl.DateTimeFormat('en-US-u-ca-gregory-nu-latn',{...fields,timeZone})
  if(formatters.size>=32)formatters.clear()
  formatters.set(timeZone,zone)
  return zone
}

export function isCalendarZone(value:unknown):value is string{
  if(typeof value!=='string')return false
  try{clock(value);return true}catch{return false}
}

export function isCalendarSchedule(value:unknown):value is CalendarSchedule{
  if(typeof value!=='object'||!value||Array.isArray(value)||Object.keys(value).length!==3||
    !Object.hasOwn(value,'weekdays')||!Object.hasOwn(value,'at')||!Object.hasOwn(value,'timeZone'))return false
  const {weekdays,at,timeZone}=value as CalendarSchedule
  if(!Array.isArray(weekdays)||!weekdays.length||weekdays.length>7||
    typeof at!=='string'||!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(at))return false
  let previous=0
  for(const weekday of weekdays){
    if(!Number.isInteger(weekday)||weekday<=previous||weekday>7)return false
    previous=weekday
  }
  return isCalendarZone(timeZone)
}

function checkStamp(ms:number){
  if(!Number.isSafeInteger(ms)||ms<Date.UTC(100,0,2)||ms>Date.UTC(9999,11,1))throw RangeError('复查时间超出支持范围。')
}

// Encode wall fields as a UTC-shaped number solely to compare local dates and
// infer offsets. Never use host Date.getHours() or mutate process.env.TZ.
function wall(zone:Intl.DateTimeFormat,ms:number){
  const parts:Record<string,number>={}
  for(const {type,value} of zone.formatToParts(ms))if(type!=='literal')parts[type]=Number(value)
  return Date.UTC(parts.year,parts.month-1,parts.day,parts.hour,parts.minute,parts.second)
}

export function calendarStamp(ms:number,timeZone:string){
  checkStamp(ms)
  return new Date(wall(clock(timeZone),ms)).toISOString().slice(0,16).replace('T',' ')
}

export function calendarLabel(schedule:CalendarSchedule){
  if(!isCalendarSchedule(schedule))throw RangeError('请核对复查日期、时间和时区。')
  const days=schedule.weekdays
  const repeat=days.length===7?'每天':days.join(',')==='1,2,3,4,5'?'周一至周五':'每周'+days.map(d=>'一二三四五六日'[d-1]).join('、')
  return repeat+' '+schedule.at+' · '+schedule.timeZone
}

// Round-trip the offsets immediately around this wall date. Missing times
// have no match. For a fold choose the first match *before* checking afterMs,
// so a restart between its two readings cannot schedule it a second time.
function firstOccurrence(zone:Intl.DateTimeFormat,target:number){
  const offsets=new Set<number>()
  for(const sample of [target-day,target,target+day])offsets.add(wall(zone,sample)-sample)
  let first=Infinity
  for(const offset of offsets){
    const instant=target-offset
    if(wall(zone,instant)===target)first=Math.min(first,instant)
  }
  return first
}

// A date boundary is unlike a scheduled task. A skipped midnight must still
// delimit that day at its first existing local time, including a clock gap.
export function calendarBoundary(ms:number,timeZone:string,dayOffset:0|-1,hour:0|8|20){
  checkStamp(ms)
  const zone=clock(timeZone)
  const target=(Math.floor(wall(zone,ms)/day)+dayOffset)*day+hour*60*minute
  const exact=firstOccurrence(zone,target)
  if(Number.isFinite(exact))return exact
  let lo=target-day,hi=target+day
  while(hi-lo>1){
    const mid=Math.floor((lo+hi)/2)
    if(wall(zone,mid)<target)lo=mid
    else hi=mid
  }
  return hi
}

export function nextCalendarAt(schedule:CalendarSchedule,afterMs:number):number{
  if(!isCalendarSchedule(schedule))throw RangeError('请核对复查日期、时间和时区。')
  checkStamp(afterMs)
  const zone=clock(schedule.timeZone)
  const [hr,min]=schedule.at.split(':').map(Number)
  const start=Math.floor(wall(zone,afterMs)/day)*day
  // A weekly slot can disappear on a clock change (or a skipped civil date).
  for(let index=0;index<=21;index++){
    const date=start+index*day
    if(!schedule.weekdays.includes(new Date(date).getUTCDay()||7))continue
    const at=firstOccurrence(zone,date+(hr*60+min)*minute)
    if(Number.isFinite(at)&&at>afterMs)return at
  }
  throw RangeError('找不到可用复查时刻，请核对时区与星期。')
}

// Call after a completed check. A late wake consumes one overdue run, then
// skips missed slots. An unscheduled early check keeps the next wall slot.
export function nextPeriodAt(job:{calendar?:CalendarSchedule;everyMinutes:number},afterMs:number):number{
  if(job.calendar!==undefined)return nextCalendarAt(job.calendar,afterMs)
  checkStamp(afterMs)
  if(!Number.isInteger(job.everyMinutes)||job.everyMinutes<1||job.everyMinutes>10080)throw RangeError('请设置 1 至 10,080 之间的整数分钟数。')
  return afterMs+job.everyMinutes*minute
}
