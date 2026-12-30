import {StructuredAnswerError} from '../server/chat/engine-wire.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import {route} from '../server/chat/assistant.ts'
import type {Turn} from '../shared/chat.ts'

const prior:Turn={desk:'sales',kind:'mail',text:'跟进远川',output:'客户私稿正文',refs:[],key:'draft',
  title:'回访信',model:'fixture',elapsed:1,steps:[],created:'2026-12-29T00:00:00Z'}
const simple={desk:'general',action:'answer'}
const auto=(text:string)=>({source:'auto' as const,text})
const signal=new AbortController().signal

test('换题和普通业务词听取模型判断，不沿用上轮客户或推进时钟',async()=>{
  for(const text of ['为什么夜空是黑的？','这道题怎么解？','会议效率一般怎么衡量？','如何设计库存管理系统？',
    '帮我写一封简短的报名邮件','请用一句话说明光合作用','用口语解释一下太阳为什么发光','换个例子解释三角函数']){
    let calls=0
    const selected=await route(auto(text),prior,signal,async()=>{calls++;return JSON.stringify(simple)})
    assert.equal(selected.desk,'general',text)
    assert.equal(selected.move,false,text)
    assert.equal(calls,1)
  }
  const hint=await route(auto('上次缺的那份收到了吗？'),prior,signal,async()=>JSON.stringify(simple))
  assert.equal(hint.desk,'sales')
  const revise=await route(auto('语气要亲切些'),prior,signal,async()=>JSON.stringify({desk:'sales',action:'revise'}))
  assert.deepEqual(revise,{desk:'sales',isRevision:true,wantsText:true,move:false})
  const chosen=await route(auto('比较一下油价对库存的影响'),undefined,signal,async()=>JSON.stringify({...simple,desk:'supply'}))
  assert.equal(chosen.desk,'supply')
})

test('模型选路保留请求结尾，格式错误只补问一次，不回传无效输出或私人资料',async()=>{
  const input=auto('材料'.repeat(500)+'请只归纳最后一段。')
  const hidden={...prior,text:'隐私提问',refs:[{id:'personal-1',title:'记忆',quote:'仅自己可见'}]}
  for(const bad of ['{','{"desk":"sales","action":"write","desk":"oa"}','{"desk":"sales","action":"other"}',
    '{"desk":"sales","action":"write","debug":"错误载荷"}',null]){
    const calls:string[]=[]
    const result=await route(input,hidden,signal,async(messages,passed,schema)=>{
      assert.equal(passed,signal)
      assert.ok(schema?.properties)
      const body=JSON.stringify(messages)
      assert.doesNotMatch(body,/隐私提问|客户私稿正文|仅自己可见|错误载荷/)
      assert.equal(JSON.parse(messages[1].content).最新要求,input.text)
      calls.push(body)
      if(calls.length===1){
        if(bad===null)throw new StructuredAnswerError()
        return bad
      }
      return JSON.stringify(simple)
    })
    assert.equal(calls.length,2)
    assert.notEqual(calls[0],calls[1])
    assert.equal(result.desk,'general')
    assert.equal(result.move,false)
  }
})

test('选择修正有次数上限，不得掩盖取消、授权失效、推理或传输错误',async()=>{
  const input=auto('请给个例子')
  let calls=0
  await assert.rejects(route(input,prior,signal,async()=>{calls++;return '{}'}),/模型未能选择任务/)
  assert.equal(calls,2)
  for(const failure of [Object.assign(Error('权限已变动'),{statusCode:409}),Error('本机推理连接中断'),Error('本机模型未返回有效的结构化答复'),Error('拒绝未经授权的模型动作')]){
    calls=0
    await assert.rejects(route(input,prior,signal,async()=>{calls++;throw failure}),e=>e===failure)
    assert.equal(calls,1)
  }
  const stop=new AbortController()
  calls=0
  await assert.rejects(route(input,prior,stop.signal,async()=>{calls++;stop.abort();return '{}'}),{name:'AbortError'})
  await assert.rejects(route(input,prior,stop.signal,async()=>{calls++;return '{}'}),{name:'AbortError'})
  assert.equal(calls,1)
})
