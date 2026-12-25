import {test} from 'node:test'
import assert from 'node:assert/strict'
import {statements,dayAt} from '../shared/meeting-room.ts'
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
