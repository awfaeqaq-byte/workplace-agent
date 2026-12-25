import {test} from 'node:test'
import assert from 'node:assert/strict'
import * as meeting from '../server/flows/meeting.ts'
import * as pricing from '../server/flows/pricing.ts'
import * as market from '../server/flows/market.ts'

const actor = 'director'
const viaDB = <S>(state:S):S=> JSON.parse(JSON.stringify(state))
const throws = (fn:()=>unknown, statusCode:number)=>assert.throws(fn,{statusCode})
const mtg = (s:ReturnType<typeof meeting.initial>, op:string, p:Record<string,unknown>={}, as=actor)=>
  meeting.apply(viaDB(s),{op,...p},as)
const start = (p:Record<string,unknown>={})=>mtg(meeting.initial(),'start',{sample:'standard',consent:true, sales:true, legal:true, closed:true,...p})
const approve = (s:ReturnType<typeof meeting.initial>)=>mtg(s,'approve',{document:'远川供货合同-v3'},'legal')
const grant = (s:ReturnType<typeof meeting.initial>,field:string, enabled=false)=>mtg(s,'grant',{field,enabled})
const tick = (s:ReturnType<typeof meeting.initial>, time:string)=>mtg(s,'clock',{time})
const wake = (s:ReturnType<typeof pricing.initial>,event:string)=>pricing.apply(viaDB(s),{op:'wake',event},actor)
const price = (mode:string)=>pricing.apply(pricing.initial(),{op:'sample',mode},actor)
const scenario = (mode:string)=>market.apply(market.initial(),{op:'sample',mode},actor)
const advance = (s:ReturnType<typeof market.initial>,total:number,converted:number,day=30)=>
  market.apply(viaDB(s),{op:'review',day,total,converted,callback:true},actor)

test('Attendee • 会议号、发言身份与重复投递分别核验',()=>{
  const data = {speaker_name:'许宁', speaker_uuid:'p-legal-03',speaker_user_uuid:'staff-03',timestamp_ms:Date.parse('2026-12-21T10:09:00+08:00'),
    transcription:{transcript:'更正一下，明天下午两点前给。'}}
  const event = {idempotency_key:'d106419a-0d24-4066-9eca-3b41ae571601',trigger:'transcript.update',bot_id:'meeting-demo-17',
    bot_metadata:{meetingId:'远川交付评审会-20261221'},data}
  assert.equal(meeting.decodeUtterance(event,false),null)
  assert.equal(meeting.decodeUtterance(event,true)?.line.speaker,'许宁')
  assert.equal(meeting.decodeUtterance({...event,data:{...data,speaker_user_uuid:null}},true)?.line.speaker,'待核身份')
  throws(()=>meeting.decodeUtterance({...event,bot_metadata:{meetingId:'另一场'}},true),400)
  throws(()=>meeting.decodeUtterance({...event,data:{...data,timestamp_ms:Date.parse('2026-12-21T10:18:00+08:00')}},true),400)
  const intake=meeting.ingestUtterance([],event,true)
  assert.equal(meeting.ingestUtterance(intake,event,true).length,1)
  assert.equal(meeting.ingestUtterance(intake,{...event,idempotency_key:'d106419a-0d24-4066-9eca-3b41ae571602'},true).length,1)
  throws(()=>meeting.ingestUtterance(intake,{...event,data:{...data,transcription:{transcript:'不同稿'}}},true),409)
})
test('会议 • 逐条接收，散会才建单，回调重放不增任务',()=>{
  let s=start({closed:false})
  for(let i=1;i<=4;i++) {
    s=mtg(s,'advance')
    assert.equal(s.decision,undefined)
    assert.equal(s.accepted.length,i)
  }
  s=mtg(s,'advance')
  const after=mtg(s,'redeliver')
  assert.equal(after.duplicates,1)
  assert.equal(after.accepted.length,4)
  assert.deepEqual(after.decision,s.decision)
  assert.equal(after.decision?.sales.status,'waiting')
})
for (const [sample,due] of [['standard','14:00'],['other','15:00'],['noCorrection','15:00'],['unrelated','14:00']]) {
  test('会议 • 只有承诺人能改期 / '+sample,()=>{
    const s=start({sample})
    assert.equal(s.decision?.legal.task?.due.slice(11,16),due)
    assert.deepEqual(s.decision?.legal.task?.evidence,due==='14:00'?['T2','T3']:['T2'])
    assert.equal(tick(s,'13:30').decision?.newReminders.length,due==='14:00'?1:0)
  })
}
test('会议 • 发言者未核或无人承诺时不自动分派',()=>{
  for (const sample of ['uncertain','unclear']) {
    const s=tick(start({sample}),'14:30')
    assert.equal(s.decision?.legal.status,'clarify')
    assert.equal(s.decision?.legal.task,undefined)
    assert.equal(s.decision?.newReminders.length,0)
  }
})
test('会议 • 主持人未许可时不存转写、不留承诺',()=>{
  const s=start({consent:false})
  assert.equal(s.accepted.length,0)
  assert.equal(meeting.view(s,'lin'),null)
  assert.equal(meeting.view(s,'legal'),null)
  assert.equal(s.decision?.legal.status,'blocked')
  assert.equal(s.decision?.sales.status,'blocked')
})
test('会议 • 只请销售时不替法务办事，移出后不再接收片段',()=>{
  const s=tick(start({legal:false}),'14:30')
  assert.equal(s.decision?.legal.task,undefined)
  assert.equal(s.decision?.sales.status,'waiting')
  assert.equal(s.decision?.newReminders.length,0)
  const p=mtg(mtg(start({closed:false}),'advance'),'remove',{role:'legal'})
  const q=mtg(p,'finish')
  assert.equal(meeting.view(q,'legal'),null)
  assert.equal(q.decision?.legal.status,'blocked')
  assert.equal(q.decision?.sales.status,'waiting')
})
test('会议 • 未交付只提醒许宁一次，重建工作区不重复',()=>{
  const s=tick(approve(grant(start(),'disclose')),'13:30')
  assert.equal(s.decision?.legal.status,'approved')
  assert.equal(s.decision?.sales.status,'waiting')
  assert.equal(s.decision?.newReminders[0]?.to,'许宁')
  const later=tick(s,'14:30')
  assert.equal(later.decision?.newReminders.length,0)
  assert.equal(later.snapshot.reminders.length,1)
  const delivered=grant(tick(grant(later,'draft'),'14:35'),'disclose',true)
  assert.equal(delivered.decision?.sales.status,'received')
  assert.equal(delivered.snapshot.reminders.length,1)
  assert.equal(delivered.decision?.sales.sent,false)
  throws(()=>tick(delivered,'13:30'),409)
})
test('会议 • 转交结论与私下拟稿各验权限',()=>{
  const approved = approve(start())
  assert.equal(approved.decision?.sales.status,'draft')
  assert.equal(approved.decision?.sales.sent,false)
  const noDraft=tick(grant(approved,'draft'),'13:30')
  assert.equal(noDraft.decision?.sales.status,'received')
  assert.equal(noDraft.decision?.newReminders.length,0)
  const noReceive=tick(grant(approved,'receive'),'13:30')
  assert.equal(noReceive.decision?.sales.status,'waiting')
  assert.equal(noReceive.decision?.newReminders.length,1)
  const noContract=tick(grant(approved,'readContract'),'13:30')
  assert.equal(noContract.decision?.legal.status,'needsContract')
  assert.equal(noContract.approvalFor,null)
  assert.equal(noContract.decision?.newReminders.length,1)
  throws(()=>approve(noContract),409)
  assert.equal(tick(grant(start(),'remind'),'14:30').decision?.newReminders.length,0)
})
test('会议 • 合同版本变化取消旧意见，补充协议只改第二批',()=>{
  const draft=mtg(approve(start()),'amend',{stage:'draft'})
  assert.match(draft.decision?.sales.draft ?? '',/确认变更/)
  const before=meeting.view(draft,'legal')
  assert.ok(before && !before.revoked)
  assert.match(before.clause!,/全部货物须在本周五/)
  const effective=mtg(draft,'amend',{stage:'effective'})
  assert.equal(effective.decision?.sales.draft,undefined)
  const after=meeting.view(effective,'legal')
  assert.ok(after && !after.revoked)
  assert.match(after.document!,/-v4$/)
  assert.match(after.clause!,/第一批.*原定.*第二批.*下周一/)
  assert.doesNotMatch(after.clause!,/全部货物须在本周五/)
  assert.equal(after.deadline,'下周一')
  throws(()=>approve(effective),409)
  const yes=mtg(effective,'approve',{document:'远川供货合同-v4'},'legal')
  assert.match(yes.decision?.sales.draft ?? '',/第一批安排不变/)
  assert.equal(tick(yes,'13:30').decision?.newReminders.length,0)
})
test('会议 • 本人已查阅后收紧分享或接收，隐藏内容且不重复催办',()=>{
  for (const key of ['disclose','receive']) {
    const ack=mtg(approve(start()),'acknowledge',{document:'远川供货合同-v3'},'lin')
    const hidden=tick(grant(ack,key),'13:30')
    const desk=meeting.view(hidden,actor)
    assert.ok(desk && !desk.revoked)
    assert.equal(desk.seen,true)
    assert.equal(desk.delivered,true)
    assert.equal(desk.notifiedAt,undefined)
    assert.deepEqual(desk.sales,{status:'restricted',sent:false})
    assert.equal(hidden.snapshot.reminders.length,0)
    const again=grant(hidden,key,true)
    assert.equal(again.seen,true)
    assert.equal(again.decision?.sales.status,'draft')
    const changed=mtg(mtg(again,'amend',{stage:'draft'}),'amend',{stage:'effective'})
    assert.equal(changed.seen,false)
    assert.equal(changed.decision?.newReminders.length,1)
    throws(()=>mtg(changed,'acknowledge',{document:'远川供货合同-v3'},'lin'),409)
    const approved=mtg(changed,'approve',{document:'远川供货合同-v4'},'legal')
    assert.equal(approved.seen,false)
  }
})
test('会议 • 销售不能读取内部底稿或替法务核准，撤权后一律停止',()=>{
  const s=approve(start())
  assert.doesNotMatch(JSON.stringify(meeting.view(s,'lin')),/internal|clause|grants|legal|第六条/)
  assert.doesNotMatch(JSON.stringify(meeting.view(s,'legal')),/"sales"|draftFor|林岚已查看/)
  throws(()=>mtg(s,'approve',{document:'远川供货合同-v3'},'lin'),403)
  throws(()=>mtg(s,'grant',{field:'draft',enabled:true},'lin'),403)
  throws(()=>mtg(s,'acknowledge',{document:'远川供货合同-v3'},'legal'),403)
  const stopped=mtg(s,'revoke')
  assert.equal(meeting.view(stopped,'lin'),null)
  assert.equal(meeting.view(stopped,'legal'),null)
  assert.doesNotMatch(JSON.stringify(meeting.view(stopped,actor)),/许宁|林岚|合同|提醒|转写|报价/)
  assert.equal(stopped.accepted.length,0)
  throws(()=>tick(stopped,'14:30'),409)
})

for (const [mode,status,lane,reads] of [
  ['base','verified','乙',1],['swap','verified','甲',1],['neither','skip',undefined,0],
  ['wait','wait','乙',1],['late','wait','乙',1],['delay','verified','乙',1],
  ['edit','recheck',undefined,1],['revoked','stop',undefined,1],
] as const) {
  test('报价 • 条款和供油商生效日 / '+mode,()=>{
    const d=price(mode).decision
    assert.equal(d.lane,lane)
    assert.equal(d.status,status)
    assert.equal(d.externalReads,reads)
    assert.equal(d.sendQuote,false)
    if(status==='verified') {
      assert.equal(d.delta,400)
      assert.equal(d.margin,800)
      assert.equal(d.notify,mode==='delay'?'digest':'owner')
      assert.ok(d.evidence?.includes('S8-v2'))
    }
    if(status==='wait') assert.equal(d.reviewAt,510)
  })
}
test('报价 • 同轮回调合并，重复回调与迟到定时器不再次查价',()=>{
  const ok=wake(price('wait'),'same')
  assert.equal(ok.queue?.runs,1)
  assert.equal(ok.decision.draft,true)
  assert.deepEqual(ok.decision.evidence,['D7','S8-v3','乙-v1','K9'])
  assert.deepEqual(wake(ok,'same'),ok)
  assert.deepEqual(wake(ok,'due'),ok)
  const single=wake(price('wait'),'internal')
  assert.equal(single.queue?.reviewAt,510)
  assert.deepEqual(wake(single,'internal'),single)
  assert.equal(wake(single,'vendor').queue?.runs,1)
  assert.equal(wake(single,'due').decision.status,'ask')
})
test('报价 • 缩小范围或叫停优先于到账事件',()=>{
  const narrowed=wake(price('wait'),'narrow')
  assert.deepEqual(narrowed.queue?.scope,['甲'])
  assert.equal(narrowed.queue?.revision,5)
  assert.equal(narrowed.queue?.reviewAt,null)
  assert.equal(narrowed.decision.notify,'none')
  assert.deepEqual(wake(narrowed,'same'),narrowed)
  const stopped=wake(price('wait'),'off')
  assert.equal(pricing.view(stopped,'lin'),null)
  assert.equal(pricing.view(price('revoked'),'lin'),null)
  throws(()=>wake(stopped,'same'),409)
})
test('报价 • 复查队列随拟稿权和本人核对结果更新',()=>{
  const enable=(s:ReturnType<typeof pricing.initial>,draft:boolean)=>pricing.apply(viaDB(s),{op:'grant',draft},actor)
  for (const initial of [price('wait'),price('late')]) {
    const withDraft=wake(initial,'same')
    assert.equal(withDraft.queue?.notice,'试算稿待核对')
    for (const noDraft of [enable(withDraft,false),wake(enable(initial,false),'same')]) {
      assert.equal(noDraft.decision.draft,false)
      assert.equal(noDraft.queue?.notice,'试算结果待核对')
      const stale=viaDB(noDraft)
      stale.queue!.notice='试算稿待核对'
      const projected=pricing.view(stale,'lin')
      assert.ok(projected && !projected.stopped)
      assert.equal(projected.queue?.notice,'试算结果待核对')
      const allowed=enable(noDraft,true)
      assert.equal(allowed.queue?.notice,'试算稿待核对')
      assert.equal(pricing.apply(allowed,{op:'review',revision:allowed.revision},'lin').queue?.notice,null)
    }
  }
})
test('报价 • 旧版作废，参数和审阅绑定修订，不向外发信',()=>{
  const rechecked=pricing.apply(price('edit'),{op:'refresh'},actor)
  assert.equal(rechecked.decision.status,'skip')
  const sample=pricing.apply(price('base'),{op:'estimate',liters:700,deltaFen:25},'lin')
  assert.equal(sample.decision.margin,1025)
  assert.equal(sample.decision.sendQuote,false)
  throws(()=>pricing.apply(sample,{op:'review',revision:1},'lin'),409)
  throws(()=>pricing.apply(sample,{op:'estimate',liters:5001,deltaFen:25},'lin'),400)
  const checked=pricing.apply(sample,{op:'review',revision:2},'lin')
  assert.equal(checked.reviewed,true)
  const locked=pricing.apply(checked,{op:'grant',draft:false},actor)
  assert.equal(locked.decision.draft,false)
  assert.equal(locked.reviewed,false)
  throws(()=>pricing.apply(locked,{op:'grant',draft:true},'lin'),403)
})

test('星核 • 同一占比曲线，分母和渠道引出三种调查方向',()=>{
  const events=scenario('event').result
  const other=scenario('base').result
  const organic=scenario('organic').result
  assert.deepEqual(events.sharePct,[10,12.5,20])
  assert.deepEqual(other.sharePct,events.sharePct)
  assert.deepEqual(organic.sharePct,events.sharePct)
  assert.equal(events.decision,'wait')
  assert.equal(other.decision,'check_other_regions')
  assert.equal(organic.decision,'verify')
  assert.equal(scenario('incomplete').result.decision,'incomplete')
  assert.equal(scenario('empty').result.decision,'hold')
  assert.equal(scenario('tie').result.decision,'hold')
})
test('星核 • 35 条登记只齐 34 条，补原窗口后仍缺就转人工',()=>{
  const partial=advance(market.initial(),34,14)
  const restored=advance(partial,34,14,31)
  assert.equal(partial.fair?.current.nextDay,31)
  assert.equal(restored.fair?.current.decision,'incomplete')
  assert.equal(restored.fair?.current.nextDay,undefined)
  assert.equal(restored.fair?.delivered,0)
  assert.doesNotMatch(JSON.stringify(market.view(restored,'boss')),/"converted"|14\/34|41.18%/)
  throws(()=>advance(restored,35,14,31),409)
  const full=advance(partial,35,14,31)
  assert.equal(full.fair?.delivered,1)
})
test('星核 • 回调与定时同到，重复批次与基线不发新提醒',()=>{
  const s=advance(market.initial(),35,14)
  assert.equal(s.fair?.current.coalesced,true)
  assert.equal(s.fair?.delivered,1)
  const again=market.apply(viaDB(s),{op:'replay'},actor)
  assert.equal(again.fair?.replayed,1)
  assert.equal(again.fair?.delivered,1)
  assert.equal(advance(market.initial(),35,7).fair?.delivered,0)
  assert.equal(advance(market.initial(),35,8).fair?.current.decision,'verify')
  throws(()=>advance(market.initial(),34,35),400)
})
test('星核 • 撤回转化读取不泄露已查结果，停止委托不能再补查',()=>{
  const checked=advance(market.initial(),35,14)
  const denied=market.apply(checked,{op:'deny'},actor)
  assert.equal(denied.fair?.current.decision,'request')
  assert.doesNotMatch(JSON.stringify(market.view(denied,'boss')),/"converted"|14\/35|40%/)
  const stopped=market.apply(denied,{op:'stop'},'boss')
  assert.deepEqual(market.view(stopped,'boss'),{stopped:true})
  throws(()=>advance(stopped,35,14),409)
  throws(()=>market.apply(stopped,{op:'sample',mode:'event'},'boss'),403)
})
test('星核 • 撤回转化查阅后移除批次，保留第 7、30 或 31 天的进度',()=>{
  const first=market.initial()
  const partial=advance(first,34,14)
  const manual=advance(partial,34,14,31)
  const closed=advance(partial,35,14,31)
  for (const [day,s] of [[7,first],[30,partial],[31,manual],[31,closed]] as const) {
    const denied=market.apply(viaDB(s),{op:'deny'},actor)
    const desk=market.view(denied,'boss')
    assert.ok(desk && !desk.stopped)
    assert.equal(desk.fair?.day,day)
    assert.equal(desk.fair?.total,undefined)
    assert.equal(desk.fair?.converted,undefined)
    assert.equal(denied.fair?.batch,undefined)
    assert.deepEqual(market.apply(viaDB(denied),{op:'deny'},actor),denied)
  }
})
test('星核 • 只外查公开词，撤销高版本优先，缺权限不做零需求结论',()=>{
  const checked=(source:string)=>market.apply(scenario('organic'),{op:'inspect',source},actor).check!
  assert.deepEqual(checked('verified').query,['东南亚','冷链仓储','招标公告','招聘原文'])
  assert.equal(checked('verified').accepted?.length,3)
  const revoked=checked('withdrawn')
  assert.deepEqual(revoked.accepted,[])
  assert.deepEqual(revoked.revoked,['SEA-17'])
  assert.equal(checked('denied').reads,0)
  assert.equal(checked('denied').accepted,undefined)
})
test('星核 • 规则校验时区分零值和缺失，不通过的规则不能试用',()=>{
  const blocked=market.apply(market.initial(),{op:'validate',rule:'zero'},actor)
  assert.deepEqual(blocked.test?.results.map(r=>r.passed),[true,false,true])
  throws(()=>market.apply(blocked,{op:'trial'},actor),409)
  const approved=market.apply(market.apply(blocked,{op:'validate',rule:'sync'},actor),{op:'trial'},'boss')
  assert.equal(approved.trial,'active')
  assert.equal(market.apply(approved,{op:'rollback'},'boss').trial,'rolled-back')
})
test('岗位隔离 • 其他部门拿不到任何案例字段，命令不得伪造身份',()=>{
  for (const role of ['guest','zhou','status']) {
    assert.equal(meeting.view(meeting.initial(),role),null)
    assert.equal(pricing.view(pricing.initial(),role),null)
    assert.equal(market.view(market.initial(),role),null)
  }
  throws(()=>meeting.apply(meeting.initial(),{op:'revoke',actor},'guest'),400)
  throws(()=>market.apply(market.initial(),{op:'stop'},'lin'),403)
  throws(()=>pricing.apply(pricing.initial(),{op:'estimate',liters:700,deltaFen:25},'boss'),403)
})
