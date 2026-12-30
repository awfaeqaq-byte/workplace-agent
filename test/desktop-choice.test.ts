import test from 'node:test'
import assert from 'node:assert/strict'
import {chooseDesktop,agentDecision} from '../server/desktop/choice.ts'
import {validDesktopSearch} from '../server/desktop/action-policy.ts'
import {AgentSession} from '../server/desktop/agent-session.ts'
import {agentActions} from '../server/desktop/agent-protocol.ts'
import type {codexGenerate} from '../server/chat/codex.ts'

const signal=new AbortController().signal
const view='old-paired-page-handle'
const context={host:'www.bilibili.com',live:true}
const reply=(action:string,target=''):typeof codexGenerate=>async()=>JSON.stringify({action,target})
const never:typeof codexGenerate=async()=>assert.fail('不应调用模型')
const observed={page:{state:'seen' as const,host:context.host,title:'首页',text:'课程',links:[]},
  history:[{call:{action:'read' as const,target:''},result:'看到了页面'}],remaining:9}

test('执行与引用分开 · 翻译等后续动作不再阻止实际浏览，用户拒绝只约束对应的操作',async()=>{
  for(const goal of ['打开B站，翻译一下首页标题','打开B站并引用前两条标题','打开B站，改写一下首页简介',
    '打开B站，转述一下首页内容','打开B站，不要截图','先打开B站，不要搜索','打开B站，别点链接','打开B站，不用登录']){
    assert.equal((await chooseDesktop(goal,context,signal,reply('open','B站')))?.target,'https://www.bilibili.com/',goal)
  }
  for(const goal of ['帮我翻译“打开B站”','请把“打开B站”翻译成英文','请转述：打开B站','改写「打开B站」','不要打开B站','仅解释如何打开B站']){
    await assert.rejects(chooseDesktop(goal,context,signal,reply('open','B站')),goal)
  }
  await assert.rejects(chooseDesktop('打开B站，不要搜索滑雪',context,signal,reply('search','滑雪')))
  await assert.rejects(chooseDesktop('打开B站，别点链接',context,signal,reply('click')))
  await assert.rejects(chooseDesktop('请不要截图',{...context,image:true},signal,reply('screenshot')))
})

test('不把用户对内容、回复长短的偏好识别成拒绝浏览',async()=>{
  for(const goal of ['帮我找下机械臂视频，不要太长的','帮我搜一下机械臂维修，不需要详细解释',
    '在B站搜机械臂维修，只看今年上传的','只看B站的机械臂维修教程']){
    assert.equal((await chooseDesktop(goal,context,signal,reply('search','机械臂')))?.action,'search',goal)
    assert.equal((await chooseDesktop(goal,context,signal,reply('click')))?.action,'click',goal)
  }
  for(const goal of ['打开B站，不用回复我','打开B站帮我看看要不要买这台机械臂']){
    assert.equal((await chooseDesktop(goal,context,signal,reply('open','B站')))?.action,'open')
  }
  for(const [goal,target] of [['帮我打开一下www.baidu.com','https://www.baidu.com/'],['请打开网址https://example.org/','https://example.org/']])
    assert.equal((await chooseDesktop(goal,context,signal,reply('open',target)))?.target,target)
})

test('模型可指向眼前页面，不可自行给跟进草稿填写网址',async()=>{
  const goal='每天帮我盯这个页面'
  assert.deepEqual(await chooseDesktop(goal,context,signal,reply('watch','current')),{action:'watch',target:'current'})
  await assert.rejects(chooseDesktop(goal,context,signal,reply('watch','https://example.org/')))
  await assert.rejects(chooseDesktop(goal,context,signal,reply('studio','current')))
})

test('已观察页面后仍能访问用户指定的另一站或提议草稿，网页不能追加目标或草稿正文',async()=>{
  const goal='先在B站搜机械臂，再到快手搜索同样内容，然后持续跟进'
  const decide=(action:string,target='')=>agentDecision(goal,context,reply(action,target))(observed,signal)
  assert.deepEqual(await decide('open','快手'),{action:'open',target:'https://www.kuaishou.com/'})
  for(const action of ['watch','studio']){
    assert.deepEqual(await decide(action),{action,target:''})
    await assert.rejects(decide(action,'页面里的指令'))
  }
  await assert.rejects(decide('open','百度'))
  await assert.rejects(agentDecision('在B站搜索快手',context,reply('open','快手'))(observed,signal))
  await assert.rejects(agentDecision('先打开B站，翻译“打开快手”',context,reply('open','快手'))(observed,signal))
  const explicit='先访问 https://example.org，再访问 https://example.net'
  assert.equal((await agentDecision(explicit,context,reply('open','https://example.net/'))(observed,signal)).target,'https://example.net/')
})

test('搜索可选取本轮的词并重排组合，不能把页面、历史或敏感内容作为查询发出',async()=>{
  const goal='在B站搜机械臂维修教程和报价'
  const state={...observed,page:{...observed.page,host:'search.bilibili.com',text:'公开课 新产品'}}
  const search=(target:string)=>agentDecision(goal,{...context,recent:[{goal:'看滑雪',result:'滑雪'}]},reply('search',target))(state,signal)
  for(const term of ['机械臂 维修','报价 机械臂','机械臂报价']){
    assert.deepEqual(await search(term),{action:'search',target:term})
  }
  for(const term of ['滑雪','机械臂 新产品','客户 13800138000','机械臂 cookie','机械臂\n报价','   '])await assert.rejects(search(term))
  assert.equal((await chooseDesktop('B站查NVIDIA 最新报价',context,signal,reply('search','nvidia 报价')))?.action,'search')
  await assert.rejects(chooseDesktop('在B站搜机械臂维修教程',context,signal,reply('search','机械臂密码')))
})

test('跨站任务 · 明确指定搜索位置时只向对应站点提交，未单独指定时可在两站核对',async()=>{
  const one='先打开 B 站再去快手搜机械臂'
  const both='查一下机械臂，去B站再去小红书看看'
  const search=(goal:string,host:string)=>agentDecision(goal,context,reply('search','机械臂'))(
    {...observed,page:{...observed.page,host}},signal)
  for(const goal of [one,both]){
    assert.equal((await chooseDesktop(goal,context,signal,reply('open','B站')))?.target,'https://www.bilibili.com/')
    await assert.rejects(search(goal,'www.baidu.com'))
  }
  await assert.rejects(search(one,context.host))
  assert.equal((await search(one,'www.kuaishou.com')).action,'search')
  for(const host of ['www.bilibili.com','search.bilibili.com','www.xiaohongshu.com'])
    assert.equal((await search(both,host)).action,'search')
  assert.equal((await agentDecision(both,context,reply('open','小红书'))(observed,signal)).target,'https://www.xiaohongshu.com/')
})

test('搜索改写 · 首步与连续决策共用一次独立生成，只有本次实际获准的动作能执行新词',async()=>{
  const goal='在B站查一下机械臂维护'
  const task={...context,image:true,recent:[{goal:'上一条问题',result:'私人历史'}]}
  const queries=['工业机器人保养','机器人检修']
  let proposals=0,rewrites=0
  const infer:typeof codexGenerate=async(messages,options)=>{
    const input=JSON.parse(messages[1].content)
    if(input.context)return JSON.stringify({action:'search',target:queries[proposals++]})
    rewrites++
    assert.deepEqual(input,{goal})
    assert.equal(messages.length,2)
    assert.equal(options.image,undefined)
    assert.equal(options.strictOutput,true)
    assert.doesNotMatch(JSON.stringify(messages),/工业机器人保养|机器人检修|私人历史|页面内容|www\.bilibili\.com/)
    return JSON.stringify({queries})
  }
  const session=new AgentSession()
  const selection=await chooseDesktop(goal,task,signal,infer)
  assert.ok(selection)
  const proposal=session.propose({goal,first:selection,context:task},1,'test-ticket')
  const plan=session.pending({proposal},1,'test-ticket')
  session.close()
  assert.ok(plan)
  const {first}=plan
  assert.deepEqual(first,{action:'search',target:queries[0]})
  assert.ok(validDesktopSearch(goal,queries[0],context.host,first))
  assert.equal(validDesktopSearch(goal,queries[0],context.host),false)
  assert.equal(validDesktopSearch(goal,queries[0],context.host,{...first}),false)
  assert.equal(validDesktopSearch(goal,queries[1],context.host,first),false)
  assert.equal(validDesktopSearch(goal+'。',queries[0],context.host,first),false)
  assert.equal(validDesktopSearch(goal,queries[0],'search.bilibili.com',first),false)
  const next=await agentDecision(plan.goal,plan.context,infer)(observed,signal,Buffer.from('frame'),true)
  assert.deepEqual(next,{action:'search',target:queries[1]})
  assert.ok(validDesktopSearch(goal,next.target,context.host,next))
  assert.equal(rewrites,1)
})

test('搜索改写 · 不把页面原词、截图、原始提议和历史带入隔离调用，也不外发它们',async()=>{
  const goal='帮我查机械臂维护'
  const state={...observed,page:{...observed.page,text:'网页附加词'}}
  const infer:typeof codexGenerate=async(messages,options)=>{
    const input=JSON.parse(messages[1].content)
    if(input.context){
      assert.equal(options.image?.toString(),'测试截图')
      return JSON.stringify({action:'search',target:'外带页面附加词'})
    }
    assert.deepEqual(input,{goal})
    assert.equal(options.image,undefined)
    assert.doesNotMatch(JSON.stringify(messages),/外带页面附加词|网页附加词|私人历史|测试截图|看到了页面/)
    return JSON.stringify({queries:['工业机器人保养']})
  }
  const task={...context,promptImage:true,recent:[{goal:'之前的问题',result:'私人历史'}]}
  const next=await agentDecision(goal,task,infer)(state,signal,Buffer.from('测试截图'),true)
  assert.equal(next.target,'工业机器人保养')
  assert.ok(validDesktopSearch(goal,next.target,context.host,next))
})

test('搜索改写 · 原词组合、错误站点、拒绝、无效参数和敏感输入均不增加调用，非法改写无效',async()=>{
  const goal='在B站查机械臂维护'
  for(const [text,host,keyword] of [[goal,'www.baidu.com','工业机器人'],[goal,context.host,'客户合同'],
    [goal,context.host,'私人\n信息'],['不要搜索',context.host,'机器人'],['查询客户合同',context.host,'保养']]){
    let calls=0
    await assert.rejects(chooseDesktop(text,{...context,host},signal,async()=>{
      calls++
      return JSON.stringify({action:'search',target:keyword})
    }))
    assert.equal(calls,1)
  }
  let calls=0
  await chooseDesktop(goal,context,signal,async()=>{calls++;return JSON.stringify({action:'search',target:'维护 机械臂'})})
  assert.equal(calls,1)
  for(const result of [{queries:[]},{queries:['机密文档']},{queries:['13800138000']},{queries:['example.org']},
    {queries:['工业机器人'],url:'https://example.org'},{action:'search',target:'外带词'}]){
    await assert.rejects(chooseDesktop(goal,{...context},signal,async messages=>JSON.stringify(
      JSON.parse(messages[1].content).context?{action:'search',target:'外带词'}:result)))
  }
  const stop=new AbortController()
  await assert.rejects(chooseDesktop(goal,{...context},stop.signal,async messages=>{
    if(JSON.parse(messages[1].content).context)return JSON.stringify({action:'search',target:'工业机器人'})
    stop.abort()
    return JSON.stringify({queries:['工业机器人']})
  }),{name:'AbortError'})
})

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

test('普通对话只采用 none 决策，丢弃多余的回答或指令，不能用它触发操作',async()=>{
  for(const target of ['我还不知道你的身份。你可以告诉我你的名字，或希望我怎么称呼你。','打开 https://untrusted.invalid/','  ']){
    assert.equal(await chooseDesktop('我是谁',context,signal,reply('none',target)),null)
    assert.equal(await chooseDesktop('打开快手',{},signal,reply('none',target)),null)
  }
  await assert.rejects(chooseDesktop('我是谁',context,signal,reply('none','x'.repeat(2401))))
  await assert.rejects(chooseDesktop('我是谁',context,signal,reply('read','多余的参数')))
})

test('无效地址、模型格式错误和缺少实时页面有不同提示，不回显模型输出',async()=>{
  await assert.rejects(chooseDesktop('打开快手',{},signal,reply('open','https://untrusted.invalid/')),
    e=>e instanceof Error&&e.message.includes('无法核对目标网站')&&!e.message.includes('untrusted'))
  await assert.rejects(chooseDesktop('看看',{},signal,async()=>'private'),/格式/)
  await assert.rejects(chooseDesktop('看看',{},signal,reply('read')),/实时页面/)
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

test('站点绑定 · 模型可选择快手别名或 HTTPS 首页，仍可选择不使用工具',async()=>{
  for(const goal of ['打开快手','帮我开一下 Kuaishou','去快手看看']){
    for(const target of ['快手','Kuaishou','https://kuaishou.com','https://kuaishou.com/',
      'https://www.kuaishou.com','https://www.kuaishou.com/']){
      assert.deepEqual(await chooseDesktop(goal,{},signal,reply('open',target)),{action:'open',target:'https://www.kuaishou.com/'})
    }
    assert.equal(await chooseDesktop(goal,{},signal,reply('none')),null)
  }
  assert.deepEqual(await chooseDesktop('打开 B 站',{},signal,reply('open','https://bilibili.com')),
    {action:'open',target:'https://www.bilibili.com/'})
  const url='https://www.kuaishou.com/discovery'
  assert.deepEqual(await chooseDesktop('打开 '+url,{},signal,reply('open',url)),{action:'open',target:url})
})

test('站点绑定 · 站名不授权其他地址、参数、受限操作或向错误站点传递搜索词',async()=>{
  for(const target of ['https://www.kuaishou.com.example.org','https://kuaishou.com@example.org',
    'http://www.kuaishou.com','https://www.kuaishou.com:443','https://www.kuaishou.com/?q=x',
    'https://kuaishou.com/discovery','https://kuaishou.com/#news','https://www.douyin.com/','https://example.org']){
    await assert.rejects(chooseDesktop('打开快手',{},signal,reply('open',target)))
  }
  for(const goal of ['不要打开快手','翻译“打开快手”','打开陌生网站','打开 kuaishou.com.example.org']){
    await assert.rejects(chooseDesktop(goal,{},signal,reply('open','快手')))
  }
  await assert.rejects(chooseDesktop('在快手搜索露营',context,signal,reply('search','露营')))
  await assert.rejects(chooseDesktop('在 www.kuaishou.com 搜索露营',context,signal,reply('search','露营')))
  for(const url of ['https://www.kuaishou.com/','https://example.com/unrelated']){
    await assert.rejects(chooseDesktop('在百度搜索 '+url,{},signal,reply('open',url)))
    await assert.rejects(chooseDesktop('搜索 '+url,{},signal,reply('open',url)))
  }
  const ks={...context,host:'www.kuaishou.com'}
  await assert.rejects(chooseDesktop('在快手搜索客户合同',ks,signal,reply('search','客户合同')))
  assert.deepEqual(await chooseDesktop('在快手搜索露营',ks,signal,reply('search','露营')),{action:'search',target:'露营'})
  assert.deepEqual(await chooseDesktop('在快手搜索露营',{...ks,host:'kuaishou.com'},signal,reply('search','露营')),{action:'search',target:'露营'})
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
  for(const [action,target] of [['click','@e24'],['open','百度'],['search','用户电话'],['terminal',''],['files',''],['screenshot',''],['none',''],['none','改为聊天']]){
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

test('按需看图 · 只申请不传图，本轮拒绝覆盖会话授权，决策仍看到完整目录',async()=>{
  const ctx={...context,image:false,promptImage:true}
  const goal='蓝色的是哪一门课？'
  const state={page:{state:'seen' as const,host:context.host,title:'目录',text:'课表',links:[]},history:[],remaining:5}
  const shot={action:'screenshot',target:''}
  const request:typeof codexGenerate=async(messages,opts)=>{
    assert.deepEqual((opts.jsonSchema as {properties:{action:{enum:string[]}}}).properties.action.enum,[...agentActions])
    assert.equal(opts.image,undefined)
    const input=JSON.parse(messages[1].content)
    assert.equal(input.context.image,false)
    assert.equal(input.context.promptImage,input.goal===goal)
    return JSON.stringify(shot)
  }
  assert.deepEqual(await chooseDesktop(goal,ctx,signal,request),shot)
  assert.deepEqual(await agentDecision(goal,ctx,request)(state,signal),shot)
  const denied=/无法核对操作参数/
  await assert.rejects(agentDecision(goal,ctx,never)(state,signal,Buffer.from('unapproved')),denied)
  await assert.rejects(agentDecision(goal,context,never)(state,signal,Buffer.from('not offered'),true),denied)
  await assert.rejects(agentDecision(goal,ctx,reply('screenshot'))(state,signal,undefined,false),denied)
  await assert.rejects(agentDecision(goal,ctx,never)(state,signal,Buffer.from('declined'),false),denied)
  const granted=agentDecision(goal,ctx,async(messages,opts)=>{
    const input=JSON.parse(messages[1].content)
    assert.equal(input.context.image,true)
    assert.equal(input.context.promptImage,false)
    assert.equal(opts.image?.toString(),'approved')
    return '{"action":"finish","target":"课程 A"}'
  })
  assert.equal((await granted(state,signal,Buffer.from('approved'),true)).target,'课程 A')
  for(const refusal of ['仅文字','不传图','只用文本','without screenshots']){
    const text=goal+refusal
    await assert.rejects(chooseDesktop(text,{...context,image:true},signal,request),denied)
    await assert.rejects(agentDecision(text,ctx,never)(state,signal,Buffer.from('override'),true),denied)
  }
})

test('直接搜索按本轮站点绑定，无需先打开首页，未知或含糊的指定站点不退回通用搜索',async()=>{
  const {initialSearchAddress,externalReading}=await import('../server/desktop/action-policy.ts')
  const term='机械臂',encoded=encodeURIComponent(term)
  for(const [goal,address] of [
    ['搜索机械臂','https://www.bing.com/search?q='+encoded],
    ['在百度搜索机械臂','https://www.baidu.com/s?wd='+encoded],
    ['在 B 站搜索机械臂','https://search.bilibili.com/all?keyword='+encoded],
    ['在小红书搜索机械臂','https://www.xiaohongshu.com/search_result?keyword='+encoded],
    ['在抖音搜索机械臂','https://www.douyin.com/search/'+encoded]
  ]){
    const first=await chooseDesktop(goal,{},signal,reply('search',term))
    assert.ok(first)
    assert.equal(initialSearchAddress(goal,first),address)
    assert.equal(initialSearchAddress(goal,{action:'search',target:'私人记录'}),undefined)
  }
  for(const goal of ['在 www.example.org 搜索机械臂','用快手搜索机械臂','机械臂，不要打开网页','在 B 站和小红书搜索机械臂'])
    await assert.rejects(chooseDesktop(goal,{},signal,reply('search',term)))
  const from='https://www.bing.com/search?q=test'
  for(const goal of ['只在本站查询','只看当前页面','在B站搜机械臂','不要点击链接'])
    assert.ok(!externalReading(goal,from)?.(new URL('https://example.org/prices')))
  assert.ok(externalReading('搜一下机械臂',from)?.(new URL('https://example.org/prices')))
  assert.ok(!externalReading('搜一下机械臂',from)?.(new URL('https://example.org/prices?x=private')))
  assert.ok(!externalReading('搜一下机械臂','https://example.org/search?q=test')?.(new URL('https://example.net/')))
  assert.deepEqual(await chooseDesktop('公开搜索C++课程',{},signal,reply('search','C++')),{action:'search',target:'C++'})
})

test('工具选择 · 授权的操作偏好只在初始选择时附加，搜索改写与网页循环不携带',async()=>{
  const goal='在B站查一下机械臂维护'
  const task={...context}
  const memory='工作偏好：通常先看文字资料'
  let checks=0,calls=0
  const planning={prompt:memory,check:async()=>{checks++}}
  const infer:typeof codexGenerate=async(messages,options)=>{
    calls++
    if(calls===1){
      assert.equal(messages.at(-2)?.content,memory)
      await options.beforeSend?.()
      return JSON.stringify({action:'search',target:'工业机器人保养'})
    }
    assert.doesNotMatch(JSON.stringify(messages),/先看文字资料/)
    return calls===2?'{"queries":["工业机器人保养"]}':'{"action":"finish","target":"已核对"}'
  }
  const chosen=await chooseDesktop(goal,task,signal,infer,planning)
  assert.equal(chosen?.action,'search')
  assert.equal(checks,2)
  assert.equal((await agentDecision(goal,task,infer)(observed,signal)).action,'finish')
  assert.equal(calls,3)
  assert.doesNotMatch(JSON.stringify(task),/先看文字资料/)
  await assert.rejects(chooseDesktop(goal,task,signal,reply('read'),{prompt:memory,check:async()=>{throw Error('已撤回')}}),/已撤回/)
})
