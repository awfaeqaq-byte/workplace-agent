import assert from 'node:assert/strict'
import test from 'node:test'
import {desktopGesture} from '../src/desktop-navigation.ts'
import {allowedTools} from '../server/agent/loop.ts'

test('云电脑 · 有目标的浏览进入多步循环，单纯打开和问答仍走原路径',()=>{
  const current='在当前网页的搜索框输入教培，分别点开两条课程详情，对比单价'
  assert.deepEqual(desktopGesture(current,true,false,'v'),{op:'browse',goal:current,view:'v'})
  for(const goal of ['打开抖音，帮我看看最近教培都在宣传什么','在抖音搜教培，浏览两条结果，比较价格']){
    assert.deepEqual(desktopGesture(goal,false,false,''),{op:'browse',goal})
  }
  for(const goal of ['帮我看看抖音上最近的教培信息','在抖音连续看两条视频，总结文案','打开dy，搜索教培']){
    assert.deepEqual(desktopGesture(goal,false,false,''),{op:'browse',goal})
  }
  for(const goal of ['在当前网页的搜索框输入教培','在当前网页搜索框只输入教培','在抖音搜索教培但不要提交','在当前网页分别打开登录和报名表']){
    assert.notEqual(desktopGesture(goal,true,false,'v')?.op,'browse',goal)
  }
  assert.deepEqual(desktopGesture('打开抖音',false,false,''),{op:'site',url:'https://www.douyin.com/'})
  assert.deepEqual(desktopGesture('打开dy',false,false,''),{op:'site',url:'https://www.douyin.com/'})
  assert.equal(desktopGesture('下一条',true,true,'v')?.op,'feed')
  for(const goal of ['别打开抖音，帮我看课程','在当前网页搜索教培并付款','打开抖音后发私信','解释如何在抖音搜索课程','在当前网页下载全部课程','打开抖音，登录后点赞','在当前网页登录并搜索课程']){
    assert.notEqual(desktopGesture(goal,true,false,'v')?.op,'browse',goal)
  }
})

test('网页工具 · “分别点开”不是禁止点击，“别点开”仍须禁止',()=>{
  const tools=(goal:string)=>allowedTools(goal,'https://course.test/',[],[],12)
  const list=tools('在当前网页的搜索框输入教培，分别点开两条课程详情，对比单价')
  assert.ok(list.includes('click'))
  assert.ok(list.includes('fill'))
  assert.ok(!tools('在当前网页查找教培，别点开课程').includes('click'))
})
