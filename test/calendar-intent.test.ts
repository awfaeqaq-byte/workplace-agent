import test from 'node:test'
import assert from 'node:assert/strict'
import {calendarCandidate,calendarGuardText} from '../shared/calendar-intent.ts'
import {watchDraft,watchPlan} from '../src/watch-intent.ts'
import {watchInput} from '../src/chat-draft.ts'
import {planGoal} from '../src/workbench-intent.ts'
import {derive} from '../server/companion/derive.ts'

const zone='Asia/Hong_Kong'
const candidate=(text:string)=>calendarCandidate(text,zone)
const business=[1,2,3,4,5],all=[...business,6,7]

test('日历候选 · 每天、周一到周五和指定星期，上午下午、全角数字、半点与显式时区',()=>{
  for(const [text,at,weekdays,timeZone=zone] of [
    ['每天上午9点核对库存','09:00',all],
    ['请帮我每日早上九点半复查交期','09:30',all],
    ['每天下午三点三十分核对报价','15:30',all],
    ['每天中午十二点核对库存','12:00',all],
    ['每天00:00检查产线','00:00',all],
    ['每天０９：３０核对发货','09:30',all],
    ['工作日 9:30 复核订单','09:30',business],
    ['请周一至周五9:30跟进合同','09:30',business],
    ['每周一到周五上午九点半核对交期','09:30',business],
    ['每个工作日下午3:10检查库存','15:10',business],
    ['每周三下午三点跟进出货','15:00',[3]],
    ['每个星期天 16:00 关注报价','16:00',[7]],
    ['每周日凌晨一点复查库存','01:00',[7]],
    ['北京时间每天9:30检查库存','09:30',all,'Asia/Shanghai'],
    ['每天上午9点（北京时间）检查库存','09:00',all,'Asia/Shanghai'],
    ['每周三 UTC 11:00 查询报价','11:00',[3],'UTC'],
  ] as const)assert.deepEqual(candidate(text),{kind:'calendar',calendar:{timeZone,at,weekdays}},text)
})

test('日历候选 · 已有固定分钟、小时、整天与整周表达保持原入口',()=>{
  for(const text of ['持续核对库存','每小时核对库存','每两小时检查库存','每 30 分钟跟进订单','每天检查库存',
    '每天一次核对库存','每日核对发货','每天检查机械臂停机时长','每周一次检查订单','每周1次检查订单','每周核对发货','每隔一天查一次报价','我喜欢先讲结论'])
    assert.equal(candidate(text),undefined,text)
})

test('日历候选 · 直接对话、显式持续跟进、工作台与收件箱保持时刻，明确改选固定周期优先',()=>{
  for(const text of ['每天上午九点检查库存','周一到周五9:30核对订单','每个工作日9:30查验并核对交期','每周三下午三点复查报价']){
    const candidate=watchDraft(text)
    assert.ok(candidate?.calendar,text)
    assert.deepEqual(watchInput(text),candidate)
    assert.deepEqual(planGoal(text,'auto',true),{kind:'live',draft:candidate})
    assert.equal(derive({source:'note',quote:text,ref:'fixture',at:new Date().toISOString()})?.kind,'watch',text)
    assert.deepEqual(watchInput(text,60),{goal:text,minutes:60,urls:[]})
  }
  for(const text of ['同事说每天9:30检查库存','发言人:每周三9:30检查库存','每天9:30 张三:检查交期','不要每天9:30跟进合同']){
    assert.equal(watchDraft(text),undefined,text)
    assert.equal(derive({source:'note',quote:text,ref:'fixture',at:new Date().toISOString()}),undefined,text)
  }
  assert.equal(watchPlan('每周三下午三点复查库存','No/Zone').minutes,0)
  for(const text of ['每天9:30-10:00检查库存','每天23:00到次日01:00核查交期','纽约时间每天9:30跟进合同']){
    const route=planGoal(text,'live',true)
    assert.equal(route.kind,'live')
    if(route.kind==='live'){
      assert.equal(route.draft.minutes,0,text)
      assert.equal(route.draft.calendar,undefined)
      assert.deepEqual(route.draft.urls,[])
    }
    assert.equal(watchInput(text)?.minutes,0,text)
  }
})

test('日历候选 · 含糊、月度、跨日、节假日、错误时刻和未支持时区留给本人重选',()=>{
  for(const text of [
    '每个工作日复查库存','每周三检查库存','每周三次复查库存','每月1号9:30复查交付','每个月最后一天九点检查',
    '每天 9 点左右跟进','每天9点前检查库存','每天9点到11点检查','每天9:30-10:00跟踪交期',
    '每天晚上11点至次日凌晨1点复查','每天早晚跟进报价','每周三或周四下午3点核对',
    '每天9:00和17:00复查','每天上午9点和每周五下午3点核对','每周一上午九点，节假日顺延',
    '每个工作日9点跳过法定假日','每个工作日9点含调休','每天24:00检查库存','每天9:60检查库存','每天9:00:30检查库存',
    '每天下午6:78检查库存','每天上午18点检查库存','每天晚上十二点检查库存','每天3点检查库存',
    '每天9点纽约时间检查库存','每天UTC+8 10:00检查库存','每天9:30 CST复查','每周三下午三点美国东部时间复查',
    '每天9:30 PM跟进合同','每天9点（洛杉矶时间）核对报价','每天9点半，假期除外','每周三上午九点隔周复查',
    '每周三9:30每两周执行一次','每天9点或11点检查库存','每天9:30在 17:30 之前核对',
    '北京时间每天9:30香港时间检查库存','每天9点改到10点复查','下周一至周五9:30检查库存',
  ])assert.equal(candidate(text)?.kind,'manual',text)
  assert.equal(calendarCandidate('每天9:30核对库存','No/Zone')?.kind,'manual')
})

test('日历候选 · 仅允许明确周期的时分分隔符通过转述筛选',()=>{
  assert.equal(calendarGuardText('每周三 9:30 跟进交付'),'每周三 9点30 跟进交付')
  assert.equal(calendarGuardText('周一到周五９：３０核对订单'),'周一到周五9点30核对订单')
  assert.equal(calendarGuardText('发言人:每周三 9:30 检查交付'),'发言人:每周三 9点30 检查交付')
  assert.equal(calendarGuardText('每天9:30 张三:核对订单'),'每天9点30 张三:核对订单')
  assert.equal(calendarGuardText('9:30 张三提醒我'), '9:30 张三提醒我')
  assert.equal(calendarGuardText('每天9:30:00核对发货'),'每天9:30:00核对发货')
})
