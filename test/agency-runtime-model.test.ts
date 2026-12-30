import assert from 'node:assert/strict'
import {test} from 'node:test'
import {setImmediate as nextTurn} from 'node:timers/promises'
import {createAgencyModel,AgencyModelFailure} from '../server/agency/model.ts'
import {proposalLimit} from '../server/agency/planned-client.ts'

// Synthetic transport only. Never load the project settings or make an HTTP request.
const config={DEEPSEEK_OPENAI_BASE_URL:'https://tokenhub.tencentmaas.com/v1',
  DEEPSEEK_API_KEY:'fixture-credential-123',DEEPSEEK_MODEL:'deepseek/deepseek-flash'}
const model=()=>createAgencyModel(config,{planned:true})
const signal=new AbortController().signal
const frame=(delta:object,finish_reason:string|null=null)=>
  'data: '+JSON.stringify({choices:[{index:0,delta,finish_reason}]})+'\r\n\r\n'
const done='data: [DONE]\r\n\r\n'
const stream=(input:string)=>{
  const bytes=new TextEncoder().encode(input)
  return new Response(new ReadableStream({
    start(controller){
      for(let i=0;i<bytes.length;i+=7)controller.enqueue(bytes.slice(i,i+7))
      controller.close()
    }
  }),{headers:{'Content-Type':'text/event-stream; charset=utf-8'}})
}

test('规划参数按完整供应商和模型选择，结构化规划与复核保留原协议，默认模型不变',async t=>{
  const bodies:Record<string,unknown>[]=[]
  t.mock.method(globalThis,'fetch',async(url:URL,options:RequestInit)=>{
    assert.equal(url.href,config.DEEPSEEK_OPENAI_BASE_URL+'/chat/completions')
    assert.equal(options.redirect,'error')
    const body=JSON.parse(String(options.body))
    bodies.push(body)
    if(!body.stream||bodies.length===3)return Response.json({choices:[{message:{content:'{}'}}]})
    return stream(': heartbeat\r\n'+frame({role:'assistant',reasoning_content:'不得进入提议'})+
      frame({content:'{"说明":"中'})+frame({content:'文📎"}'},'stop')+'data: {"choices":[]}\n\n'+done)
  })
  const base=createAgencyModel(config)
  assert.equal(base.runtime,undefined)
  assert.equal(await base([],signal),'{}')
  assert.equal(bodies[0].stream,false)
  assert.equal(bodies[0].max_tokens,2048)
  const planned=model()
  assert.equal(planned.runtime?.contextWindow,1024000)
  assert.equal(planned.runtime?.threshold,921600)
  assert.equal(planned.runtime?.streamIdleTimeoutMs,300000)
  const schema={type:'object',properties:{verdict:{type:'string'}}}
  assert.equal(await planned([],signal,schema),'{"说明":"中文📎"}')
  assert.deepEqual(bodies[1].response_format,{type:'json_schema',json_schema:{name:'next_step',strict:true,schema}})
  assert.equal(bodies[1].max_tokens,proposalLimit)
  assert.equal(bodies[1].stream,true)
  assert.equal(await planned([],signal),'{}')
  assert.deepEqual(bodies[2].response_format,{type:'json_object'})
  assert.equal(bodies.length,3)
})

test('无隐式重试，大响应、半截、截断、额外工具指令、敏感输入和回显都不执行',async t=>{
  const replies=[
    ()=>stream(frame({content:'{}'})+done),
    ()=>stream(frame({content:'{}'},'length')+done),
    ()=>stream(frame({tool_calls:[{id:'x'}],content:'{}'},'stop')+done),
    ()=>stream(frame({content:'x'.repeat(proposalLimit+1)},'stop')+done),
    ()=>stream(frame({content:config.DEEPSEEK_API_KEY},'stop')+done),
    ()=>Response.json({choices:[{message:{content:'{}'},finish_reason:'content_filter'}]}),
    ()=>Response.json({error:config.DEEPSEEK_API_KEY},{status:429}),
  ]
  let calls=0
  t.mock.method(globalThis,'fetch',async()=>replies[calls++]())
  const ask=model()
  await assert.rejects(ask([{role:'user',content:'password=example'}],signal),AgencyModelFailure)
  await assert.rejects(ask([],signal,{description:config.DEEPSEEK_API_KEY}),AgencyModelFailure)
  assert.equal(calls,0)
  for(let i=0;i<replies.length;i++){
    await assert.rejects(ask([],signal),e=>e instanceof AgencyModelFailure&&!e.message.includes(config.DEEPSEEK_API_KEY))
    assert.equal(calls,i+1)
  }
})

test('流式空闲超时按新数据续期，主动停止保留取消原因',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  let controller:ReadableStreamDefaultController<Uint8Array>|undefined
  let network:AbortSignal|undefined
  t.mock.method(globalThis,'fetch',async(_url:URL,options:RequestInit)=>{
    network=options.signal!
    return new Response(new ReadableStream<Uint8Array>({
      start(c){
        controller=c
        network!.addEventListener('abort',()=>c.error(network!.reason),{once:true})
      }
    }),{headers:{'Content-Type':'text/event-stream'}})
  })
  const ask=model()
  const timed=assert.rejects(ask([],signal),/超时/)
  await nextTurn()
  t.mock.timers.tick(290000)
  controller!.enqueue(new TextEncoder().encode(frame({content:'{'})))
  await nextTurn()
  t.mock.timers.tick(290000)
  assert.equal(network!.aborted,false)
  t.mock.timers.tick(10000)
  await timed
  const user=new AbortController()
  const stopped=assert.rejects(ask([],user.signal),e=>e===user.signal.reason)
  await nextTurn()
  user.abort(Error('user cancelled'))
  await stopped
})
