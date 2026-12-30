import assert from 'node:assert/strict'
import {test} from 'node:test'
import {planGoal} from '../src/workbench-intent.ts'
import {peerIntent,peerRecipient,peerText} from '../src/peer-intent.ts'
import {judgePeer} from '../server/peers/judgment.ts'

test('委托 · 收件人只按当前小组代号精确匹配，不推测人名或替用户选唯一队友',()=>{
  const ask=peerIntent('帮我问一下 Harness，接口进度如何？')!
  assert.deepEqual(ask,{kind:'ask',target:'Harness',body:'接口进度如何？'})
  assert.equal(peerRecipient(ask,['harness','harness-pro']),'harness')
  assert.equal(peerRecipient(ask,['harness-pro']),'')
  const cn=peerIntent('帮我问一下庄耀明，Harness 那边开发到什么程度了，看看会不会影响我的 Runtime 对接。')!
  assert.equal(cn.target,'庄耀明')
  assert.equal(peerRecipient(cn,['harness']),'')
  assert.equal(cn.body,'Harness 那边开发到什么程度了，看看会不会影响我的 Runtime 对接。')
})
test('委托 · 支持明确点名、@、追问形式，不截断待编辑的正文',()=>{
  for(const q of ['@alice，查一下对接风险','向 @alice 查一下对接风险','请帮我问问 Alice 查一下对接风险','请 @alice 查一下对接风险','帮我问下alice查一下对接风险'])
    assert.deepEqual(peerIntent(q),{kind:'ask',target:/Alice/.test(q)?'Alice':'alice',body:'查一下对接风险'},q)
  for(const q of ['让 @alice 查一下对接风险','委托 alice 的管家：查一下对接风险','交给 alice 查一下对接风险'])
    assert.deepEqual(peerIntent(q),{kind:'task',target:'alice',body:'查一下对接风险'},q)
  assert.deepEqual(peerIntent('问一下 @dev_1-a：\n进度？\n还缺什么？'),{kind:'ask',target:'dev_1-a',body:'进度？\n还缺什么？'})
  assert.equal(peerIntent('@alice '+ '查'.repeat(400))?.body.length,400)
  assert.equal(peerText(' 查询已完成的任务 ','task'),'【委托】查询已完成的任务')
  assert.equal(peerText('【委托】进度','task'),'【委托】进度')
})
test('主页 · 点名提问与私聊保留同一语义，只有明确的委托才进入人工处理',()=>{
  for(const line of ['问一下 harness 你是谁','帮我询问 @harness，你是谁','@harness 你是谁','帮我问问 harness 的管家：你是谁']){
    const intent=peerIntent(line)!
    const body=peerText(intent.body,intent.kind)
    assert.equal(body,'你是谁')
    assert.equal(judgePeer(body,'question',intent.target).kind,'identity')
  }
  for(const line of ['委托 harness 你是谁','@harness 【委托】你是谁']){
    const intent=peerIntent(line)!
    assert.equal(intent.kind,'task')
    const body=peerText(intent.body,intent.kind)
    assert.equal(body,'【委托】你是谁')
    assert.equal(judgePeer(body,'question',intent.target).kind,'review')
  }
  assert.equal(peerText('  委托是怎么处理的？  ','ask'),'委托是怎么处理的？')
})
test('委托 · 仅识别直接交代，不接管一般聊天、邮箱、会议凭据、引述与否定',()=>{
  for(const q of ['','问题是，能行吗？','问题来了，接下来如何做？','让用户登录，打开首页','让浏览器，搜索资料','让我想想，你先继续','请问，如何调用接口','请问 Python 的类型系统是什么？','我想问一下 Python 的语法','帮我搜索 harness 的接口文档','帮我找一下 git 仓库','发给 alice@company.com','请帮我问一下 alice@example.org，进度怎样','请不要让 @alice 查进度','如果要问 @alice，怎么问？','翻译：让 @alice 查一下对接风险','“帮我问一下 harness，进度如何”','给 @alice 写邮件','让用户可以登录','@1bad 更新一下','@alice 查看会议号 12345678','@alice 请参加会议 https://meet.google.com/abc-defg-hij','帮我问一下明天会下雨吗？','让我们 开始吧','让 AI 帮忙写一段文字','帮我问一下 1234，进度如何','@alice.one 进度','请问你能看到我的 @alice 吗'])
    assert.equal(peerIntent(q),undefined,q)
})

test('主页只带入委托草稿，显式任务模式仍优先',()=>{
  const goal='让 @alice 每天核对一下接口进度'
  assert.deepEqual(planGoal(goal,'auto',true),{kind:'chat',web:false})
  assert.equal(planGoal(goal,'studio',true).kind,'studio')
  assert.equal(planGoal(goal,'live',true).kind,'live')
  assert.notEqual(planGoal(goal,'auto',false).kind,'chat')
  assert.equal(planGoal('@alice 检查 https://example.org/?token=hidden','auto',true).kind,'disabled')
})
