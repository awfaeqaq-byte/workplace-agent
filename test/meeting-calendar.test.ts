import assert from 'node:assert/strict'
import test from 'node:test'
import {randomUUID} from 'node:crypto'
import {calendarFile,calendarTarget,calendarUid,localCalendarTime,sameTarget} from '../src/meeting-calendar.ts'
import {identify,meetingDraft} from '../shared/meeting-desk.ts'
import {reminderRoles,type ArchiveProgress,type ArchivedJob} from '../shared/meeting-minutes.ts'
import {confirmedPersonalMeeting,confirmFollowup,markConfirmedMeeting} from '../server/meetings/followup.ts'
import type {LiveJob} from '../shared/live.ts'
import type {Context} from '../server/store.ts'

const now=Date.parse('2030-11-01T16:20:01.345Z')
const at='2030-11-03T05:30:00.000Z'
const later='2030-11-03T06:30:00.000Z'
const day='2030-11-01'
const [item]=identify('罗岚：我明天下午三点前核对采购合同。',day)
const prior:ArchivedJob={id:randomUUID(),status:'active',role:'mine',owner:'我本人',reviewAt:at,nextAt:later,
  outcome:{state:'tracking',at:new Date(now).toISOString()},calendarRev:12}
const row:ArchiveProgress['rows'][number]={item:{...item,clipped:false},prior,eligible:false,ambiguous:false,revised:false}

test('只认本人逐条确认的私有登记。转抄、改写、换单或其他责任人均不取得日历入口',()=>{
  const s:Context={tenant:randomUUID(),actor:'lin',rev:1}
  const confirmed=(owner:string,role?:keyof typeof reminderRoles)=>{
    const {goal,notes}=meetingDraft({...item,id:randomUUID(),owner},randomUUID(),day)
    const body=confirmFollowup(s,{goal,notes:notes+(role?'\n'+reminderRoles[role]:''),confirmed:true},now)
    const job:LiveJob={goal,id:randomUUID(),rev:1,status:'active',createdAt:new Date(now).toISOString(),
      urls:[],query:'',everyMinutes:60,runs:[],notes:body.notes,reviewAt:at,nextAt:later}
    assert.equal(confirmedPersonalMeeting(job),false)
    markConfirmedMeeting(s,job,randomUUID(),now)
    return job
  }
  const job=confirmed('我本人','mine')
  assert.ok(confirmedPersonalMeeting(job))
  assert.equal(confirmedPersonalMeeting({...job,id:randomUUID()}),false)
  assert.equal(confirmedPersonalMeeting({...job,goal:job.goal+'补充'}),false)
  assert.equal(confirmedPersonalMeeting({...job,notes:job.notes.replace('采购','发货')}),false)
  assert.equal(confirmedPersonalMeeting(confirmed('我本人')),false)
  assert.equal(confirmedPersonalMeeting(confirmed('罗岚','mine')),false)
  assert.equal(confirmedPersonalMeeting(confirmed('我本人','other')),false)
})

test('快照仅针对同一条、同一职责、同一版本的未来核查，绝不转用普通复查时刻',()=>{
  const target=calendarTarget(row,now)!
  assert.deepEqual(target,{job:prior.id,item:item.id,rev:12,at})
  assert.ok(sameTarget(target,calendarTarget(row,now+500)))
  for(const change of [{job:randomUUID()},{item:'different'},{rev:13},{at:later}]){
    assert.equal(sameTarget(target,{...target,...change}),false)
  }
  assert.equal(calendarTarget(row,Date.parse(at)),undefined)
  for(const change of [{revised:true},{ambiguous:true},{prior:undefined},{item:{...row.item,clipped:true}}]){
    assert.equal(calendarTarget({...row,...change},now),undefined)
  }
  for(const kind of ['cancelled','change'] as const){
    assert.equal(calendarTarget({...row,item:{...row.item,kind}},now),undefined)
  }
  const invalid:Partial<ArchivedJob>[]=[
    {status:'paused'},{status:'revoked'},{status:'queued'},{status:'running'},{status:'failed'},{reviewedAt:at},
    {reviewAt:undefined,nextAt:at},{calendarRev:undefined},{calendarRev:-1},{calendarRev:1.1},
    {role:'auto'},{role:'other'},{role:undefined},{owner:'罗岚'},{outcome:undefined},{outcome:{state:'closed',at}}
  ]
  for(const change of invalid)assert.equal(calendarTarget({...row,prior:{...prior,...change}},now),undefined)
})

test('夏令时重叠的两个当地 01:30 各自保留准确的 UTC 时点，支持非整小时偏移',()=>{
  const first=localCalendarTime(at,'America/New_York',now)
  const second=localCalendarTime(later,'America/New_York',now)
  assert.equal(first.date,second.date)
  assert.match(first.date,/01:30:00/)
  assert.match(first.zone,/UTC-04:00$/)
  assert.match(second.zone,/UTC-05:00$/)
  assert.match(localCalendarTime(at,'Asia/Kathmandu',now).zone,/UTC\+05:45$/)
  assert.match(localCalendarTime(at,'UTC',now).zone,/UTC\+00:00$/)
  assert.match(calendarFile(at,randomUUID(),now),/DTSTART:20301103T053000Z\r\n/)
  assert.match(calendarFile(later,randomUUID(),now),/DTSTART:20301103T063000Z\r\n/)
  const subsecond='2030-11-03T23:59:59.004Z'
  assert.match(localCalendarTime(subsecond,'UTC',now).date,/00:00:00/)
  assert.match(calendarFile(subsecond,randomUUID(),now),/DTSTART:20301104T000000Z\r\n/)
})

test('日历严格限于固定中性字段、UTF-8 短行和 CRLF，拒绝过期、无时区和字段注入',()=>{
  const owner={}
  const target=calendarTarget(row,now)!
  const uid=calendarUid(owner,target)
  assert.equal(uid,calendarUid(owner,{...target,rev:13}))
  assert.notEqual(uid,calendarUid({},target))
  assert.notEqual(uid,calendarUid(owner,{...target,job:randomUUID()}))
  assert.notEqual(uid,calendarUid(owner,{...target,at:later}))
  const content=calendarFile(at,uid,now)
  const lines=content.split('\r\n')
  assert.deepEqual(lines,['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Private Reminder//Calendar Snapshot 1.0//ZH',
    'BEGIN:VEVENT','UID:'+uid,'DTSTAMP:20301101T162001Z','DTSTART:20301103T053000Z','SUMMARY:个人事项核查',
    'CLASS:PRIVATE','TRANSP:TRANSPARENT','END:VEVENT','END:VCALENDAR',''])
  assert.ok(lines.every(line=>Buffer.byteLength(line)<=75))
  assert.ok(!content.includes(prior.id))
  const inject='\r\nATTENDEE:mailto:someone@example.invalid'
  assert.throws(()=>calendarFile(at,uid+inject,now))
  for(const time of ['2030-11-03T05:30:00','2030-11-03',at+inject,at+'\n','2030-02-30T07:00:00.000Z',new Date(now).toISOString()]){
    assert.throws(()=>calendarFile(time,uid,now))
    assert.throws(()=>localCalendarTime(time,'UTC',now))
  }
})
