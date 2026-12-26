import assert from 'node:assert/strict'
import test from 'node:test'
import {randomUUID} from 'node:crypto'
import {identify,meetingDraft} from '../shared/meeting-desk.ts'
import {meetingOutcome,meetingSchedule} from '../shared/meeting-minutes.ts'
import type {LiveJob} from '../shared/live.ts'
import type {Context} from '../server/store.ts'
import {confirmFollowup,markAutomaticMeeting,markConfirmedMeeting,meetingReport,untouchedReminder} from '../server/meetings/followup.ts'
import {rememberRun,decideCase,watchDeadline} from '../server/live/notebook.ts'
import {investigateLive} from '../server/live/investigate.ts'
import {parseLive} from '../server/live/http.ts'

const day='2030-01-01'
const sample='赵林：如果检验通过，我明天下午三点前提交合同。'
const actor:Context={tenant:randomUUID(),actor:'lin',rev:1}
const calendar={timeZone:'Asia/Shanghai',at:'08:30',weekdays:[1,3,5]}
const newDraft=()=>{
  const [item]=identify(sample,day)
  return meetingDraft({...item,id:randomUUID(),owner:'赵林',due:'2030-01-02T15:00'},randomUUID(),day)
}
const job=(id:string,goal:string,notes:string):LiveJob=>({
  id,notes,goal,urls:[],query:'',everyMinutes:60,status:'active',rev:1,createdAt:'2030-01-01T02:00:00.000Z',
  reviewAt:'2030-01-02T07:00:00.000Z',nextAt:'2030-01-01T03:00:00.000Z',runs:[]
})
const status=(n:number)=>(error:unknown)=>(error as {statusCode?:number}).statusCode===n

test('普通笔记和历史格式不授予会后核查权限，确认按岗位、工作区、版本、原话和时限绑定',()=>{
  const {goal,notes}=newDraft()
  const original=job(randomUUID(),goal,notes)
  assert.equal(meetingReport({...original,notes:'明天 15:00'},Date.now()),undefined)
  markConfirmedMeeting(actor,original)
  assert.ok(!meetingReport(original,Date.now())?.signal)
  assert.throws(()=>confirmFollowup(actor,{goal,notes,confirmed:false}),status(422))
  assert.throws(()=>confirmFollowup(actor,{goal:goal.replace('赵林','秦乐'),notes,confirmed:true}),status(422))
  const input={goal,notes,confirmed:true}
  const confirmed=confirmFollowup(actor,input,500)
  assert.deepEqual(confirmFollowup(actor,input,501),confirmed)
  const request=randomUUID(),next=job(randomUUID(),goal,confirmed.notes)
  for(const change of [{actor:'legal' as const},{rev:2},{device:randomUUID()},{tenant:randomUUID()}]){
    assert.throws(()=>markConfirmedMeeting({...actor,...change},next,request,550),status(422))
  }
  assert.throws(()=>markConfirmedMeeting(actor,{...next,goal:goal+'更改'},request,550),status(422))
  assert.throws(()=>markConfirmedMeeting(actor,{...next,notes:next.notes.replaceAll('赵林','陈林')},request,550),status(422))
  assert.throws(()=>markConfirmedMeeting(actor,{...next,query:'公开搜索'},request,550),status(422))
  assert.throws(()=>markConfirmedMeeting(actor,{...next,everyMinutes:1440,calendar},request,550),status(422))
  markConfirmedMeeting(actor,next,request,550)
  const retry=job(randomUUID(),goal,confirmed.notes)
  markConfirmedMeeting(actor,retry,request,551)
  assert.ok(meetingReport(retry,600)?.signal)
  assert.throws(()=>markConfirmedMeeting(actor,job(randomUUID(),goal,confirmed.notes),randomUUID(),551),status(422))
  assert.ok(meetingReport(next,600)?.signal)
  assert.throws(()=>parseLive({op:'create',input:{goal,notes,query:'',urls:[],everyMinutes:60,meetingProof:'自填'}}),status(422))
  for(const change of [{query:'公开'},{urls:['https://example.invalid/']},{feed:true},{everyMinutes:1440,calendar},
    {workFile:{name:'a.txt',version:randomUUID(),confirmed:true as const}}]){
    assert.equal(meetingReport({...next,...change},600),undefined)
  }
  assert.ok(!meetingReport({...next,goal:'个人记录'},600)?.signal)
  assert.ok(!meetingReport({...next,id:randomUUID()},600)?.signal)
  assert.throws(()=>markConfirmedMeeting(actor,job(randomUUID(),goal,confirmed.notes),request,2_000_000),status(422))
  assert.ok(meetingReport(next,2_000_000)?.signal)
})

test('核查时间不得变成数值指标。重复检查、到期、改期、凭证及重开只对应一个本岗事项',async()=>{
  const {goal,notes}=newDraft()
  const saved=confirmFollowup(actor,{goal,notes,confirmed:true})
  const j=job(randomUUID(),goal,saved.notes)
  markConfirmedMeeting(actor,j)
  const first=await investigateLive(j,new AbortController().signal)
  assert.equal(first.metrics.length,0)
  assert.equal(first.tool,undefined)
  assert.equal(first.model,undefined)
  assert.match(first.summary,/赵林/)
  assert.match(first.findings.join(' '),/如果检验通过/)
  assert.ok(first.next.some(v=>v.includes('凭证')))
  assert.ok(first.signal)
  const record=(time:number)=>{
    const run=meetingReport(j,time)!
    rememberRun(j,run)
    j.runs.unshift(run)
    return run
  }
  const date=Date.parse(j.reviewAt!)
  record(date-10_000)
  assert.equal(record(date-5_000).attention,undefined)
  assert.equal(j.book?.cases.length,1)
  const c=j.book!.cases[0]
  assert.equal(c.state,'tracking')
  assert.equal(watchDeadline(j,date+9999),date)
  assert.ok(record(date+1).attention)
  assert.equal(j.reviewedAt,j.reviewAt)
  assert.ok(j.pendingDue)
  const command={op:'case',id:j.id,rev:j.rev,key:c.key} as const
  assert.throws(()=>decideCase(j,{...command,action:'reschedule',followAt:new Date(date).toISOString()},date+2),status(422))
  const later=new Date(date+20_000).toISOString()
  decideCase(j,{...command,action:'reschedule',followAt:later},date+2)
  assert.equal(j.reviewAt,later)
  assert.deepEqual(meetingSchedule(j,c.origin),{original:new Date(date).toISOString(),current:later})
  assert.equal(j.reviewedAt,undefined)
  assert.equal(j.pendingDue,undefined)
  assert.equal(record(date+5_000).attention,undefined)
  assert.ok(record(date+20_001).attention)
  assert.throws(()=>decideCase(j,{...command,action:'close',receipt:'好'},date+20_002),status(422))
  decideCase(j,{...command,action:'close',receipt:'根据签收页核对完成 A31'},date+20_003)
  assert.equal(c.state,'closed')
  assert.equal(j.pendingDue,undefined)
  assert.equal(j.reviewAt,undefined)
  assert.equal(j.status,'paused')
  assert.equal(j.nextAt,null)
  assert.deepEqual(meetingSchedule(j,c.origin),{original:new Date(date).toISOString(),current:undefined})
  assert.equal(record(date+25_000).attention,undefined)
  assert.equal(j.book?.cases.length,1)
  assert.throws(()=>decideCase(j,{...command,action:'close',receipt:'重复办结测试'},date+30_000),status(409))
  decideCase(j,{...command,action:'reopen',followAt:new Date(date+80_000).toISOString()},date+30_001)
  assert.equal(j.status,'paused')
  assert.equal(j.reviewAt,new Date(date+80_000).toISOString())
  assert.equal(c.receipt,undefined)
  assert.equal(j.book?.cases.length,1)
})

test('会中提醒保持同一条，原话更正更新依据。手动改期、改用日历或改动来源后不覆盖用户的安排',()=>{
  const id=randomUUID(),room=randomUUID()
  const original='会议核查 '+room+'/'+id+'\n提醒时间（北京时间） 2030-01-02 15:00\n赵林　我明天下午三点前提交合同。'
  const j=job(id,'会议后核对赵林的合同事项。到约定时间提醒我核实进度和凭证。',original)
  j.everyMinutes=1440
  const start=Date.parse(j.createdAt)
  const first=meetingReport(j,start)!
  assert.deepEqual(first.metrics,[])
  assert.equal(first.signal,undefined)
  assert.equal(meetingReport(j,Date.parse(j.reviewAt!))?.reviewAt,j.reviewAt,'旧版自动提醒只保留原定的时间')
  markAutomaticMeeting(j)
  const run=meetingReport(j,start)!
  rememberRun(j,run)
  j.runs.unshift(run)
  const c=j.book!.cases[0]
  assert.ok(untouchedReminder(j,c))
  assert.equal(meetingOutcome(j)?.state,'tracking')
  j.notes=original.replace('15:00','14:00')+'\n赵林　更正，合同提前到下午两点。'
  assert.equal(meetingOutcome(j),undefined)
  assert.equal(meetingReport(j,start+10)?.signal,undefined)
  j.reviewAt='2030-01-02T06:00:00.000Z'
  markAutomaticMeeting(j)
  const corrected=meetingReport(j,start+50)!
  rememberRun(j,corrected)
  j.runs.unshift(corrected)
  assert.equal(corrected.signal,run.signal)
  assert.equal(j.book?.cases.length,1)
  assert.deepEqual(meetingSchedule(j,c.origin),{original:'2030-01-02T07:00:00.000Z',current:j.reviewAt})
  assert.equal(meetingSchedule(j,'unrelated'),undefined)
  assert.match(c.basis.join(' '),/更正，合同提前/)
  assert.ok(untouchedReminder(j,c))
  const cmd={op:'case',id,key:c.key,rev:j.rev} as const
  for(const change of [{query:'公开'},{calendar},{goal:'改为盘点合同'},{workFile:{name:'合同.csv',version:randomUUID(),confirmed:true as const}}]){
    const edited={...structuredClone(j),...change}
    assert.equal(meetingOutcome(edited),undefined)
    assert.equal(meetingSchedule(edited,c.origin),undefined)
    assert.ok(!untouchedReminder(edited,c))
    decideCase(edited,{...cmd,action:'close',receipt:'核对原范围凭证'},start+100)
    assert.equal(edited.status,'active')
    assert.equal(edited.reviewAt,j.reviewAt)
  }
  decideCase(j,{...cmd,action:'reschedule',followAt:'2030-01-02T11:00:00.000Z'},start+100)
  assert.ok(!untouchedReminder(j,c))
})
