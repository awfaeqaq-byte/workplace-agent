import test from 'node:test'
import assert from 'node:assert/strict'
import {allowedTools} from '../server/agent/loop.ts'
import {browserChoice,chooseBrowserAction} from '../server/agent/browser-choice.ts'
import type {generate} from '../server/chat/interactive.ts'

const signal=new AbortController().signal
const goal='帮我看看小红书上教培的信息'
const reply=(action:string,target=''):typeof generate=>async()=>JSON.stringify({action,target})
test('模型选网页 · 同一句话可以选择不浏览，也可以仅检索本轮指定的站点和主题',async()=>{
  assert.equal(await browserChoice(goal,signal,reply('none')),null)
  const plan=await browserChoice(goal,signal,async(messages,options)=>{
    assert.equal(messages.length,2)
    assert.equal(messages[1].content,goal)
    assert.match(JSON.stringify(options.jsonSchema),/xiaohongshu/)
    return JSON.stringify({action:'xiaohongshu',target:'教培'})
  })
  assert.deepEqual(plan,{intent:{kind:'open',target:'https://www.xiaohongshu.com/search_result?keyword='+encodeURIComponent('教培')},summarize:true})
  assert.deepEqual(await browserChoice('只看小红书上的教培信息',signal,reply('xiaohongshu','教培')),plan)
  assert.deepEqual(await browserChoice('这周机械臂价格怎么样？',signal,reply('search','机械臂 价格')),
    {intent:{kind:'search',target:'机械臂 价格'},summarize:true})
  assert.match((await browserChoice('B站最近流行哪些露营装备',signal,reply('bilibili','露营装备')))?.intent?.target??'',/^https:\/\/search\.bilibili\.com\//)
  assert.deepEqual(await browserChoice('看看 https://example.org/news 的重点',signal,reply('open','https://example.org/news')),
    {intent:{kind:'open',target:'https://example.org/news'},summarize:true})
})
test('模型选网页 · 单问能力不生成查询，带有实际查价要求时仍交给浏览流程',async()=>{
  const infer:typeof generate=async()=>assert.fail('询问能力不授权搜索')
  for(const question of ['你能上网吗？','你现在可以联网搜索吗','能否打开网页？','请问，你支持网页浏览吗？',
    '你有浏览器吗','你能不能自己访问公开网站','能打开浏览器吗','你有没有联网的能力？']){
    assert.equal(await browserChoice(question,signal,infer),null,question)
  }
  for(const task of ['能上网吗，帮我查机械臂报价','你可以联网搜索吗？帮我查一下机械臂报价']){
    const selected=await browserChoice(task,signal,reply('search','机械臂报价'))
    assert.equal(selected?.intent?.target,'机械臂报价')
  }
})
test('模型选网页 · 禁网、引用、业务数据和本地任务不会交给选网页的模型',async()=>{
  const infer:typeof generate=async()=>assert.fail('不应请求模型选择站点')
  for(const text of ['别去小红书看教培','不许去小红书看教培','只需解释小红书教培的含义','不要实际动手，看看小红书教培的案例','不要联网，'+goal,'别搜，'+goal,'仅根据我的资料分析','翻译“'+goal+'”','同事说：'+goal,
    '假如我让你去小红书找教培','只看本地文件 report.txt','帮我看看内部合同','分析这份客户资料','查找我公司邮箱',
    '请打开 meet.google.com/aaa-bbbb-ccc','输入验证码 123456','do not browse, what is new on the internet?',
    '看看 team@example.com 的主页','查看 http://127.0.0.1/a','总结当前网页','在 B 站搜机械臂'])
    assert.equal(await browserChoice(text,signal,infer),null,text)
})
test('模型选网页 · 拒绝凭空生成的站点、任意 URL、旧词、文件动作和额外参数',async()=>{
  for(const proposed of [
    {action:'search',target:'内部资料'},{action:'bilibili',target:'教培'},{action:'open',target:'https://example.org/'},
    {action:'xiaohongshu',target:'教培 低价'},{action:'search',target:'教培',file:'x.txt'},
    {action:'search',target:'教培'},{action:'write_file',target:'教培'},{action:'xiaohongshu',target:''}
  ]){
    await assert.rejects(browserChoice(goal,signal,async()=>JSON.stringify(proposed)),/本轮/)
  }
  await assert.rejects(browserChoice(goal,signal,async()=>'broken'),/本轮/)
  await assert.rejects(browserChoice(goal,signal,async()=>'{"action":"none","action":"xiaohongshu","target":"教培"}'),/本轮/)
  await assert.rejects(browserChoice('天气怎么样',signal,reply('search','天 气气')),/本轮/)
  await assert.rejects(browserChoice('看看 https://example.org/help',signal,reply('open','https://example.org/')),/本轮/)
  await assert.rejects(browserChoice('本周有哪些公开展会',AbortSignal.abort(),reply('search','展会')),{name:'AbortError'})
  const ctrl=new AbortController()
  await assert.rejects(browserChoice(goal,ctrl.signal,async()=>{ctrl.abort();return '{"action":"xiaohongshu","target":"教培"}'}),{name:'AbortError'})
})

test('明确禁止外查时，电脑模式不能再从旧规划路径发起搜索',()=>{
  for(const text of ['别搜，'+goal,'不用查，帮我查一下今天的天气','不要联网，打开百度','do not search for puppies']){
    const allowed=allowedTools(text,'',[],[],12)
    assert.ok(!allowed.includes('search')&&!allowed.includes('open'),text)
  }
})

test('站点限定的是目的地，同一工具集合可选首页、站内搜索或不联网',async()=>{
  const schemas:unknown[]=[]
  for(const [question,action,target] of [
    ['b站首页都有啥呗','open','https://www.bilibili.com/'],
    ['B 站最近流行哪些露营装备','bilibili','露营装备'],
    ['小红书首页有哪些内容','open','https://www.xiaohongshu.com/'],
    ['今天机械臂报价怎么样','none',''],
  ]){
    const plan=await browserChoice(question,signal,async(_,opts)=>{
      schemas.push(opts.jsonSchema)
      return JSON.stringify({action,target})
    })
    if(action==='open')assert.equal(plan?.intent?.target,target)
    if(action==='bilibili')assert.equal(new URL(plan!.intent!.target).searchParams.get('keyword'),target)
    if(action==='none')assert.equal(plan,null)
  }
  for(const schema of schemas)assert.deepEqual(schema,schemas[0])
  await assert.rejects(browserChoice('b站首页都有啥呗',signal,reply('open','https://www.bilibili.com/account')),/本轮/)
  await assert.rejects(browserChoice('b站首页都有啥呗',signal,reply('search','首页')),/本轮/)
})

test('选择读当前页只需要页面存在标记，不向选择器提供网页资料',async()=>{
  const question='刚才那个上都有啥呀'
  const read=await chooseBrowserAction(question,signal,true,async messages=>{
    assert.equal(messages[1].content,question)
    assert.match(messages[0].content,/有已打开的页面/)
    return JSON.stringify({action:'read',target:''})
  })
  assert.equal(read,'read')
  await assert.rejects(chooseBrowserAction(question,signal,false,reply('read')),/本轮/)
  await assert.rejects(chooseBrowserAction(question,signal,true,reply('read','1')),/本轮/)
  await assert.rejects(chooseBrowserAction(question,signal,true,reply('open','https://example.org/')),/本轮/)
})
