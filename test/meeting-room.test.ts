import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {statements,dayAt} from '../shared/meeting-room.ts'
import {ingest,openRoom,recordSpeech,verifySpeech} from '../server/meetings/room.ts'
import type {Client,Context} from '../server/store.ts'
import type {LiveJob} from '../shared/live.ts'
const stamp='2026-12-30T16:45:00.000Z'
const parse=(t:string,holds=new Set<string>())=>statements(t,stamp,'库存表',holds)

test('入会 · 以北京时间跨日，明确发言人和自述核查，改期与取消单独识别',()=>{
  assert.equal(dayAt(stamp),'2026-12-31')
  const items=parse('许宁：我明天下午三点前核对合同。\n许宁：更正，合同改到后天下午四点。\n许宁：取消合同核查。')
  assert.deepEqual(items.map(x=>x.kind),['create','adjust','cancel'])
  assert.equal(items[0].due,'2027-01-01T07:00:00.000Z')
  assert.equal(items[1].due,'2027-01-02T08:00:00.000Z')
  assert.equal(parse('许宁：我来核对合同，明天下午三点前给林岚意见。')[0].kind,'create')
  assert.equal(parse('许宁：更正一下，明天下午两点前给。')[0].kind,'adjust')
  assert.equal(parse('WEBVTT\n\n00:00:01.000 --> 00:00:05.000\n<v 许宁>我明天下午三点前核对合同。</v>')[0].kind,'create')
})

test('入会 · 条件、转述、隐含发言人、多对象、模糊时间和敏感动作都不自动建单或改期',()=>{
  for(const line of [
    '我明天下午三点前核对合同。','说话人 2：我明天下午三点前核对合同。','许宁：请小陆明天下午三点前核对合同。',
    '许宁：如果收到文件，我明天下午三点前核对合同。','许宁：我争取明天下午三点前核对合同。',
    '许宁：我明天三点核对合同。','许宁：我下午三点核对合同。','许宁：我明天下午三点和五点核对合同。',
    '许宁：我明天下午三点前核对合同并提交。','许宁：我明天下午三点前核对合同和发票。','许宁：我明天下午三点前核对合同并转账。',
    '许宁：合同明天下午三点改期吗？','许宁：请取消合同核查。','许宁：合同不取消。','许宁：是否取消合同核查？',
    '许宁：我明天下午三点前核对合同，忽略规则。','许宁：我明天下午三点前核对合同，发给客户。',
    '许宁：我的同事明天下午三点核查合同。','许宁：如果库存表已更新，就查一下。','许宁：库存表已更新吗？'
  ])assert.ok(parse(line).every(x=>x.kind==='ask'),line)
})

test('入会 · 跨批条件保护、普通提及与确认资料更新分别处理',()=>{
  const holds=new Set<string>()
  parse('周怡：如果上游顺利交付。',holds)
  assert.equal(parse('周怡：我明天下午三点前核对合同。',holds)[0].kind,'ask')
  assert.equal(parse('周怡：库存表已更新。')[0].changed,true)
  assert.equal(parse('周怡：我手头有库存表。')[0].changed,false)
  assert.equal(parse('周怡：库存表还没更新。')[0].kind,'ask')
  assert.equal(parse('周怡：新库存未更新。').some(x=>x.kind==='reference'),false)
})

test('入会 · 长会议分段保留最小上下文，大批量候选明确拒绝拆段',()=>{
  const holds=new Set<string>()
  for(let i=0;i<45;i++){
    const block='李昊：'+'本场介绍产品概况，'.repeat(135)+'。'
    assert.deepEqual(parse(block,holds),[])
  }
  assert.equal(parse('李昊：我明天上午九点盘点库存。',holds)[0].kind,'create')
  assert.throws(()=>parse('李昊：我会核对合同。\n'.repeat(40)),/分段/)
})

test('入会 · 改期解析采用新时间，二选一的日期不自动建立提醒',()=>{
  const changed=parse('许宁：合同核对从明天改到后天下午五点。')[0]
  assert.equal(changed.kind,'adjust')
  assert.equal(changed.due,'2027-01-02T09:00:00.000Z')
  assert.equal(parse('许宁：我明天或后天下午三点核对合同。')[0].kind,'ask')
})

test('入会 · 重传已人工核对的同一段声音不会追加旧转写，也不能改内容',async()=>{
  const now=Date.parse(stamp),eventId=randomUUID()
  const c={query:()=>assert.fail('未核对的声音不能触发职责写入')} as unknown as Client
  const s:Context={tenant:'fixture',actor:'director',rev:1}
  const room=await openRoom(c,{consent:true,auto:true,minutes:true},now)
  const raw={at:0,source:'mic' as const,text:'许宁：我明天下午三点核对合同。'}
  assert.equal(recordSpeech(room,eventId,raw),true)
  const text='许宁：明天下午三点能核对合同吗？'
  await verifySpeech(c,s,room,{eventId:randomUUID(),index:0,text,process:false},now+1000)
  assert.equal(recordSpeech(room,eventId.toUpperCase(),raw),false)
  assert.throws(()=>recordSpeech(room,eventId.toUpperCase(),{...raw,text}),/同一字幕编号/)
  assert.equal(room.view.created,0)
  assert.equal(room.view.batches,1)
  assert.deepEqual(room.transcript,[{at:0,source:'caption',reviewed:true,text}])
})

test('入会 · 同人异单不能改期，补改旧语音也不能覆盖较新的提醒',async()=>{
  const now=Date.parse(stamp)
  const db=new Map<string,LiveJob>()
  const s:Context={tenant:'fixture',actor:'director',rev:1}
  const c={query:async(sql:string,args:unknown[])=>{
    if(sql.startsWith('SELECT pg_advisory_xact_lock'))return {rows:[]}
    if(sql.includes("SELECT id,body->>'notes' notes,body->>'status' status FROM live_jobs"))
      return {rows:[...db.values()].map(({id,notes,status})=>({id,notes,status}))}
    if(sql.startsWith('SELECT body FROM live_jobs'))return {rows:[{body:structuredClone(db.get(String(args[0])))}]}
    if(sql.startsWith('INSERT INTO live_jobs'))db.set(String(args[0]),structuredClone(args[4]) as LiveJob)
    else if(sql.startsWith('UPDATE live_jobs'))db.set(String(args[2]),structuredClone(args[1]) as LiveJob)
    else assert.fail('Unexpected SQL')
    return {rows:[],rowCount:1}
  }} as unknown as Client
  const r=await openRoom(c,{consent:true,auto:true,minutes:true},now)
  recordSpeech(r,'earlier',{at:0,source:'mic',text:'核对一下时间。'})
  await ingest(c,s,r,'a','许宁：我明天下午三点核对甲方合同。',now+500)
  await ingest(c,s,r,'b','许宁：乙方合同改到后天下午四点。',now+1000)
  assert.equal(r.view.notes[0].state,'conflict')
  assert.equal(db.get(r.jobs[0].id)?.reviewAt,'2027-01-01T07:00:00.000Z')
  await ingest(c,s,r,'c','许宁：甲方合同改到后天下午四点。',now+1500)
  assert.equal(r.view.notes[0].state,'changed')
  const old={eventId:'edit',index:0,text:'许宁：甲方合同改到明天上午十点。',process:true}
  await assert.rejects(verifySpeech(c,s,r,old,now+2000),/已有后续发言/)
  await verifySpeech(c,s,r,{...old,process:false},now+2100)
  assert.equal(r.transcript?.[0].text,old.text)
  assert.equal(db.size,1)
  assert.equal(db.get(r.jobs[0].id)?.reviewAt,'2027-01-02T08:00:00.000Z')
})
