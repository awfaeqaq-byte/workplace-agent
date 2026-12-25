import test from 'node:test'
import assert from 'node:assert/strict'
import {identify,deadlineOf,meetingDraft,nextCheck} from '../shared/meeting-desk.ts'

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
