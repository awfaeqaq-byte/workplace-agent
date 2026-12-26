import type {ArchiveProgress} from '../shared/meeting-minutes.ts'

type Row=ArchiveProgress['rows'][number]
export type CalendarTarget={item:string;job:string;rev:number;at:string}
export const calendarTitle='个人事项核查'

// Live normalizes every timestamp to UTC. Never interpret a floating (local)
// date, nor turn the periodic background check (nextAt) into an appointment.
function instant(at:string,now:number){
  const ms=Date.parse(at)
  if(!(ms>now)||new Date(ms).toISOString()!==at)return
  // iCalendar's precision is one second. Never show or export an earlier time.
  const rounded=Math.ceil(ms/1000)*1000
  if(new Date(rounded).getUTCFullYear()<=9999)return rounded
}
export function calendarTarget({item,prior,ambiguous,revised}:Row,now=Date.now()):CalendarTarget|undefined{
  if(!prior?.reviewAt||!prior.calendarRev||!Number.isSafeInteger(prior.calendarRev)||prior.calendarRev<1||
    prior.status!=='active'||prior.outcome?.state!=='tracking'||prior.role!=='mine'||prior.owner!=='我本人'||
    prior.reviewedAt===prior.reviewAt||ambiguous||revised||item.clipped||item.kind==='cancelled'||item.kind==='change'||
    instant(prior.reviewAt,now)===undefined)return
  return {item:item.id,job:prior.id,rev:prior.calendarRev,at:prior.reviewAt}
}
export function sameTarget(a:CalendarTarget,b?:CalendarTarget){
  return !!b&&a.item===b.item&&a.job===b.job&&a.rev===b.rev&&a.at===b.at
}

export function localCalendarTime(at:string,zone=Intl.DateTimeFormat().resolvedOptions().timeZone,now=Date.now()){
  const ms=instant(at,now)
  if(ms===undefined||!zone)throw Error('请先核对时间和时区。')
  const fmt=new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',
    second:'2-digit',hourCycle:'h23',timeZone:zone,timeZoneName:'longOffset'})
  const parts=fmt.formatToParts(ms)
  const offset=parts.find(item=>item.type==='timeZoneName')?.value.replace(/^GMT/,'UTC')
  if(!offset)throw Error('无法核对本机时区。')
  return {date:parts.filter(item=>item.type!=='timeZoneName').map(item=>item.value).join('').trim(),
    zone:zone+' · '+(offset==='UTC'?'UTC+00:00':offset)}
}

// No meeting text, names, source IDs, host identifiers or free-form fields.
// Fixed short lines avoid splitting UTF-8 and leave no user-controlled TEXT.
const utc=(ms:number)=>new Date(ms).toISOString().replace(/[-:]/g,'').replace(/\.\d{3}Z$/,'Z')
const uuid4=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
export function calendarFile(at:string,uid:string,now=Date.now()){
  const ms=instant(at,now)
  if(ms===undefined||!uuid4.test(uid))throw Error('请重新核对提醒。')
  const summary=calendarTitle.replaceAll('\\','\\\\').replace(/\r\n?|\n/g,'\\n').replace(/[,;]/g,'\\$&')
  const lines=[
    'BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Private Reminder//Calendar Snapshot 1.0//ZH',
    'BEGIN:VEVENT','UID:'+uid,'DTSTAMP:'+utc(now),'DTSTART:'+utc(ms),'SUMMARY:'+summary,
    'CLASS:PRIVATE','TRANSP:TRANSPARENT','END:VEVENT','END:VCALENDAR'
  ]
  const utf8=new TextEncoder()
  if(lines.some(line=>/[\r\n]/.test(line)||utf8.encode(line).length>75))throw Error('日历格式有误。')
  return lines.join('\r\n')+'\r\n'
}

// Only in this tab and authenticated workspace. No persistent ID mapping.
// Different reminders with the same due time must remain separate.
const ids=new WeakMap<object,Map<string,string>>()
export function calendarUid(owner:object,target:CalendarTarget){
  let events=ids.get(owner)
  if(!events)ids.set(owner,events=new Map())
  const key=target.job+'\n'+target.at
  let uid=events.get(key)
  if(!uid){
    uid=crypto.randomUUID()
    if(events.size>=512)events.delete(events.keys().next().value!)
    events.set(key,uid)
  }
  return uid
}
