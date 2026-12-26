import test from 'node:test'
import assert from 'node:assert/strict'
import {planGoal,containsPrivateGoal,chatEntry,reviewEntry,simpleReviewAddress} from '../src/workbench-intent.ts'
import {bindWorkspace,invalidateWorkspace,pendingDraft} from '../src/workspace-intent.ts'

test('工作台入口 · 首屏渲染可重试，只有实际挂载的页面才能签收自己的草稿',t=>{
  let now=500
  t.mock.method(Date,'now',()=>now)
  bindWorkspace('finance','local-a')
  const pending=pendingDraft<string>()
  pending.offer('按产线统计停机分钟')
  const first=pending.peek()
  assert.ok(first)
  assert.equal(pending.peek(),first)
  assert.equal(pending.peek()?.value,'按产线统计停机分钟')
  pending.offer(first.value)
  pending.consume(first)
  const second=pending.peek()
  assert.ok(second)
  assert.notEqual(first,second)
  pending.consume(second)
  pending.consume(second)
  assert.equal(pending.peek(),undefined)
  pending.offer('另一张草稿')
  now+=30001
  assert.equal(pending.peek(),undefined)
  pending.offer('设备 A')
  const old=pending.peek()!
  bindWorkspace('finance','local-b')
  assert.equal(pending.peek(),undefined)
  pending.offer('设备 B')
  pending.consume(old)
  assert.equal(pending.take(),'设备 B')
  invalidateWorkspace()
  pending.offer('已离线')
  assert.equal(pending.peek(),undefined)
})

test('工作台入口 · 显式委托优先，自动识别听会、写作、公开网页和长期复查',()=>{
  assert.deepEqual(planGoal('开网页搜bilibili','auto',true),{kind:'chat',web:true})
  assert.deepEqual(planGoal('帮我起草一封商务回信','auto',true),{kind:'chat',web:false})
  assert.deepEqual(planGoal('怎么开网页搜bilibili？','auto',true),{kind:'chat',web:false})
  assert.equal(planGoal('总结会议：\n林岚：明天上午要核对库存','auto',true).kind,'meeting')
  assert.equal(planGoal('帮我把录音转成会议纪要','auto',true).kind,'meeting')
  assert.equal(planGoal('在 B 站搜机械臂','studio',true).kind,'studio')
  assert.equal(planGoal('按产线汇总停机分钟','auto',true).kind,'studio')
  assert.equal(planGoal('每天跟进机械臂最新报价','auto',true).kind,'live')
  assert.equal(planGoal('每周跟进采购政策','studio',true).kind,'studio')
  assert.equal(planGoal('开会','live',true).kind,'live')
  assert.equal(planGoal('','auto',true).kind,'disabled')
})

test('工作台入口 · 邀请只进会议页，其他模式和凭证字段不接收访问口令',()=>{
  const link='https://meeting.tencent.com/dm/X1?pwd=example'
  assert.equal(planGoal('邀请你加入会议 '+link,'auto',false).kind,'meeting')
  assert(containsPrivateGoal(link))
  assert.equal(planGoal(link,'studio',true).kind,'disabled')
  assert.equal(planGoal(link,'live',true).kind,'disabled')
  for(const s of ['会议号 123456789','会议密码 98765','打开 https://example.org/?token=dummy',link+' '+link]){
    assert(containsPrivateGoal(s))
    assert.equal(simpleReviewAddress(s),undefined)
    assert.equal(planGoal(s,'auto',true).kind,'disabled')
  }
})

test('工作台入口 · 无对话权限的岗位仅带入一个公开网址，不拆分复合命令',()=>{
  const one='开网页搜bilibili'
  assert.deepEqual(planGoal(one,'auto',false),{kind:'review',address:'https://www.bilibili.com/'})
  assert.equal(simpleReviewAddress('打开 https://example.org/，保存为 核对.txt'),undefined)
  assert.equal(simpleReviewAddress('打开第一条并读取标题和正文'),undefined)
  assert.equal(simpleReviewAddress('不要打开网页搜 bilibili'),undefined)
  assert.equal(simpleReviewAddress('告诉我怎样在浏览器打开网站'),undefined)
  assert.equal(simpleReviewAddress('在 B 站搜索机械臂'), 'https://search.bilibili.com/all?keyword='+encodeURIComponent('机械臂'))
})

test('工作台入口 · 无外发的单次草稿绑定身份和设备，失效后不可复用',()=>{
  bindWorkspace('one','local-a')
  chatEntry.offer({text:'请给我写一封信'})
  assert.equal(chatEntry.take()?.text,'请给我写一封信')
  assert.equal(chatEntry.take(),undefined)
  chatEntry.offer({text:'请起草一封信'})
  reviewEntry.offer({address:'https://example.org/'})
  bindWorkspace('one','local-b')
  assert.equal(chatEntry.take(),undefined)
  assert.equal(reviewEntry.take(),undefined)
  invalidateWorkspace()
})
