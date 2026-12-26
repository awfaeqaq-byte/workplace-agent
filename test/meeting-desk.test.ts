import test from 'node:test'
import assert from 'node:assert/strict'
import {identify,deadlineOf,meetingDraft,nextCheck,matchMeetingDuties} from '../shared/meeting-desk.ts'

const day='2026-12-21'
test('会议 · 客户请求不算承诺，原承诺人改期保留两段证据，销售仍需等待',()=>{
  const items=identify('林岚：能不能挪到下周一？\n许宁：我来核对合同，明天下午三点前给林岚意见。\n许宁：更正一下，明天下午两点前给。\n林岚：收到意见后我来回客户，先别往外发。',day)
  assert.equal(items.length,3)
  const [ask,legal,sales]=items
  assert.equal(ask.kind,'question')
  assert.equal(legal.kind,'revised')
  assert.equal(legal.owner,'许宁')
  assert.equal(legal.due,'2026-12-22T14:00')
  assert.deepEqual(legal.quotes.map(q=>q.line),[2,3])
  assert.match(sales.condition,/收到意见后/)
  assert.match(sales.condition,/先别往外发/)
  assert.match(nextCheck(legal),/生效合同/)
  const draft=meetingDraft(legal,'meeting1',day)
  assert.equal(draft.reviewAt,new Date('2026-12-22T14:00').toISOString())
  assert.match(draft.notes,/下午三点/)
  assert.match(draft.notes,/下午两点/)
  assert.doesNotMatch(draft.notes,/回客户|能不能/)
  assert.doesNotMatch(draft.goal,/三点/)
})
test('会议 · 他人提议、发言人未知、多条事项未指明目标均不覆盖原承诺',()=>{
  const list=identify('许宁：我来核对合同，明天15:00前给意见。\n林岚：改成14:00。\n许宁：我负责整理清单。\n许宁：更正到下午两点。\n我来整理销售数据。',day)
  assert.equal(list[0].due,'2026-12-22T15:00')
  assert.equal(list[1].kind,'change')
  assert.equal(list[3].kind,'change')
  assert.equal(list[4].owner,'')
})
test('会议 · 定向取消只影响本人事项，否定句和重复字幕不会创建新承诺',()=>{
  const list=identify('李明：我来整理报价。\n李明：我来整理报价。\n李明：我负责准备清单。\n李明：取消报价安排。\n李明：我不会提交发票。\n李明：不取消清单。',day)
  assert.equal(list.length,2)
  assert.equal(list[0].kind,'cancelled')
  assert.equal(list[1].kind,'commitment')
})
test('会议 · VTT 发言人，SRT 时间戳，受托人和期限',()=>{
  const list=identify('WEBVTT\n\n00:01.000 --> 00:04.000\n<v 许宁>我会提交意见。</v>\n\n2\n00:00:05,000 --> 00:00:07,000\n周恺：由张三负责，下周三17:20前提交方案。',day)
  assert.equal(list[0].owner,'许宁')
  assert.equal(list[0].quotes[0].time,'00:01')
  assert.equal(list[1].owner,'张三')
  assert.equal(list[1].due,'2026-12-30T17:20')
})
test('会议 · 不凭空补齐不确定、无时间、无效日历日期和模糊两点',()=>{
  assert.equal(deadlineOf('下午三点半',day).due,'2026-12-21T15:30')
  assert.equal(deadlineOf('周三',day).due,'')
  assert.equal(deadlineOf('暂定明天 14:30',day).due,'')
  assert.equal(deadlineOf('2027-02-30 11:00',day).due,'')
  assert.equal(deadlineOf('明天两点',day).due,'')
  assert.throws(()=>identify('话'.repeat(30001),day))
})
test('会议 · 同一行切换发言人，指派与本人承诺分开',()=>{
  const list=identify('林岚：由张三负责明天提交报价。许宁：我会今天核对合同；林岚：我来整理清单。',day)
  assert.deepEqual(list.map(item=>item.owner),['张三','许宁','林岚'])
  assert.deepEqual(list.map(item=>item.kind),['question','commitment','commitment'])
})

const original='王明：我会明天上午九点核对报价。'
const corrected=original+'\n王明：报价改到明天下午三点。'
const another='许宁：我来核对合同，明天上午十点给意见。'
const duty=(text:string,id='1-0')=>({
  status:'active',notes:meetingDraft({...identify(text,day)[0],id},'room',day).notes
})
test('会议 · 已建职责按场次和首句匹配，旧行号被占用或同一句移行都不串单',()=>{
  for(const id of ['1-0','de35ca2f-a853-4319-abe1-8dd168cf2fd5']){
    const job=duty(corrected,id)
    const items=identify(another+'\n'+corrected,day)
    const [first,second]=matchMeetingDuties(items,'room',day,[job])
    assert.equal(first.running,undefined)
    assert.equal(first.ambiguous,false)
    assert.equal(second.running,job)
    assert.equal(second.revised,false)
    assert.equal(second.ambiguous,false)
    assert.equal(matchMeetingDuties(items,'other',day,[job])[1].running,undefined)
    assert.equal(matchMeetingDuties(items,'room','2026-12-22',[job])[1].revised,true)
  }
})
test('会议 · 增删或替换改期发言必须重新提示，原职责不因移行重复建立',()=>{
  for(const [before,after] of [[original,corrected],[corrected,original],[corrected,corrected.replace('三点','四点')]]){
    const job=duty(before)
    const [match]=matchMeetingDuties(identify('开场\n'+after,day),'room',day,[job])
    assert.equal(match.running,job)
    assert.equal(match.revised,true)
  }
})
test('会议 · 证据不完整、原话被替换、同一原话已建两条或对应不唯一时阻止直接操作',()=>{
  const job=duty(original)
  const item=identify(original,day)[0]
  for(const [items,jobs] of [
    [[item],[{...job,notes:job.notes.split('\n').slice(0,-1).join('\n')}]],
    [[item],[{...job,notes:'补充核查说明\n'+job.notes}]],
    [[item],[{...job,notes:job.notes+'\n'+duty(another).notes}]],
    [identify(another,day),[job]],
    [[item],[job,duty(original,'4-0')]],
    [[item,{...item,id:'2-0'}],[job]]
  ] as const){
    for(const match of matchMeetingDuties(items,'room',day,jobs)){
      assert.ok(match.ambiguous)
      assert.equal(match.running,undefined)
    }
  }
  const [past]=matchMeetingDuties([item],'room',day,[{...job,status:'paused'},{...job,status:'revoked'}])
  assert.equal(past.running,undefined)
  assert.equal(past.ambiguous,false)
  assert.equal(past.related.length,2)
})

test('会议 · 甲乙方、货号、地区和对象不一致，不合并改期证据',()=>{
  for(const [first,next] of [['甲方合同','乙方合同'],['A1合同','B3合同'],['合同A1','合同B3'],['华东库存','华南库存'],['合同','新订单']]){
    const items=identify('李工：我明天下午三点核对'+first+'。\n李工：'+next+'核对改到后天下午五点。',day)
    assert.equal(items[0].due,'2026-12-22T15:00',first)
    assert.equal(items[1]?.kind,'change',next)
  }
  const valid=identify('李工：我明天下午三点核对甲方合同。\n李工：甲方合同核对从明天改到后天下午五点。',day)
  assert.equal(valid[0].due,'2026-12-23T17:00')
  assert.equal(valid[0].deadline,'后天下午五点')
  assert.equal(deadlineOf('合同核对从周一改到周三下午五点。',day).due,'2026-12-23T17:00')
  assert.equal(deadlineOf('我明天或后天下午三点核对合同。',day).due,'')
})
test('会议 · 明早和今晚相对会议日期计算，不叠加被改掉的日期',()=>{
  for(const [when,due] of [['明早九点','2026-12-22T09:00'],['今晚八点','2026-12-21T20:00'],['明晚六点','2026-12-22T18:00']]){
    const [item]=identify('李工：我后天下午三点核对合同。\n李工：合同改到'+when+'。',day)
    assert.equal(item.due,due,when)
  }
})
test('会议 · 再次承诺同一工作后也能再次撤回，否定和询问不能撤销',()=>{
  const promise='李工：我明天下午三点核对合同。\n'
  const cancel='李工：撤回核对合同的安排。\n'
  assert.deepEqual(identify((promise+cancel).repeat(2),day).map(x=>x.kind),['cancelled','cancelled'])
  for(const phrase of ['没有撤回合同安排。','别撤回合同安排。','暂不撤销合同核查。','能否撤回合同安排？']){
    assert.equal(identify(promise+'李工：'+phrase,day)[0].kind,'commitment',phrase)
  }
})

test('会议 · 会中自动提醒与会后原话一一匹配，其他问题仍可核对',()=>{
  const raw='李工：我明天下午三点核对库存。\n赵工：请问能否调整报价？'
  const items=identify(raw,day)
  assert.equal(items.length,2)
  const job={id:'first',status:'active',notes:'会议核查 desk/first\n提醒时间（北京时间） 2026-12-22 15:00\n李工　我明天下午三点核对库存。'}
  const match=(tasks:typeof job[],input=items)=>matchMeetingDuties(input,'desk',day,tasks,1)
  const [done,todo]=match([job])
  assert.equal(done.running?.id,job.id)
  assert.equal(done.revised,false)
  assert.equal(todo.ambiguous,false)
  assert.equal(todo.running,undefined)
  assert.equal(match([])[0].ambiguous,true)
  assert.equal(match([{...job,id:'unexpected'}])[0].ambiguous,true)
  assert.equal(match([{...job,status:'paused'}])[0].running,undefined)
  assert.equal(match([job],identify(raw+'\n李工：库存改到后天下午五点。',day))[0].revised,true)
})
