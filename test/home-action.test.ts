import assert from 'node:assert/strict'
import test from 'node:test'
import {homeAction,runtimeView,runtimeQuery,workFromLink} from '../src/home-action.ts'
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

test('任务进度只匹配独立的查看请求，保留事项、定时要求和普通问题的原有路由',()=>{
  for(const text of ['任务进度','看看我的任务','你现在在忙什么？','我的任务进度怎么样了','你在做什么','现在有哪些任务在跑','查看进行中的任务','帮我看看后台任务','你刚刚做了什么？',
    '有哪些任务正在运行？','看看你在忙啥','查看正在运行的任务','帮我查一下我的任务进度','现在有什么后台任务','我的任务完成了吗？'])
    assert.equal(runtimeQuery(text),true,text)
  for(const text of ['我的事项','看看我的待办','帮我写一份任务进度报告','怎么做任务进度页面','取消我的任务','不要看任务进度','每天查一下任务进度','帮我问 @销售 你在忙什么','会议纪要：你在忙什么','任务进度 https://example.org','我的任务是打开网页'])
    assert.equal(runtimeQuery(text),false,text)
})

test('主页 · 只把工作台里的任务链接映射为对应的跟进或执行详情',()=>{
  const record='cd9abffd-1704-4c88-9efe-f8ca896be61c'
  assert.deepEqual(workFromLink('#/meeting-desk?invitation='+record,'邀请'),{kind:'meeting',record,goal:'邀请'})
  for(const href of ['#/meeting-desk','#/meeting-desk?invitation=bad','#/meeting-desk?invitation='+record+'&accept=1','#/meeting-desk?invitation='+record+'?op=accept'])
    assert.equal(workFromLink(href,'邀请'),undefined)
  assert.deepEqual(workFromLink('#/studio?run='+record,'停机统计'),{kind:'studio',record,goal:'停机统计'})
  assert.equal(workFromLink('#/live?job='+record,'报价')?.record,record)
  assert.deepEqual(workFromLink('#/studio?watch='+record,'换新报价'),{kind:'calculation',record,goal:'换新报价'})
  assert.deepEqual(workFromLink('#/bridge?action='+record,'回执'),{kind:'receipt',record,goal:'回执'})
  for(const href of ['#/bridge?action=broken','#/bridge?action='+record+'&action='+record,'#/bridge?action='+record+'&approve=1'])
    assert.equal(workFromLink(href,'回执'),undefined)
  assert.deepEqual(workFromLink('#/handoff?peers=1&ticket='+record,'小组'),{kind:'peers',record,goal:'小组'})
  assert.deepEqual(workFromLink('#/handoff?ticket='+record,'岗位'),{kind:'handoff',record,goal:'岗位'})
  for(const href of ['#/handoff?ticket=broken','#/handoff?job='+record,'#/live?job=missing','#/studio?watch='+record+'&stop=1','#/studio?watch='+record+'&run='+record,'#/studio?watch=broken','#/studio?watch='+record+'&watch='+record,'#/bridge?run='+record,'https://example.org/#/live?job='+record])
    assert.equal(workFromLink(href,'处理'),undefined)
})

test('对话里的进度、协作、记忆和未办结事项只接受单独问句',()=>{
  for(const text of ['我还有哪些事没做完？','我还有什么没处理完','我还有什么没做','我还有什么没处理','还有哪些任务没有完成？','未办结事项'])
    assert.equal(runtimeView(text),'pending',text)
  for(const text of ['我的长期记忆','你记住了哪些','你都记住了我哪些事','看看你记住了什么','你还记得我什么？','请帮我查看我的记忆'])
    assert.equal(runtimeView(text),'recall',text)
  for(const text of ['谁回复了我？','我的协作','看看小组委托进度','管家协作进度'])
    assert.equal(runtimeView(text),'cooperation',text)
  for(const text of ['你在忙什么','任务进度'])assert.equal(runtimeView(text),'tasks')
  for(const text of ['不要看我的记忆','告诉 @同事 谁回复了我','转发我的记忆','“我的协作”','我还有什么没做完？帮我催他','我的事项','根据我的记忆写周报','帮我查一下会议里的任务进度','我的记忆 https://example.org','删除我的记忆'])
    assert.equal(runtimeView(text),undefined,text)
})

test('主页由 Agent 处理自由输入，只有面板入口使用本地快捷方式',()=>{
  for(const text of ['观察一下B站首页','核对一下当前网页的数据','帮我分析价格表格','每天跟进课程报价']){
    assert.equal(homeAction(text,true),undefined)
  }
  assert.equal(homeAction('打开主动调查',true)?.kind,'watch')
})
