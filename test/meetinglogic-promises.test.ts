import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import test from 'node:test'
import {identify,matchMeetingDuties,meetingDraft} from '../shared/meeting-desk.ts'
import {localMinutes} from '../shared/meeting-minutes.ts'
import {statements} from '../shared/meeting-room.ts'
import {validateBrief} from '../server/meetings/brief.ts'
import {confirmFollowup,markConfirmedMeeting,meetingReport} from '../server/meetings/followup.ts'
import {ingest,openRoom} from '../server/meetings/room.ts'
import type {Client,Context} from '../server/store.ts'
import type {LiveJob} from '../shared/live.ts'

const day='2030-01-01'
const start=day+'T00:00:00.000Z'
const actor:Context={tenant:'fixture',actor:'director',rev:1}
const original='许宁：我明天下午三点核对甲方合同。'
const second='许宁：我明天下午四点核对乙方合同。'
const change='许宁：甲方合同核对从明天下午三点改到后天下午五点。'
const cancel='许宁：我撤回乙方合同核查。'
const current='2030-01-02T07:00:00.000Z'
const moved='2030-01-03T09:00:00.000Z'

async function fixture(){
  const db=new Map<string,LiveJob>()
  const c={query:async(sql:string,args:unknown[])=>{
    if(sql.startsWith('SELECT pg_advisory_xact_lock'))return {rows:[]}
    if(sql.includes("SELECT id,body->>'notes' notes"))return {rows:[...db.values()]}
    if(sql.startsWith('SELECT body FROM live_jobs'))return {rows:[{body:structuredClone(db.get(String(args[0])))}]}
    if(sql.startsWith('INSERT INTO live_jobs'))db.set(String(args[0]),structuredClone(args[4]) as LiveJob)
    else if(sql.startsWith('UPDATE live_jobs'))db.set(String(args[2]),structuredClone(args[1]) as LiveJob)
    else assert.fail('Unexpected SQL')
    return {rowCount:1}
  }} as unknown as Client
  const room=await openRoom(c,{consent:true,auto:true,minutes:true},Date.parse(start))
  const send=async(text:string,stamp=start)=>{
    await ingest(c,actor,room,randomUUID(),text,Date.parse(stamp))
    return room.view.notes[0].state
  }
  return {send,job:(i=0)=>db.get(room.jobs[i].id)!,room}
}

test('同一责任人的甲乙两份合同分别登记、改期和撤回，不按泛称改动任一份',async()=>{
  const {send,job,room}=await fixture()
  assert.equal(await send(original),'created')
  assert.equal(await send(second),'created')
  assert.equal(room.view.created,2)
  assert.match(meetingReport(job())!.summary,/甲方合同/)
  assert.match(meetingReport(job(1))!.summary,/乙方合同/)
  for(const text of ['许宁：更正，改到后天下午五点。','许宁：取消合同核查。','陈工：我撤回乙方合同核查。',
    '许宁：甲方合同改到明天下午四点。','许宁：甲方合同从明天上午九点改到后天下午五点。']){
    assert.notEqual(await send(text),'changed',text)
    assert.equal(job().reviewAt,current)
    assert.equal(job(1).status,'queued')
  }
  assert.equal(await send(change),'changed')
  assert.equal(job().reviewAt,moved)
  assert.equal(await send(change.replace('后天下午五点','后天下午六点')),'conflict')
  assert.equal(job().reviewAt,moved)
  assert.equal(await send(cancel),'paused')
  assert.equal(job(1).status,'paused')
  assert.equal(job().status,'queued')
  assert.equal(await send(second),'conflict')
  assert.equal(room.view.created,2)
  const items=identify([original,second,change,cancel].join('\n'),day)
  assert.deepEqual(items.map(x=>[x.kind,x.quotes.map(q=>q.line)]),[['revised',[1,3]],['cancelled',[2,4]]])
  assert.equal(items[1].due,'')
})

test('原话增减句末句号可在存档找回原职责，问号、姓名和实质内容仍严格区分',async()=>{
  const {send,job,room}=await fixture()
  await send(original)
  await send(change)
  const match=(raw:string)=>matchMeetingDuties(identify(raw,day),room.view.id,day,[job()],1)[0]
  const source=original.slice(0,-1)+'\n'+change.slice(0,-1)
  assert.equal(identify(original+'\n'+source,day).length,1)
  const linked=match(source)
  assert.equal(linked.running?.id,job().id)
  assert.equal(linked.revised,false)
  for(const text of [original.replace('。','？'),source.replaceAll('许宁','李工'),source.replaceAll('甲方','乙方')]){
    assert.equal(match(text).running,undefined)
    assert.equal(match(text).ambiguous,true)
  }
})

test('同人紧接着谈了另一件未自动登记的事，单说时间不能把更正绑定到旧提醒',async()=>{
  const {send,job}=await fixture()
  await send(original)
  await send('许宁：我明天下午四点提交报告。')
  assert.equal(await send('许宁：更正，改到后天下午五点。'),'conflict')
  assert.equal(job().reviewAt,current)
  assert.equal(await send(change),'changed')
  assert.equal(job().reviewAt,moved)
  assert.equal(await send('许宁：更正，改到明天下午三点。'),'changed')
  assert.equal(job().reviewAt,current)
})

test('含具体年月日、后天和时分的明确本人承诺仍可自动核查',()=>{
  for(const [line,due] of [['我在2030-01-02 15:00前核对合同。',current],['我于2030-01-02 15:00复核合同。',current],
    ['我后天下午五点检查合同。',moved],['我明天15:00比对合同。',current]]){
    const [statement]=statements('许宁：'+line,start,undefined,new Set())
    assert.equal(statement.kind,'create',line)
    assert.equal(statement.due,due)
  }
})

test('改期后保留原始时刻作依据，含空格的日期与时分不留在跟进目标里',()=>{
  const text='许宁：我在2030-01-02 15:00前核对甲方合同。\n许宁：甲方合同核对从2030-01-02 15:00改到2030-01-03 17:00。'
  const [item]=identify(text,day)
  assert.equal(item.deadline,'2030-01-03 17:00')
  assert.equal(item.action,'我核对甲方合同')
  const draft=meetingDraft(item,randomUUID(),day)
  assert.doesNotMatch(draft.goal,/2030-01-02|15:00/)
  assert.match(draft.notes,/2030-01-02 15:00/)
  assert.match(draft.notes,/核查时间　2030-01-03 17:00/)
  const [split]=identify('许宁：我会明天核对合同，下午三点前给意见。\n许宁：合同改到后天下午五点。',day)
  assert.equal(split.action,'我会核对合同，给意见')
})

test('过期未读、据称已改期、条件未定和旧时间不符都不改写核查',async()=>{
  const {send,job}=await fixture()
  await send(original)
  for(const line of ['听说，甲方合同改到后天下午五点。','如果审批通过，甲方合同改到后天下午五点。',
    '甲方合同核对从明天上午九点改到后天下午五点。','甲方合同核对从后天改到周五下午五点。']){
    const text='许宁：'+line
    await send(text)
    assert.equal(job().reviewAt,current,line)
    assert.equal(identify(original+'\n'+text,day)[0].due,'2030-01-02T15:00',line)
  }
  await send('许宁：甲方合同改到后天下午五点。',current)
  assert.equal(job().reviewAt,current)
  assert.equal(job().rev,1)
})

test('转述、委派、群体意向、匿名通道及标题均不能冒充本人承诺',()=>{
  for(const line of ['许宁：我会提醒小王明天下午三点核对合同。','许宁：我会转告周工明天下午三点核对合同。',
    '许宁：我来问问张工明天下午三点核对合同。','许宁：我明天下午三点前应该可以核对合同。',
    '许宁：我来问张工明天下午三点核对合同。','许宁：我会安排张工明天下午三点核对合同。',
    '许宁：我之前核对过合同。','许宁：我来了。','许宁：同事说我会核对合同。','许宁：我会计同事明天下午三点核对合同。',
    '许宁：我明天下午三点前核对合同，周工负责。','许宁：我明天下午三点前核对合同吗。',
    '许宁：他承诺明天下午三点核对合同。','许宁：有人说我会核对合同。','许宁：我明天下午三点前核对合同，实际由周工负责。',
    'Unknown Speaker：我明天下午三点核对合同。','未标注发言人：我明天下午三点核对合同。','会议日期：我明天下午三点核对合同。']){
    assert.ok(statements(line,start,undefined,new Set()).every(x=>x.kind==='ask'),line)
    assert.ok(!localMinutes(line,day).items.some(x=>x.kind==='action'),line)
    assert.ok(!identify(line,day).some(x=>x.kind==='commitment'),line)
  }
})

test('模型整理保留更正后的完整期限和分句，不用半个时间、无关行或错误责任人替换',()=>{
  const text=original+'\n'+change+'\n李工：我来核对库存。'
  const verify=(fields:object)=>validateBrief(JSON.stringify({title:'本周安排',items:[
    {kind:'action',text:'核对甲方合同',owner:'许宁',refs:[1,2],...fields}
  ]}),text,day).items[0]
  const task=verify({deadline:'下午五点'})
  assert.equal(task.kind,'action')
  assert.equal(task.deadline,'后天下午五点')
  assert.equal(task.revision,'rescheduled')
  assert.deepEqual(task.fragmentIds,['1-0','2-0'])
  for(const patch of [{deadline:'明天下午三点'},{refs:[1]},{refs:[1,2,3],owner:'李工'}]){
    assert.equal(verify(patch).kind,'open')
  }
})

test('已撤回承诺即使没有原职责也不能从陈旧的手工草稿重新登记',()=>{
  const [item]=identify(second+'\n'+cancel,day)
  assert.equal(item.kind,'cancelled')
  const {goal,notes}=meetingDraft(item,randomUUID(),day)
  const draft=confirmFollowup(actor,{goal,notes,confirmed:true})
  const job:LiveJob={id:randomUUID(),goal,notes:draft.notes,urls:[],query:'',everyMinutes:60,
    status:'queued',rev:1,createdAt:start,nextAt:start,runs:[]}
  assert.throws(()=>markConfirmedMeeting(actor,job),/撤回|取消/)
  assert.equal(meetingReport(job)?.signal,undefined)
})
