import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {statements,dayAt} from '../shared/meeting-room.ts'
import {closeRoom,ingest,inspectSpeech,openRoom,recordSpeech,remindSpeech,verifySpeech} from '../server/meetings/room.ts'
import type {TranscriptLine} from '../shared/meeting-minutes.ts'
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

async function fixture(auto=true){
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
  const r=await openRoom(c,{consent:true,auto,minutes:true},now)
  const hear=async(text:string,source:TranscriptLine['source']='room',speaker:string|undefined='许宁')=>{
    const at=1000*r.view.batches
    recordSpeech(r,randomUUID(),{at,source,text,...speaker?{speaker}:{}})
    await inspectSpeech(c,s,r,r.view.batches-1,now+at)
  }
  return {now,db,c,s,r,hear}
}

test('入会 · 同人异单不能改期，补改旧语音也不能覆盖较新的提醒',async()=>{
  const {now,db,c,s,r}=await fixture()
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

test('独立音轨 · 授权后自动建本机提醒，原话去重，异人改期留待核对，明确更正与撤回生效',async()=>{
  const {r,db,hear}=await fixture()
  await hear('我明天下午三点核对甲方合同。')
  await hear('我明天下午三点核对甲方合同。')
  assert.equal(r.view.created,1)
  const current=()=>db.get(r.jobs[0].id)!
  assert.deepEqual(current().urls,[])
  assert.equal(current().query,'')
  assert.match(current().notes,/许宁　我明天下午三点核对甲方合同/)
  await hear('甲方合同改到后天下午四点。','room','林岚')
  assert.equal(r.view.notes[0].state,'conflict')
  assert.equal(current().reviewAt,'2027-01-01T07:00:00.000Z')
  await hear('甲方合同改到后天下午四点。')
  assert.equal(current().reviewAt,'2027-01-02T08:00:00.000Z')
  await hear('取消甲方合同核查。')
  assert.equal(current().status,'paused')
  await hear('我明天下午三点核对甲方合同。')
  assert.equal(db.size,1)
  assert.equal(current().status,'paused')
})

test('独立音轨 · 无自动授权、条件句、转述与混入的指令不建单，不能改人工提醒，撤权可停音轨提醒',async()=>{
  const manual=await fixture(false)
  await manual.hear('我明天下午三点核对库存。')
  assert.equal(manual.r.view.created,0)
  const {now,c,s,db,r,hear}=await fixture()
  await hear('如果审批通过。')
  await hear('我明天下午三点核对库存。')
  await hear('我明天下午三点核对合同，发给张总。')
  await hear('听说这件事。小张：我明天下午三点核对库存。')
  assert.equal(db.size,0)
  await ingest(c,s,r,'a','许宁：我明天下午三点核对库存。',now+5000)
  await hear('取消库存核查。')
  assert.equal(r.view.notes[0].state,'conflict')
  assert.equal(db.get(r.jobs[0].id)?.status,'queued')
  await hear('我明天下午四点核对合同。')
  assert.equal(r.view.created,2)
  await closeRoom(c,r,now+7500,true)
  assert.ok([...db.values()].every(job=>job.status==='paused'))
  assert.equal(r.view.notes.length,2)
  assert.ok(r.view.notes.every(n=>n.state==='paused'&&n.quote===''))
})

test('混合音轨 · 候选不猜身份，后续闲聊不影响本人核实姓名并设提醒，同一项不能重办',async()=>{
  const {now,c,s,db,r,hear}=await fixture()
  await hear('我明天下午三点核对库存。','mac','林岚')
  const initial=r.view.notes[0]
  assert.equal(initial.state,'suggested')
  assert.equal(initial.owner,'')
  assert.match(initial.detail,/林岚/)
  assert.equal(initial.due,'2027-01-01T07:00:00.000Z')
  await hear('好的。','mic','')
  assert.equal(db.size,0)
  await remindSpeech(c,s,r,initial.id,'小周',now+4000)
  assert.equal(r.jobs[0].owner,'小周')
  assert.equal(r.view.notes[0].state,'created')
  await assert.rejects(remindSpeech(c,s,r,initial.id,'小林',now+5000),/候选原话/)
  assert.equal(db.size,1)
})

test('混合音轨 · 遇到后续更正、校对或会议过时，不用旧候选建立提醒',async()=>{
  const {now,c,s,db,r,hear}=await fixture()
  await hear('我明天下午三点核对库存。','mic','')
  const initial=r.view.notes[0]
  await hear('更正一下，后天再说。','tab','')
  await assert.rejects(remindSpeech(c,s,r,initial.id,'林岚',now+2500),/后续发言/)
  await verifySpeech(c,s,r,{index:0,text:'这次不核对库存。',eventId:randomUUID(),process:false},now+3000)
  assert.ok(!r.view.notes.some(n=>n.id===initial.id))
  await hear('我明天上午九点核对合同。','mic','')
  await assert.rejects(remindSpeech(c,s,r,r.view.notes[0].id,'小周',now+48*3600000),/时间已过/)
  assert.equal(db.size,0)
})

test('未开启自动提醒 · 各路发言仍会列出候选，录音文件保留日期待核实',async()=>{
  for(const source of ['mac','mic','tab','room','feishu','file'] as const){
    const {r,db,hear}=await fixture(false)
    const speaker=['mac','room','feishu'].includes(source)?'许宁':''
    const words='我明天下午三点核对库存。'
    await hear(words,source,speaker)
    assert.equal(r.view.notes.length,1,source)
    const note=r.view.notes[0]
    assert.equal(note.speechIndex,0)
    assert.equal(note.quote,words)
    assert.equal(note.owner,source==='mac'?'':speaker)
    if(source==='mac')assert.match(note.detail,/画面昵称「许宁」待核实/)
    assert.equal(note.state,source==='file'?'uncertain':'suggested')
    assert.equal(note.due,source==='file'?undefined:'2027-01-01T07:00:00.000Z')
    assert.equal(r.view.created,0)
    assert.equal(db.size,0)
  }
})

test('未开启自动提醒 · 仅核对的一项能创建，后续字幕和音轨不能自动改期、取消或增建',async()=>{
  const {now,c,s,r,db,hear}=await fixture(false)
  await hear('我明天下午三点核对合同。')
  const note=r.view.notes[0]
  await remindSpeech(c,s,r,note.id,'许宁',now+250)
  assert.equal(r.view.auto,false)
  assert.equal(r.view.created,1)
  await assert.rejects(remindSpeech(c,s,r,note.id,'许宁',now+500),/候选原话/)
  await hear('合同改到后天下午四点。')
  await hear('取消合同核查。')
  await ingest(c,s,r,randomUUID(),'许宁：合同改到后天下午四点。',now+3000)
  await ingest(c,s,r,randomUUID(),'许宁：取消合同核查。',now+4000)
  await hear('我明天下午五点核对库存。')
  assert.equal(r.view.notes[0].state,'suggested')
  assert.equal(db.size,1)
  assert.equal(db.get(r.jobs[0].id)?.reviewAt,'2027-01-01T07:00:00.000Z')
  assert.equal(db.get(r.jobs[0].id)?.status,'queued')
})

test('未开启自动提醒 · 只允许本人核对仍有效的候选，不把猜测、过期改口或已撤回内容写入提醒',async()=>{
  const {now,c,s,r,db,hear}=await fixture(false)
  await hear('如果审批通过。','mic','')
  await hear('我明天下午三点核对合同。','mic','')
  assert.equal(r.view.notes[0].state,'uncertain')
  await assert.rejects(remindSpeech(c,s,r,r.view.notes[0].id,'许宁',now+1100),/候选原话/)
  await hear('我明天下午三点核对库存。','mac','林岚')
  const initial=r.view.notes[0]
  await assert.rejects(remindSpeech(c,s,r,initial.id,'',now+2100),/候选原话/)
  await hear('取消库存核查。','mac','林岚')
  await assert.rejects(remindSpeech(c,s,r,initial.id,'林岚',now+3500),/后续发言/)
  await closeRoom(c,r,now+4000,true)
  assert.deepEqual(r.view.notes,[])
  await assert.rejects(remindSpeech(c,s,r,initial.id,'林岚',now+4100),/候选原话/)
  assert.equal(db.size,0)
})
