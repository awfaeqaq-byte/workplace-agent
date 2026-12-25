import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {randomBytes} from 'node:crypto'
import {engineStatus,warm,generate,closeEngine} from '../server/chat/engine.ts'
import {inherited} from '../server/chat/engine-process.ts'

const message=(content:string)=>[{role:'user' as const,content}]
const frame=(content:string,extra={})=>'data: '+JSON.stringify({choices:[{delta:{content,...extra},finish_reason:null}]})+'\r\n\r\n'
const done='data: [DONE]\r\n\r\n'

test('聊天引擎 · 回环复用、流式答复、约束、重试与取消',async t=>{
  const key=randomBytes(32).toString('hex')
  const model='Qwen3-4B-Q4_K_M'
  let health=0,allow=false
  const prompts:string[]=[]
  const server=createServer(async(req,res)=>{
    assert.equal(req.headers.authorization,'Bearer '+key)
    assert.equal(req.headers.cookie,undefined)
    if(req.url==='/health'){
      health++
      res.writeHead(allow?200:503).end('{}')
      return
    }
    assert.equal(req.url,'/v1/chat/completions')
    let raw=''
    for await(const data of req)raw+=data
    assert.equal(raw.includes(key),false)
    const packet=JSON.parse(raw)
    assert.equal(packet.stream,true)
    assert.equal(packet.model,model)
    assert.equal(packet.tools,undefined)
    assert.equal(packet.chat_template_kwargs.enable_thinking,false)
    const q=packet.messages[0].content
    prompts.push(q)
    if(q==='redirect'){res.writeHead(302,{location:'/health'}).end();return}
    res.writeHead(200,{'content-type':'text/event-stream; charset=utf-8'})
    if(q==='cancel'){res.write(frame('开头'));return}
    if(q==='key'){res.end(frame(key.slice(0,16))+frame(key.slice(16))+done);return}
    if(q==='tool'){res.end(frame('',{tool_calls:[{name:'x'}]})+done);return}
    if(q==='route'){
      assert.equal(packet.response_format.type,'json_schema')
      assert.equal(packet.response_format.json_schema.schema.type,'object')
      assert.equal(packet.temperature,0)
      assert.equal(packet.max_tokens,188)
      res.end(frame('{"action":"list"}')+done)
      return
    }
    if(q==='corrupt'){res.end('data: !bad\n\n');return}
    const bytes=Buffer.from(frame('',{reasoning_content:'内部文本'})+frame('<thi')+frame('nk>不可见</th')+
      frame('ink>你好')+frame('，世界')+done)
    const split=bytes.indexOf(Buffer.from('你'))+1
    res.write(bytes.subarray(0,split))
    res.end(bytes.subarray(split))
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const address=server.address()
  assert.ok(address&&typeof address!=='string')
  const port=String(address.port)
  const vars={
    // The loopback peer above sends scripted SSE. There is no model executable.
    NEXUS_DISABLE_LOCAL_MODEL:'0',NEXUS_LOCAL_REVIEW:'1',NEXUS_LOCAL_BASE_URL:'http://127.0.0.1:'+port+'/v1',NEXUS_LOCAL_MODEL:model,
    NEXUS_LOCAL_TIMEOUT_MS:'60000',NEXUS_MODEL_SESSION_KEY:key,NEXUS_MODEL_SESSION_PORT:port,
  }
  const prior=Object.keys(vars).map(k=>[k,process.env[k]] as const)
  t.after(async()=>{
    await closeEngine()
    server.closeAllConnections()
    server.close()
    for(const [k,v] of prior)if(v===undefined)delete process.env[k];else process.env[k]=v
  })
  Object.assign(process.env,vars)
  for(const bad of ['http://example.invalid/v1','http://localhost:'+port+'/v1','http://127.0.0.1:1/v1']){
    process.env.NEXUS_LOCAL_BASE_URL=bad
    assert.equal(inherited(),null)
  }
  Object.assign(process.env,vars)
  assert.equal(inherited()?.port,address.port)
  assert.equal(engineStatus().state,'cold')
  await assert.rejects(warm(),/未就绪/)
  assert.equal(engineStatus().state,'error')
  allow=true
  await Promise.all([warm(),warm(),warm()])
  assert.equal(health,2)
  assert.equal(engineStatus().state,'ready')
  const signal=new AbortController().signal
  const tokens:string[]=[]
  assert.equal(await generate(message('chat'),{signal,onToken:v=>tokens.push(v)}),'你好，世界')
  assert.equal(tokens.join(''),'你好，世界')
  assert.equal(await generate(message('route'),{signal,jsonSchema:{type:'object'},temperature:0,maxTokens:188}),'{"action":"list"}')
  for(const mode of ['redirect','corrupt','tool','key']){
    const out:string[]=[]
    await assert.rejects(generate(message(mode),{signal,onToken:v=>out.push(v)}))
    assert.equal(out.join(''),'')
    assert.ok(!JSON.stringify(engineStatus()).includes(key))
  }
  const cancel=new AbortController()
  const stop=generate(message('cancel'),{signal:cancel.signal,onToken:()=>{
    assert.equal(engineStatus().state,'generating')
    cancel.abort()
  }})
  await assert.rejects(stop,{name:'AbortError'})
  await assert.rejects(generate(message('already aborted'),{signal:AbortSignal.abort()}))
  assert.equal(await generate(message('again'),{signal}),'你好，世界')
  assert.ok(!prompts.includes('already aborted'))
  assert.equal(health,2)
  await Promise.all([closeEngine(),closeEngine()])
  assert.equal(engineStatus().state,'cold')
  assert.equal(await generate(message('restart'),{signal}),'你好，世界')
  assert.equal(health,3)
  const active=Promise.withResolvers<void>()
  const blocked=generate(message('cancel'),{signal,onToken:()=>active.resolve()})
  const interrupted=assert.rejects(blocked,{name:'AbortError'})
  await active.promise
  const queued=new AbortController()
  const pending=generate(message('skip queued'),{signal:queued.signal})
  queued.abort()
  await assert.rejects(pending,{name:'AbortError'})
  await closeEngine()
  await interrupted
  assert.ok(!prompts.includes('skip queued'))
  assert.equal(engineStatus().state,'cold')
  assert.equal(await generate(message('after close'),{signal}),'你好，世界')
})
