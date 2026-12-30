import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {once} from 'node:events'
import {createServer} from 'node:http'
import test from 'node:test'
import type {Pool} from 'pg'
import {browserChoice} from '../server/agent/browser-choice.ts'
import {respond} from '../server/chat/assistant.ts'
import {closeEngine} from '../server/chat/engine.ts'
import {inherited} from '../server/chat/engine-process.ts'
import type {Message} from '../server/chat/engine-wire.ts'
import type {ThreadData} from '../server/chat/history.ts'
import type {ChatEvent,Turn} from '../shared/chat.ts'
import {draftContext} from '../shared/chat-edit.ts'

const session={actor:'lin' as const,tenant:'example',rev:1}
// Only the current conversation may be touched. A desk or memory lookup fails.
function conversation(thread:ThreadData){
  return {connect:async()=>({release(){},async query(sql:string,args:unknown[]){
    if(sql.includes('FROM sessions'))return {rowCount:1,rows:[session]}
    if(sql.includes('FROM flows')){
      assert.deepEqual(args,['conversation-lin'])
      return {rowCount:1,rows:[{rev:thread.rev,body:thread}]}
    }
    if(sql.startsWith('UPDATE flows')){
      assert.equal(args[1],'conversation-lin')
      return {rowCount:1,rows:[{rev:thread.rev+1}]}
    }
    assert.match(sql,/^(BEGIN|COMMIT|ROLLBACK|SET LOCAL ROLE|SELECT set_config|SELECT pg_notify)/)
  }})} as unknown as Pool
}

test('完整对话使用模拟流，选择失败可文字答复，修改文稿可以保留结尾',async t=>{
  const requests:Message[][]=[]
  const outputs:string[]=[]
  const server=createServer(async(req,res)=>{
    if(req.url==='/health'){res.writeHead(200).end('{}');return}
    let raw=''
    for await(const part of req)raw+=part
    requests.push(JSON.parse(raw).messages)
    const content=outputs.shift()
    const frame=JSON.stringify({choices:[{delta:{content},finish_reason:'stop'}]})
    res.writeHead(200,{'content-type':'text/event-stream'}).end('data: '+frame+'\n\ndata: [DONE]\n\n')
  })
  const prior=process.env
  t.after(async()=>{
    await closeEngine()
    server.closeAllConnections()
    server.close()
    process.env=prior
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const address=server.address()
  assert.ok(address&&typeof address==='object')
  process.env={NEXUS_LOCAL_REVIEW:'1',NEXUS_LOCAL_MODEL:'Qwen3-4B-Q4_K_M',NEXUS_MODEL_SESSION_PORT:String(address.port),
    NEXUS_LOCAL_BASE_URL:'http://127.0.0.1:'+address.port+'/v1',NEXUS_MODEL_SESSION_KEY:randomBytes(32).toString('hex')}
  assert.equal(inherited()?.port,address.port)

  const doc:Turn={desk:'general',kind:'document',key:'draft',text:'帮我起草一份通知',output:'早先未编辑的文稿',
    title:'文稿',model:'fixture',created:new Date().toISOString(),steps:[],refs:[],elapsed:1}
  const thread:ThreadData={id:'thread',turns:[],pins:{},rev:1}
  const signal=new AbortController().signal
  await t.test('连续无效结构仅回退到文字答复，不读取其他来源、桌面摘要或访问网站',async()=>{
    outputs.push('{','{"desk":"sales","action":"investigate","extra":true}','四。')
    const events:ChatEvent[]=[]
    const result=await respond(conversation(thread),session,thread,{source:'auto',text:'二加二是多少？'},
      e=>events.push(e),signal,async()=>assert.fail('不应访问网站'),true,[{goal:'桌面私有信息',result:'过往操作'}])
    assert.equal(requests.length,3)
    assert.doesNotMatch(JSON.stringify(requests),/桌面私有信息/)
    assert.equal(result.turns.length,1)
    assert.equal(result.turns[0].desk,'general')
    assert.equal(result.turns[0].output,'四。')
    assert.deepEqual(result.turns[0].refs,[])
    assert.deepEqual(events.filter(e=>e.type==='token'),[{type:'token',text:'四。'}])
  })
  await t.test('经过多轮问答后，按手动修改的完整文稿改写，选择器不见正文',async()=>{
    requests.length=0
    outputs.length=0
    outputs.push('{"desk":"general","action":"revise"}','新稿')
    const turns=[doc,...Array.from({length:5},(_,i):Turn=>({...doc,key:'q'+i,kind:'answer',text:'问题'+i,output:'解答'+i}))]
    const state={...thread,turns}
    const content='手动修改的正文'+'材料'.repeat(1200)+'尾注请保留'
    const result=await respond(conversation(state),session,state,{source:'auto',text:'再短一点，保留尾注',edited:{key:doc.key,content}},
      ()=>{},signal)
    assert.equal(requests.length,2)
    assert.doesNotMatch(JSON.stringify(requests[0]),/手动修改的正文|尾注请保留/)
    assert.ok(requests[1].some(m=>m.content.includes(content)))
    assert.doesNotMatch(JSON.stringify(requests[1]),/早先未编辑的文稿/)
    assert.equal(result.turns.at(-1)?.kind,'document')
    assert.equal(result.turns[0].output,doc.output)
    // Older pages attach unsaved edits to every chat. Do not forward them,
    // even if the document is the immediately preceding turn.
    for(const sample of [state,{...thread,turns:[doc]}]){
      requests.length=0
      outputs.push('{"desk":"general","action":"answer"}','四。')
      await respond(conversation(sample),session,sample,{source:'auto',text:'二加二是多少？',edited:{key:doc.key,content}},
        ()=>{},signal)
      assert.doesNotMatch(JSON.stringify(requests),/手动修改的正文|尾注请保留|早先未编辑的文稿/)
    }
  })
  await t.test('仅网页选择器格式失配时保留文字答复，越权目标或浏览执行失败继续报错',async()=>{
    const input={source:'auto' as const,text:'水循环怎么解释？'}
    const plan='{"desk":"general","action":"answer"}'
    const ask=(browse:()=>Promise<undefined>)=>respond(conversation(thread),session,thread,input,()=>{},signal,browse)
    for(const invalid of ['{','{}']){
      requests.length=0
      outputs.length=0
      outputs.push(plan,invalid,'水蒸发后形成水汽。')
      const result=await ask(async()=>{
        await browserChoice(input.text,signal)
        assert.fail('不能返回网页操作')
      })
      assert.equal(requests.length,3)
      assert.match(requests[2][0].content,/未.*网页/)
      assert.equal(result.turns[0].output,'水蒸发后形成水汽。')
      assert.ok(result.turns[0].steps.some(s=>s.detail.includes('未访问网站')))
    }
    for(const bad of ['{"action":"open","target":"https://example.org/"}','{"action":"write_file","target":"x"}']){
      outputs.push(plan,bad)
      await assert.rejects(ask(async()=>{
        await browserChoice(input.text,signal)
        assert.fail('不能返回网页操作')
      }),/未访问网站/)
    }
    for(const error of [Error('本机模型未返回有效的结构化答复'),Error('网页中断'),new DOMException('取消','AbortError')]){
      outputs.push(plan)
      await assert.rejects(ask(async()=>{throw error}),e=>e===error)
    }
  })
})

test('手改文稿只随直接改稿或明确的文稿指代提交，换题和自带原文不附带草稿',()=>{
  for(const q of ['二加二是多少？','换一个视频','用口语解释一下太阳为什么发光','用一句话总结这页',
    '帮我写一封简短的报名邮件','换个例子解释三角函数','请翻译这句话：再短一点','润色以下材料：请修改标题',
    '不要改写','再写一封新邮件','帮我搜索“如何修改材料”','如何修改软件配置？'])
    assert.equal(draftContext(q),undefined,q)
  for(const q of ['再短一点，保留尾注','再短一点？','语气要亲切些','再口语一点，改成一条微信，保留我写的问题。','Make it shorter.'])
    assert.equal(draftContext(q),'revision',q)
  assert.equal(draftContext('看看这份文稿有问题吗？'),'explicit')
})
