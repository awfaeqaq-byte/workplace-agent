import test from 'node:test'
import assert from 'node:assert/strict'
import {chooseDesktop,agentDecision} from '../server/desktop/choice.ts'
import {agentActions} from '../server/desktop/agent-protocol.ts'
import type {codexGenerate} from '../server/chat/codex.ts'

const signal=new AbortController().signal
const view='old-paired-page-handle'
const context={host:'www.bilibili.com',live:true}
const reply=(action:string,target=''):typeof codexGenerate=>async()=>JSON.stringify({action,target})
const never:typeof codexGenerate=async()=>assert.fail('不应调用模型')

test('同一个主 Agent 处理首页、口语、省略主语和普通对话，每次均有完整工具目录',async()=>{
  let schema=''
  for(const goal of ['打开bilibili看看','都有啥','b站首页都有啥呗','我让你点个视频看看','打开当前网页第一个视频链接','下一条','刷个抖音看看','写个散文','你好','我咋没看见']){
    assert.equal(await chooseDesktop(goal,context,signal,async(messages,opts)=>{
      const encoded=JSON.stringify(opts.jsonSchema)
      schema||=encoded
      assert.equal(encoded,schema)
      const options=(opts.jsonSchema as {properties:{action:{enum:string[]}}}).properties.action.enum
      assert.deepEqual(options,[...agentActions])
      for(const name of ['read','click','open','scroll','search','files','terminal','screenshot','none'] as const)assert.ok(options.includes(name))
      assert.equal(opts.strictOutput,true)
      assert.equal(JSON.parse(messages[1].content).goal,goal)
      assert.equal(opts.image,undefined)
      assert.ok(!JSON.stringify(messages).includes(view))
      return '{"action":"none","target":""}'
    }),null)
  }
})

test('模型自行请求读取、点击与打开，执行端只绑定出处可信的站点和当前页',async()=>{
  for(const [goal,platform,url] of [
    ['打开bilibili看看','哔哩哔哩','https://www.bilibili.com/'],['刷个抖音看看','抖音','https://www.douyin.com/'],
    ['在小红书瞅瞅','小红书','https://www.xiaohongshu.com/'],['百度有啥','百度','https://www.baidu.com/'],
    ['去维基百科','维基百科','https://zh.wikipedia.org/'],['看看必应','必应','https://www.bing.com/'],
  ])assert.deepEqual(await chooseDesktop(goal,{},signal,reply('open',platform)),{action:'open',target:url})
  for(const goal of ['我让你点个视频看看','都有啥','第一条怎样','这样行吗']){
    for(const action of ['read','click'])assert.deepEqual(await chooseDesktop(goal,context,signal,reply(action)),{action,target:''})
  }
  for(const [goal,action,target] of [['刷个抖音看看','open','百度'],['看看百度','open','http://localhost'],['我让你点个视频看看','click','@e1'],
    ['看看课程','search','不相关'],['看看','run','ls'],['看看','read','凭据'],['再看看','screenshot','']])
    await assert.rejects(chooseDesktop(goal,context,signal,reply(action,target)))
  for(const goal of ['','口令:secret','验证码：456789','抖音'+('x'.repeat(2001))])assert.equal(await chooseDesktop(goal,{},signal,never),null)
  await assert.rejects(chooseDesktop('换一个视频',context,AbortSignal.abort(),never),{name:'AbortError'})
  const stop=new AbortController()
  await assert.rejects(chooseDesktop('你再看看',context,stop.signal,async()=>{stop.abort();return '{"action":"read","target":""}'}),{name:'AbortError'})
})

test('工具返回后模型看到当前页面、步骤、上一轮目标；只有绑定当前页面的引用才可点击',async()=>{
  const goal='我让你点个视频看看'
  const state={page:{state:'seen' as const,host:'www.bilibili.com',title:'首页',text:'课表',links:[{ref:'@e23',label:'一节课'}]},
    history:[{call:{action:'read' as const,target:''},result:'看到了页面'}],remaining:5}
  const choose=agentDecision(goal,{...context,recent:[{goal:'都有啥',result:'首页有课程'}]},async messages=>{
    const input=JSON.parse(messages[1].content)
    assert.equal(input.goal,goal)
    assert.equal(input.page.links[0].ref,'@e23')
    assert.equal(input.history[0].result,'看到了页面')
    assert.equal(input.context.recent[0].goal,'都有啥')
    return '{"action":"click","target":"@e23"}'
  })
  assert.deepEqual(await choose(state,signal),{action:'click',target:'@e23'})
  for(const [action,target] of [['click','@e24'],['open','百度'],['search','用户电话'],['terminal',''],['files',''],['screenshot',''],['none','']]){
    await assert.rejects(agentDecision(goal,context,reply(action,target))(state,signal))
  }
  for(const raw of ['bad','{"action":"none","target":"","url":"https://x.com"}','{"action":"read","action":"none","target":""}']){
    await assert.rejects(chooseDesktop(goal,context,signal,async()=>raw))
  }
})

test('选择后校验执行边界，禁止读取时不提供页面，搜索词不发往其他网站',async()=>{
  for(const message of ['只解释，不要操作','不要读取当前网页','别看浏览器','翻译“看看当前页面”','禁止联网']){
    for(const verb of ['read','inspect','screenshot']){
      await assert.rejects(chooseDesktop(message,{...context,image:true},signal,reply(verb)))
    }
  }
  for(const message of ['只看页面别点','只读当前页','不要点链接，只看一眼']){
    assert.equal((await chooseDesktop(message,context,signal,reply('read')))?.action,'read')
    await assert.rejects(chooseDesktop(message,context,signal,reply('click')))
  }
  const other={...context,host:'www.baidu.com'}
  await assert.rejects(chooseDesktop('在小红书查教培',other,signal,reply('search','教培')))
  assert.deepEqual(await chooseDesktop('在小红书查教培',{...context,host:'www.xiaohongshu.com'},signal,reply('search','教培')),{action:'search',target:'教培'})
  assert.ok(await chooseDesktop('分别点开两条视频',context,signal,reply('click')))
  assert.ok(await chooseDesktop('打开 B 站\n点开第一个视频',context,signal,reply('open','bilibili')))
  assert.ok(await chooseDesktop('打开 https://example.org/search?q=abc',context,signal,reply('open','https://example.org/search?q=abc')))
  assert.equal((await chooseDesktop('只看B站',other,signal,reply('open','B站')))?.action,'open')
})
