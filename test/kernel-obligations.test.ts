import test from 'node:test'
import assert from 'node:assert/strict'
import type {Intent,TraceEntry} from '../shared/kernel.ts'
import {runAgent} from '../server/kernel/agent.ts'
import {reviewText} from '../server/kernel/guard.ts'
import type {Network} from '../server/live/sources.ts'

type Options=Parameters<typeof runAgent>[0]
const page='https://industry.org/production'
const article='历史背景。'.repeat(75)+'工业生产月报，本期产量 300 件。'
const data='产线,产量\n甲,3\n甲,5'
const reviewed='本次试算合计 8 [C]。行业产量为 300 件 [P1]。两者范围不同。'
// These cases exercise evidence checks. Explicitly ask the model double to
// choose public reading before calculation, then request a single review.
function planned(ask:Options['ask'],finish=false):Options['ask']{
  return async(messages,schema,tokens,signal)=>{
    if(!schema)return ask(messages,schema,tokens,signal)
    const available=(schema.properties as {action:{enum:string[]}}).action.enum
    const action=['research','compute','author',finish?'finish':'review'].find(op=>available.includes(op))
    assert.ok(action)
    return JSON.stringify({action})
  }
}
function setup(answer:string,body:string|null=article){
  const trace:Omit<TraceEntry,'at'>[]=[],requests:string[]=[],prompts:string[]=[]
  const controller=new AbortController()
  const net:Network={
    resolve:async()=> '93.184.216.34',
    read:async url=>{
      requests.push(url.href)
      if(url.hostname==='cn.bing.com')return {status:200,headers:{'content-type':'text/xml'},
        body:Buffer.from('<rss version="2.0"><channel><title>索引</title><item><title>工业生产月报</title>'+
          '<link>'+page+'</link><description>工业生产预计产量 999 件</description></item></channel></rss>')}
      return {status:url.href===page&&body!==null?200:404,headers:{'content-type':'text/plain'},body:Buffer.from(body??'')}
    }
  }
  const input:Intent={goal:'按产线汇总产量',mode:'agent',model:'local',source:{kind:'note',text:data},
    public:{query:'工业生产',urls:[],confirmed:true}}
  const options:Options={input,material:{title:'本次提供的资料',value:data,version:'1'},
    signal:controller.signal,net,step:async e=>{trace.push(e)},ask:planned(async messages=>{
      prompts.push(messages[1].content)
      return answer
    })}
  return {options,trace,requests,prompts,controller}
}

test('执行中心 · 模型选择先查原文，只取回检索摘要时不分配原文编号、不计算或生成答复',async()=>{
  const {options,trace,requests,prompts}=setup('产量 999 件 [P1]。',null)
  await assert.rejects(runAgent(options),/未取得可核查的公开原文/)
  assert.equal(requests.length,2)
  assert.equal(requests[1],page)
  assert.equal(prompts.length,0)
  assert.deepEqual(trace.map(e=>e.tool).slice(0,4),['scope','model','plan','research'])
  assert.ok(trace.some(e=>e.tool==='research'&&e.status==='skip'&&e.detail.includes('摘要')))
  assert.ok(!trace.some(e=>e.source||e.tool==='sandbox'||e.tool==='finish'))
})

test('执行中心 · 计算和公开查证共用一次复核，首个原文编号、员工看到的摘录与模型输入一致',async()=>{
  const {options,trace,requests,prompts}=setup(reviewed)
  const result=await runAgent(options)
  assert.equal(result.answer,reviewed)
  assert.equal(result.modelCalls,4)
  assert.equal(prompts.length,1)
  assert.equal(requests.length,2)
  const prompt=JSON.parse(prompts[0])
  assert.equal(prompt.computed,'[C] '+result.computed)
  assert.equal(JSON.parse(result.computed!)[0].合计,8)
  const refs=trace.filter(e=>e.tool==='research'&&e.status==='ok')
  assert.equal(refs.length,1)
  assert.equal(refs[0].source,page)
  assert.match(refs[0].title,/^\[P1\] /)
  assert.equal(refs[0].detail,article)
  assert.equal(prompt.public,refs[0].title+'\n'+refs[0].detail+'\n')
  assert.doesNotMatch(prompts[0],/999|必应检索摘要/)
  assert.deepEqual(trace.filter(e=>['model','plan','review','finish'].includes(e.tool)).map(e=>e.tool),['model','plan','model','plan','model','plan','model','review','finish'])
})

test('执行中心 · 只引用一方或在文末孤立列号，保留原始摘录和试算，不采纳草稿',async()=>{
  for(const answer of ['本次试算 8 [C]。','行业产量为 300 件 [P1]。','行业产量为 300 件 [P1]。\n[C]','试算结果见附件 [C]。行业产量为 300 件 [P1]。']){
    const {options,trace,prompts}=setup(answer)
    const result=await runAgent(options)
    assert.match(result.answer!,/模型草稿未通过核对/)
    assert.match(result.answer!,/300 件/)
    assert.match(result.answer!,/"合计": 8/)
    assert.match(result.hint!,/未提供独立样例.*草稿未采用/)
    assert.equal(prompts.length,1)
    assert.ok(trace.some(e=>e.tool==='evidence'&&e.status==='skip'))
    assert.ok(!trace.some(e=>e.tool==='review'&&e.status==='ok'))
  }
})

test('执行中心 · 整理模式不额外试算，授权的公开原文不能被内部引用替代',async()=>{
  const {options,trace,prompts}=setup('内部产量为 3 [D]。')
  options.input.mode='summarize'
  const result=await runAgent(options)
  assert.match(result.hint!,/没有引用.*公开原文/)
  assert.ok(!trace.some(e=>e.tool==='sandbox'))
  assert.equal(prompts.length,1)
  assert.equal(JSON.parse(prompts[0]).computed,undefined)
})

test('执行中心 · 仅指定公开网址时，不伪造内部资料编号，也不追加搜索',async()=>{
  const answer='本期产量 300 件 [P1]。'
  const {options,requests,prompts}=setup(answer)
  options.input.mode='summarize'
  options.input.source={kind:'note',text:''}
  options.material={title:'公开资料',value:'',version:'1'}
  options.input.public={query:'',urls:[page],confirmed:true}
  assert.equal((await runAgent(options)).answer,answer)
  assert.deepEqual(requests,[page])
  assert.equal(prompts.length,1)
  assert.equal(JSON.parse(prompts[0]).source,undefined)
})

test('执行中心 · 规则计算、纯工具和缺少确认的旧委托不能启动公开查阅',async()=>{
  for(const patch of [{model:'rules'},{mode:'author'},{public:{query:'工业生产',urls:[]}}]){
    const {options,requests,prompts}=setup(reviewed)
    Object.assign(options.input,patch)
    await assert.rejects(runAgent(options),/公开查阅需要确认/)
    assert.deepEqual(requests,[])
    assert.deepEqual(prompts,[])
  }
})

test('执行中心 · 提供核对样例时，模型不能直接交文字跳过试算',async()=>{
  const {options,trace}=setup(reviewed)
  options.input.goal='结合行业原文分析本表'
  options.input.examples=[{input:'产线,产量\n乙,17',expected:'17'}]
  const requests:number[]=[]
  options.ask=planned(async(messages,schema,tokens)=>{
    assert.equal(schema,undefined)
    requests.push(tokens)
    const context=JSON.parse(messages[1].content)
    if(context.examples)return 'return rows.reduce((n,r)=>n+Number(r["产量"]),0)'
    assert.equal(context.computed,'[C] 8')
    assert.match(context.public,/300 件/)
    return reviewed
  })
  const result=await runAgent(options)
  assert.deepEqual(requests,[1050,760])
  assert.equal(result.checks,1)
  assert.equal(result.answer,reviewed)
  assert.ok(trace.some(e=>e.tool==='sandbox'&&e.status==='ok'))
})

test('执行中心 · 记录数不能冒充主指标，计算值也不能给网页空挂引用',async()=>{
  for(const text of [
    '本次试算合计 2 [C]。行业产量为 300 件 [P1]。',
    '本次试算合计 8 [C][P1]。',
    '本次试算合计 2 [C]。记录数为 8 [C]。行业产量为 300 件 [P1]。',
  ]){
    const {options}=setup(text)
    const result=await runAgent(options)
    assert.match(result.hint!,/草稿未采用/)
    assert.match(result.answer!,/模型草稿未通过核对/)
    assert.equal(JSON.parse(result.computed!)[0].合计,8)
  }
  const valid='本次试算合计 8 [C]。记录数为 2 [C]。行业产量为 300 件 [P1]。'
  assert.equal((await runAgent(setup(valid).options)).answer,valid)
})

test('执行中心 · 不同组的正确数值不能互换，记录数不能跨组冒用',async()=>{
  for(const [text,ok] of [
    ['甲合计 12 [C]。乙合计 8 [C]。',false],
    ['甲合计 8，记录数 1 [C]。乙合计 12 [C]。',false],
    ['甲合计 8，记录数 2 [C]。乙合计 12，记录数 1 [C]。',true],
  ] as const){
    const {options,trace}=setup(text+'行业产量为 300 件 [P1]。')
    const value=data+'\n乙,12'
    options.material.value=value
    options.input.source={kind:'note',text:value}
    await runAgent(options)
    assert.equal(trace.some(e=>e.tool==='review'&&e.status==='ok'),ok,text)
  }
})
for(const [claim,valid] of [
  ['甲站合计 8（记录数 1）',false],
  ['甲站合计 2（记录数 8）',false],
  ['甲站合计 12 和乙站合计 8',false],
  ['甲站合计 8（记录数 2）和乙站合计 12（记录数 1）',true],
  ['甲站共 2 条记录，合计 8',true],
  ['合计 8（记录数 1）',false],
  ['新甲站合计 12，甲站合计 8',true],
  ['新甲站合计 8，甲站合计 12',false],
] as const)test('执行中心 · 同一句中的每个数字都要和自己的组、字段匹配 · '+claim,async()=>{
  const text=claim+' [C]。行业产量为 300 件 [P1]。'
  const {options,trace}=setup(text)
  const value='产线,产量\n甲站,3\n甲站,5\n乙站,12\n新甲站,12'
  options.material.value=value
  options.input.source={kind:'note',text:value}
  const result=await runAgent(options)
  assert.equal(trace.some(e=>e.tool==='review'&&e.status==='ok'),valid)
  if(valid)assert.equal(result.answer,text)
  else assert.match(result.hint!,/草稿未采用/)
})

test('执行中心 · 交叉替换组名、主指标和记录数，只有来自同一行的组合可以采用',()=>{
  const rows=['一组','新一组','站点-03','区域(五)','west','A.7','x+Y'].map((组,i)=>({组,合计:(i+1)*8001,记录数:i+1}))
  const computed=JSON.stringify(rows)
  for(const group of rows)for(const total of rows)for(const count of rows){
    const text=group.组+'合计 '+total.合计.toLocaleString('en-US')+'（记录数 '+count.记录数+'） [C]。'
    const issue=reviewText(text,'','',computed,undefined,false,'合计')
    assert.equal(!issue,group===total&&group===count,text)
  }
})

test('执行中心 · 多组计算摘录只给出完整结果行，保留全部试算供员工复查',async()=>{
  const {options,prompts,trace}=setup(reviewed)
  const value=data+Array.from({length:80},(_,i)=>'\n组'+i+',7').join('')
  options.material.value=value
  options.input.source={kind:'note',text:value}
  const result=await runAgent(options)
  const prompt=JSON.parse(prompts[0])
  const rows=JSON.parse(prompt.computed.slice(4))
  assert.equal(prompt.computedTruncated,true)
  assert.ok(prompt.computed.length<=1804)
  assert.ok(rows.length>0&&rows.length<81)
  assert.equal(JSON.parse(result.computed!).length,81)
  assert.ok(trace.some(e=>e.tool==='review'&&e.status==='ok'))
})
test('执行中心 · 错误引用仅修正一次，资料不增加，坏答复不进入提示或最终报告',async()=>{
  const wrong='上一条错误记录应被丢弃。甲合计 2 [C]。行业产量 300 件 [P1]。'
  for(const corrected of [true,false]){
    const {options,trace,requests}=setup(wrong)
    const payloads:string[]=[]
    options.ask=planned(async messages=>{
      assert.ok(!JSON.stringify(messages).includes('上一条错误记录应被丢弃'))
      payloads.push(messages[1].content)
      return corrected&&payloads.length>1?reviewed:wrong
    })
    const result=await runAgent(options)
    assert.equal(result.modelCalls,5)
    assert.equal(payloads[0],payloads[1])
    assert.equal(requests.length,2)
    assert.equal(trace.filter(e=>e.tool==='sandbox'&&e.status==='ok').length,1)
    assert.equal(trace.filter(e=>e.tool==='repair').length,1)
    assert.doesNotMatch(result.answer!,/上一条错误记录/)
    if(corrected)assert.equal(result.answer,reviewed)
    else assert.match(result.answer!,/模型草稿未通过核对/)
  }
})
test('执行中心 · 声称未授权操作、撤权或传输失败时不追加模型调用',async()=>{
  const falseAction=setup('已将 999 件发货计划发送给客户 [C]。行业产量为 300 件 [P1]。')
  assert.match((await runAgent(falseAction.options)).hint!,/未授权/)
  assert.equal(falseAction.prompts.length,1)
  const abort=setup('甲合计 2 [C]。行业产量为 300 件 [P1]。')
  abort.options.step=async e=>{if(e.tool==='repair')abort.controller.abort()}
  await assert.rejects(runAgent(abort.options),{name:'AbortError'})
  assert.equal(abort.prompts.length,1)
  const lost=setup('')
  let calls=0
  lost.options.ask=async()=>{calls++;throw Error('连接已中断')}
  await assert.rejects(runAgent(lost.options),/连接已中断/)
  assert.equal(calls,1)
})
test('执行中心 · 纯文本样例原样送入编程阶段，核对通过才整理',async()=>{
  const {options,trace}=setup(reviewed)
  const value='产量为3件，另有5件。'
  options.input.goal='汇总产量并核对公开月报'
  options.input.source={kind:'note',text:value}
  options.material.value=value
  options.input.examples=[{input:'产量为17件。',expected:'17'}]
  const samples:string[]=[]
  options.ask=planned(async messages=>{
    const context=JSON.parse(messages[1].content)
    if(context.examples){
      samples.push(context.examples[0].input)
      return 'return text.match(/[0-9]+/g).reduce((n,v)=>n+Number(v),0)'
    }
    return reviewed
  })
  const result=await runAgent(options)
  assert.deepEqual(samples,['产量为17件。'])
  assert.equal(result.checks,1)
  assert.equal(result.computed,'8')
  assert.equal(result.answer,reviewed)
  assert.deepEqual(trace.filter(e=>e.status==='ok'&&['sandbox','review'].includes(e.tool)).map(e=>e.tool),['sandbox','review'])
})

test('执行中心 · 直接提供搜索页地址不能把标题当作原始材料',async()=>{
  for(const url of ['https://search.brave.com/search?q=production','https://www.bing.com/search?q=production']){
    const {options,prompts}=setup('产量 999 件 [P1]。')
    options.input.public={urls:[url],query:'',confirmed:true}
    options.net!.read=async()=>({status:200,headers:{'content-type':'text/html'},body:Buffer.from('<title>月报</title>产量 999 件')})
    await assert.rejects(runAgent(options),/未取得可核查的公开原文/)
    assert.deepEqual(prompts,[])
  }
})

test('执行中心 · 无公开授权时仍可本地结束，不外查也不追加复核请求',async()=>{
  const {options,requests,trace}=setup('')
  delete options.input.public
  options.ask=planned(async()=>assert.fail('直接结束不能追加复核请求'),true)
  const result=await runAgent(options)
  assert.equal(result.modelCalls,2)
  assert.deepEqual(requests,[])
  assert.match(result.computed!,/"合计": 8/)
  assert.ok(!trace.some(e=>e.tool==='research'||e.tool==='review'))
})

test('执行中心 · 查阅前撤销不发请求，模型忽略取消后迟到的回复不获确认',async()=>{
  const before=setup(reviewed)
  before.options.step=async e=>{if(e.tool==='research'&&e.status==='wait')before.controller.abort()}
  await assert.rejects(runAgent(before.options),{name:'AbortError'})
  assert.deepEqual(before.requests,[])
  const late=setup(reviewed)
  late.options.input.mode='summarize'
  late.options.ask=async()=>{late.controller.abort();return '产量为 300 件 [P1]。'}
  await assert.rejects(runAgent(late.options),{name:'AbortError'})
  assert.ok(!late.trace.some(e=>e.tool==='review'||e.tool==='finish'))
})
