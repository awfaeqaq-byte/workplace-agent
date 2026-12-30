import {test} from 'node:test'
import assert from 'node:assert/strict'
import {offerDesktop,selectedGesture} from '../src/desktop-tool.ts'

const thread=crypto.randomUUID(),view=crypto.randomUUID(),proposal=crypto.randomUUID()
test('主对话只提供当前环境，措辞和平台不改变工具集',()=>{
  for(const goal of ['打开bilibili看看','都有啥','我让你点个视频看看','b站首页都有啥呗','上一条','介绍下抖音','你好']){
    const offer=offerDesktop(goal,view,thread)!
    assert.deepEqual(offer.context,{thread,view})
    assert.equal(offer.goal,goal)
    assert.deepEqual(selectedGesture(offer,null),null)
    const choice={op:'agent',action:'read',view,proposal}
    assert.deepEqual(selectedGesture(offer,choice),choice)
    for(const op of ['plan','files','watch','studio'])assert.deepEqual(selectedGesture(offer,{op}),{op})
    assert.deepEqual(selectedGesture(offer,{op:'ask',reply:'哪个？'}),{op:'ask',reply:'哪个？'})
  }
  assert.deepEqual(offerDesktop('我是谁',view,thread,'prompt')?.context,{thread,view,promptImage:true})
  assert.deepEqual(offerDesktop('看看图','',thread,true)?.context,{thread,image:true})
  assert.deepEqual(offerDesktop('看看图','',thread)?.context,{thread})
  assert.equal(offerDesktop('','',thread),undefined)
  assert.ok(offerDesktop('打开 B 站\n点开第一个视频','',thread))
  assert.equal(offerDesktop('a'.repeat(2001),'',thread),undefined)
})
test('只有当前画面对应的跟进草稿能带入不含私密参数的公开网址',()=>{
  const offer=offerDesktop('每天帮我盯这个页面',view,thread)!
  const hint={op:'watch',suggestedUrl:'https://catalog.example.org/product/42'}
  assert.deepEqual(selectedGesture(offer,hint),hint)
  assert.throws(()=>selectedGesture(offerDesktop(offer.goal,'',thread)!,hint))
  for(const patch of [{op:'studio'},{op:'agent'},{confirmed:true},{suggestedUrl:'https://u:p@catalog.example.org/'},
    {suggestedUrl:'http://127.0.0.1/'},{suggestedUrl:hint.suggestedUrl+'?token=x'},{suggestedUrl:hint.suggestedUrl+'#session'}])
    assert.throws(()=>selectedGesture(offer,{...hint,...patch}))
})
test('不能替换提议、画面或混入命令和额外授权',()=>{
  const offer=offerDesktop('看看',view,thread)!
  const base={op:'agent',action:'read',view,proposal}
  for(const patch of [{op:'feed'},{view:crypto.randomUUID()},{proposal:'bad'},{command:'test'},{url:'https://example.com'},{image:true},{action:'finish'},{action:'bogus'}])
    assert.throws(()=>selectedGesture(offer,{...base,...patch}))
  for(const invalid of [{op:'ask',reply:''},{op:'plan',command:'whoami'},false,{},undefined])
    assert.throws(()=>selectedGesture(offer,invalid))
  const initial=offerDesktop('打开B站','',thread)!
  const choice={op:'agent',action:'open',proposal}
  assert.deepEqual(selectedGesture(initial,choice),choice)
  assert.throws(()=>selectedGesture(initial,base))
})
