import assert from 'node:assert/strict'
import test from 'node:test'
import {homeAction,workFromLink} from '../src/home-action.ts'
import {peerIntent} from '../src/peer-intent.ts'

test('主页 · 识别本轮提问，保留原文供核对',()=>{
  const cases={
    watch:['帮我盯一下二号线机械臂的运行情况，结合最新报价评估是否值得更换。','每天复查采购公告，发现中标结果时提醒我。','主动调查','请帮我主动调查一下机械臂的报价'],
    studio:['按产线汇总停机分钟，看看哪条产线停机最久。','帮我分析一下销售报表'],
    meeting:['帮我整理会议纪要，找出负责人和截止时间。','参加会议','整理会议纪要：林岚：我明天下午核实合同。','https://meeting.tencent.com/dm/X1?pwd=example'],
    peers:['小组管家','委托队友'],
    progress:['今天有哪些待办事项？','看看我的事项','打开任务列表'],
  }
  for(const [kind,items] of Object.entries(cases))for(const goal of items){
    assert.deepEqual(homeAction(' '+goal+' '),{kind,goal},goal)
  }
  assert.equal(homeAction('工作简报')?.period,'recent')
  assert.equal(homeAction('昨晚你在后台查了什么？')?.period,'night')
  assert.equal(homeAction('今日简报')?.period,'today')
})

test('主页 · 委托保留单独的收件人预览，浏览、普通问答和否定请求不触发任务',()=>{
  const ask='帮我问一下 @harness，接口联调还有哪些阻塞项？'
  assert.equal(peerIntent(ask)?.target,'harness')
  for(const text of [ask,'帮我看看小红书上的教培信息','打开哔哩哔哩，搜索工业机械臂。','帮我写一封询价邮件，问清机械臂单价、交期和维保条款。',
    '如何分析工作表？','不要监控生产数据','取消跟进设备价格','分析数据是什么意思？','解释“每天复查公告”','请先别整理会议纪要',
    '监控 https://example.org/?token=dummy','每天跟踪会议号 123456789','帮我汇总表格'+'甲'.repeat(601)]){
    assert.equal(homeAction(text),undefined,text)
  }
})

test('主页 · 只把工作台里的任务链接映射为对应的跟进或执行详情',()=>{
  const record='cd9abffd-1704-4c88-9efe-f8ca896be61c'
  assert.deepEqual(workFromLink('#/studio?run='+record,'停机统计'),{kind:'studio',record,goal:'停机统计'})
  assert.equal(workFromLink('#/live?job='+record,'报价')?.record,record)
  for(const href of ['#/live?job=missing','#/studio?watch='+record,'#/bridge?run='+record,'https://example.org/#/live?job='+record])
    assert.equal(workFromLink(href,'处理'),undefined)
})
