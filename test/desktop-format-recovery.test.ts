import assert from 'node:assert/strict'
import test from 'node:test'
import {checkStructuredAnswer} from '../server/chat/engine-wire.ts'
import {agentDecision,chooseDesktop,DesktopChoiceError} from '../server/desktop/choice.ts'

const signal=new AbortController().signal
function badEnvelope():never{
  checkStructuredAnswer('不要回传这个原始输出',{type:'object'})
  throw Error('expected rejection')
}

test('云电脑首轮可修复一次模型响应格式，不把错误原文带入下一次请求',async()=>{
  const prompts:string[]=[]
  const chosen=await chooseDesktop('打开快手',{},signal,async messages=>{
    prompts.push(JSON.stringify(messages))
    if(prompts.length===1)return badEnvelope()
    return JSON.stringify({action:'open',target:'快手'})
  })
  assert.deepEqual(chosen,{action:'open',target:'https://www.kuaishou.com/'})
  assert.equal(prompts.length,2)
  assert.notEqual(prompts[0],prompts[1])
  assert.doesNotMatch(prompts[1],/不要回传这个原始输出/)
})

test('重复格式失效只报告格式问题，不把它说成连接失败或自动扩大执行范围',async()=>{
  let calls=0
  await assert.rejects(chooseDesktop('我是谁',{},signal,async()=>{calls++;return badEnvelope()}),
    e=>e instanceof DesktopChoiceError&&e.message.includes('格式'))
  assert.equal(calls,2)
  calls=0
  const other=Error('本机模型未返回有效的结构化答复')
  await assert.rejects(chooseDesktop('我是谁',{},signal,async()=>{calls++;throw other}),e=>e===other)
  assert.equal(calls,1)
  calls=0
  await assert.rejects(chooseDesktop('打开快手',{},signal,async()=>{
    calls++
    return JSON.stringify({action:'open',target:'https://other.invalid/'})
  }),/目标网站/)
  assert.equal(calls,1)
})

test('操作后的观测失败不重复推理，取消后也不发起修复',async()=>{
  let calls=0
  const decide=agentDecision('继续看',{},async()=>{calls++;return badEnvelope()})
  await assert.rejects(decide({page:{state:'seen',host:'www.kuaishou.com',title:'首页',text:'视频',links:[]},
    history:[],remaining:2},signal),DesktopChoiceError)
  assert.equal(calls,1)
  const ctl=new AbortController()
  await assert.rejects(chooseDesktop('换一个',{},ctl.signal,async()=>{ctl.abort();return badEnvelope()}),{name:'AbortError'})
})
