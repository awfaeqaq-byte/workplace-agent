import {test} from 'node:test'
import assert from 'node:assert/strict'
import {calendarLabel,calendarStamp,isCalendarSchedule,nextCalendarAt,nextPeriodAt,type CalendarSchedule} from '../shared/live-calendar.ts'

const daily=[1,2,3,4,5,6,7],business=[1,2,3,4,5]
const plan=(at='09:00',weekdays=daily,timeZone='Asia/Shanghai'):CalendarSchedule=>({at,weekdays,timeZone})
const at=(schedule:CalendarSchedule,utc:string)=>new Date(nextCalendarAt(schedule,Date.parse(utc))).toISOString()
const iso=(utc:string)=>new Date(utc).toISOString()

test('日历 · 当天尚未到点可选今天，准点和已过点取下一天，始终使用约定时区',()=>{
  const morning=plan()
  assert.equal(at(morning,'2026-12-31T00:59:59.999Z'),iso('2026-12-31T01:00Z'))
  assert.equal(at(morning,'2026-12-31T01:00Z'),iso('2027-01-01T01:00Z'))
  assert.equal(at(morning,'2026-12-31T07:00Z'),iso('2027-01-01T01:00Z'))
  assert.equal(at(plan('00:00'),'2027-02-28T16:00Z'),iso('2027-03-01T16:00Z'))
  assert.equal(at(plan('00:00'),'2028-02-28T16:00Z'),iso('2028-02-29T16:00Z'))
  const start='2026-12-31T00:15Z'
  const ny=plan('09:00',daily,'America/New_York')
  assert.equal(at(ny,start),iso('2026-12-31T14:00Z'))
  assert.equal(at(morning,start),iso('2026-12-31T01:00Z'))
  assert.equal(calendarStamp(Date.parse(start),ny.timeZone),'2026-12-30 19:15')
  assert.equal(calendarStamp(Date.parse(start),'Asia/Kathmandu'),'2026-12-31 06:00')
})

test('日历 · 周一到周五不额外扣节假日，不补调休，每周与手选星期跨周准确',()=>{
  assert.equal(at(plan('09:30',business),'2026-12-25T01:29Z'),iso('2026-12-25T01:30Z')) // Friday
  assert.equal(at(plan('09:30',business),'2026-12-25T01:30Z'),iso('2026-12-28T01:30Z'))
  assert.equal(at(plan('09:30',business),'2026-12-31T10:00Z'),iso('2027-01-01T01:30Z')) // Friday, no holiday table
  assert.equal(at(plan('15:00',[3]),'2026-12-23T07:00Z'),iso('2026-12-30T07:00Z'))
  assert.equal(at(plan('15:00',[3,7]),'2026-12-23T07:00Z'),iso('2026-12-27T07:00Z'))
  assert.match(calendarLabel(plan()),/每天 09:00.*Asia\/Shanghai/)
  assert.match(calendarLabel(plan('09:30',business)),/周一至周五 09:30.*Asia\/Shanghai/)
  assert.match(calendarLabel(plan('15:00',[3])),/每周三 15:00/)
  assert.match(calendarLabel(plan('15:00',[3,7])),/每周三、日 15:00/)
})

test('日历 · 夏令时缺失直接跳过，重复只认第一个瞬间，离线跨过首次后不在第二次重复触发',()=>{
  const ny='America/New_York'
  assert.equal(at(plan('02:30',daily,ny),'2026-03-08T00:00Z'),iso('2026-03-09T06:30Z'))
  assert.equal(at(plan('02:30',[7],ny),'2026-03-08T00:00Z'),iso('2026-03-15T06:30Z'))
  assert.equal(at(plan('03:00',daily,ny),'2026-03-08T06:59:59.999Z'),iso('2026-03-08T07:00Z'))
  const fold=plan('01:30',daily,ny)
  assert.equal(at(fold,'2026-11-01T05:29Z'),iso('2026-11-01T05:30Z'))
  assert.equal(at(fold,'2026-11-01T05:30Z'),iso('2026-11-02T06:30Z'))
  assert.equal(at(fold,'2026-11-01T06:05Z'),iso('2026-11-02T06:30Z'))
  assert.equal(at(fold,'2026-11-01T06:30Z'),iso('2026-11-02T06:30Z'))
  // Australia/Lord_Howe shifts by 30 minutes. Samoa skipped an entire Friday in 2011.
  assert.equal(at(plan('02:15',daily,'Australia/Lord_Howe'),'2026-10-03T10:00Z'),iso('2026-10-04T15:15Z'))
  assert.equal(at(plan('01:45',daily,'Australia/Lord_Howe'),'2026-04-04T14:00Z'),iso('2026-04-04T14:45Z'))
  assert.equal(at(plan('01:45',daily,'Australia/Lord_Howe'),'2026-04-04T15:00Z'),iso('2026-04-05T15:15Z'))
  assert.equal(at(plan('09:00',[5],'Pacific/Apia'),'2011-12-29T20:00Z'),iso('2012-01-05T19:00Z'))
})

test('日历 · 服务恢复后只算一个未来时刻，提前复查不推迟后续时刻，固定分钟仍按完成时刻计',()=>{
  const planJob={calendar:plan('09:30',business),everyMinutes:1440}
  const restored=Date.parse('2026-12-28T00:00Z')
  const expected=Date.parse('2026-12-28T01:30Z')
  assert.equal(nextPeriodAt(planJob,restored),expected)
  assert.equal(nextPeriodAt(planJob,restored+89*60_000),expected)
  assert.equal(nextPeriodAt(planJob,expected),Date.parse('2026-12-29T01:30Z'))
  assert.equal(nextPeriodAt(planJob,expected+35*86_400_000),Date.parse('2027-02-02T01:30Z'))
  for(const everyMinutes of [1,15,60,1440,10080])assert.equal(nextPeriodAt({everyMinutes},restored),restored+everyMinutes*60_000)
})

test('日历 · 非法时区、星期、时间和时间戳不能自行回退成本机时间或固定周期',()=>{
  for(const zone of ['Asia/Shanghai','Asia/Hong_Kong','UTC','America/Argentina/Buenos_Aires'])assert.ok(isCalendarSchedule(plan('09:00',[2],zone)))
  const malformed:unknown[]=[null,{},[],false,{...plan(),debug:1},{...plan(),weekdays:'12345'},...[
    '', 'local', '9:00', '09:0', '９:００','24:00','00:60','09:05:00','11:30 ', '09:00\n',
  ].map(t=>plan(t)),...['Invalid/Zone','local','EST','CST','+08:00','GMT+8',' Asia/Shanghai','北京时间',''].map(z=>plan('09:30',daily,z)),
  ...[[],[0],[8],[2.5],[1,1],[3,1],[1,2,3,4,5,6,7,7],Array(3)].map(ds=>plan('10:22',ds))]
  for(const value of malformed){
    assert.equal(isCalendarSchedule(value),false,JSON.stringify(value))
    assert.throws(()=>nextPeriodAt({calendar:value as CalendarSchedule,everyMinutes:1440},Date.now()),RangeError)
  }
  for(const stamp of [NaN,Infinity,-Infinity,Number.MAX_SAFE_INTEGER])assert.throws(()=>nextCalendarAt(plan(),stamp),RangeError)
  for(const everyMinutes of [0,-1,1.5,10081,NaN])assert.throws(()=>nextPeriodAt({everyMinutes},Date.now()),RangeError)
})

test('日历 · 所有运行环境可选的 IANA 时区都能在跨年和换时附近回算到正确钟面',()=>{
  for(const timeZone of Intl.supportedValuesOf('timeZone')){
    const schedule=plan('02:30',daily,timeZone)
    assert.ok(isCalendarSchedule(schedule),timeZone)
    for(const instant of ['2026-03-08T04:45:10.000Z','2026-11-01T05:22:01.321Z','2026-12-31T23:59:59.999Z']){
      const after=Date.parse(instant)
      const next=nextCalendarAt(schedule,after)
      assert.ok(next>after&&next-after<3*86_400_000,timeZone)
      assert.ok(calendarStamp(next,timeZone).endsWith('02:30'),timeZone)
      assert.equal(nextCalendarAt(schedule,next-1),next,timeZone)
      assert.ok(nextCalendarAt(schedule,next)>next,timeZone)
    }
  }
})
