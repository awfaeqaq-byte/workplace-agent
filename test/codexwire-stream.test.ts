import test from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {existsSync} from 'node:fs'
import {mkdtempDisposable,readFile,writeFile} from 'node:fs/promises'
import {createServer} from 'node:http'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {codexGenerate,codexStatus,codexWarm} from '../server/chat/codex.ts'
import {closeEngine,generate} from '../server/chat/engine.ts'
import type {Generation} from '../server/chat/engine-wire.ts'
import {chatModel} from '../server/chat/interactive.ts'

const message=(content:string)=>[{role:'user' as const,content}]
const signal=new AbortController().signal
async function checkChatModel(exposure:'local'|'external'){
  let checks=0
  const model=chatModel(async()=>{checks++})
  assert.equal(model.exposure,exposure)
  const proposal=await model.propose(message('模型提议'),signal,{type:'object'})
  assert.deepEqual(JSON.parse(proposal),{ok:true})
  const tokens:string[]=[]
  const text=await model.answer(message('输出文字'),{signal,onToken:s=>tokens.push(s)})
  assert.equal(text,'确认')
  assert.equal(tokens.join(''),text)
  assert.equal(checks,2)
}

async function promptly<T>(job:Promise<T>){
  const timer=new AbortController()
  try{
    return await Promise.race([job,wait(2000,undefined,{signal:timer.signal}).then(()=>assert.fail('未及时释放模型请求'))])
  }finally{timer.abort()}
}

// A local executable, with no access to a real login or model. No line break
// after the last frame, and a UTF-8 character split across two writes.
const fixture='#!'+process.execPath+'\n'+String.raw`
const fs=require('node:fs')
const op=process.argv[2]
fs.appendFileSync(__dirname+'/calls',op+'\n')
if(op==='login'){
  const check=setInterval(()=>{if(fs.existsSync(__dirname+'/release'))clearInterval(check)},10)
}else{
  const input=fs.readFileSync(0,'utf8')
  const send=(type,extra)=>console.log(JSON.stringify({type,...extra}))
  const item=(text,phase)=>send('item.completed',{item:{type:'agent_message',text,phase}})
  send('turn.started')
  item('诊断信息','commentary')
  if(input.includes('失败挂起')){
    item('测试片段')
    send('turn.failed',{error:{message:'诊断信息'}})
    setTimeout(()=>process.exit(7),10000)
  }else if(input.includes('拆包')){
    const bytes=Buffer.from(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'确认✅',phase:'final_answer'}})+'\r\n')
    const cut=bytes.indexOf('✅')+1
    process.stdout.write(bytes.subarray(0,cut))
    setTimeout(()=>{
      process.stdout.write(bytes.subarray(cut))
      item('诊断信息','commentary')
      process.stdout.write('{"type":"turn.completed"}')
    },20)
  }else{
    if(input.includes('工具事件样本'))send('item.started',{item:{type:'command_execution'}})
    if(input.includes('输出过大'))process.stdout.write(' '.repeat(2000001))
    if(input.includes('重复字段'))console.log('{"type":"turn.failed","type":"item.completed","item":{"type":"reasoning"}}')
    if(input.includes('模型提议'))item('{"ok":true}')
    else if(input.includes('数组样本'))item('[]')
    else if(!input.includes('仅进度'))item('确认')
    send('turn.completed')
  }
}
`

test('Codex · 登录检查、流中故障和发送前复核可分别停止，后续提问沿用同一个模型入口',async t=>{
  await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-wire-'))
  const bin=join(dir.path,'mock.cjs')
  const log=join(dir.path,'calls')
  await writeFile(bin,fixture,{mode:0o700})
  const old=process.env
  t.after(()=>{process.env=old})
  process.env={HOME:dir.path,CODEX_HOME:dir.path,TMPDIR:dir.path,NEXUS_CODEX_CHAT:'1',NEXUS_CODEX_BIN:bin}
  const chunks:string[]=[]
  const ask=(q:string,opts:Partial<Generation>={})=>codexGenerate(message(q),{signal,onToken:s=>chunks.push(s),...opts})
  await t.test('取消单个等待者不干扰共用的登录检查',async()=>{
    const stop=new AbortController()
    const waiting=assert.rejects(ask('等待',{signal:stop.signal}),{name:'AbortError'})
    const other=codexWarm()
    try{
      for(let i=0;i<200&&!existsSync(log);i++)await wait(10)
      assert.ok(existsSync(log))
      stop.abort()
      await promptly(waiting)
      assert.equal(codexStatus().state,'starting')
    }finally{
      await writeFile(join(dir.path,'release'),'')
      await Promise.all([waiting,other])
    }
    assert.equal(await readFile(log,'utf8'),'login\n')
  })
  await t.test('已取消的权限复核不再占用前台，迟到的许可无法发出旧问题',async()=>{
    const stop=new AbortController()
    const check=Promise.withResolvers<void>(),entered=Promise.withResolvers<void>()
    const waiting=assert.rejects(ask('旧问题',{signal:stop.signal,beforeSend:()=>{entered.resolve();return check.promise}}),
      {name:'AbortError'})
    try{
      await promptly(entered.promise)
      stop.abort()
      await promptly(waiting)
      assert.equal(await ask('新问题'),'确认')
    }finally{
      check.resolve()
      await waiting
    }
    assert.equal(await readFile(log,'utf8'),'login\nexec\n')
  })
  await t.test('在复核过程中关闭 Codex 时不发送问题',async()=>{
    const before=await readFile(log,'utf8')
    try{
      await assert.rejects(ask('撤回',{beforeSend:async()=>{delete process.env.NEXUS_CODEX_CHAT}}))
      assert.equal(await readFile(log,'utf8'),before)
    }finally{process.env.NEXUS_CODEX_CHAT='1'}
  })
  await t.test('切换登录目录后，首轮重新检查，旧复核无法继续',async()=>{
    const before=await readFile(log,'utf8')
    try{
      const beforeSend=async()=>{process.env.CODEX_HOME=join(dir.path,'other')}
      await assert.rejects(ask('旧目录',{beforeSend}),/登录/)
      assert.equal(codexStatus().state,'cold')
      assert.equal(await readFile(log,'utf8'),before)
      assert.equal(await ask('新目录'),'确认')
      assert.equal(await readFile(log,'utf8'),before+'login\nexec\n')
    }finally{process.env.CODEX_HOME=dir.path}
  })
  await t.test('要求对象时拒绝其他 JSON 值，不向调用方展示',async()=>{
    chunks.length=0
    await assert.rejects(ask('数组样本',{jsonSchema:{type:'object'}}),/结构化/)
    assert.deepEqual(chunks,[])
  })
  await t.test('程序路径失效可恢复，不回传路径或系统报错',async()=>{
    try{
      process.env.NEXUS_CODEX_BIN=join(dir.path,'missing.cjs')
      await promptly(assert.rejects(ask('失效'),(e:Error)=>{
        assert.doesNotMatch(e.message,/missing\.cjs|ENOENT/)
        return true
      }))
    }finally{process.env.NEXUS_CODEX_BIN=bin}
    assert.equal(await ask('恢复'),'确认')
  })
  await t.test('只交付完整答复，进度消息不覆盖最终答案',async()=>{
    chunks.length=0
    assert.equal(await ask('拆包'),'确认✅')
    assert.deepEqual(chunks,['确认✅'])
  })
  for(const mode of ['仅进度','工具事件样本','输出过大','重复字段','失败挂起']){
    await t.test(mode+' · 丢弃所有片段并允许重试',async()=>{
      chunks.length=0
      const stop=new AbortController()
      try{
        await promptly(assert.rejects(ask(mode,{signal:stop.signal}),(e:Error)=>{
          assert.doesNotMatch(e.message,/诊断信息|测试片段|mock\.cjs/)
          if(mode==='工具事件样本')assert.match(e.message,/拒绝未经授权的模型动作/)
          return true
        }))
      }finally{stop.abort()}
      assert.deepEqual(chunks,[])
      assert.equal(await ask('重试'),'确认')
    })
  }
  await t.test('Codex 通过共用入口先提议再作答，两次都复核权限',()=>checkChatModel('external'))
})

test('本机引擎 · 取消复核后可继续处理下一轮，结构化数据验证通过前不发送片段',async t=>{
  const requests:string[]=[]
  const frame=(content:string)=>'data: '+JSON.stringify({choices:[{delta:{content}}]})+'\n\n'
  const server=createServer(async(req,res)=>{
    if(req.url==='/health'){res.end('{}');return}
    let raw=''
    for await(const part of req)raw+=part
    const q=JSON.parse(raw).messages[0].content
    requests.push(q)
    res.setHeader('content-type','text/event-stream')
    if(q==='输出文字'){res.end(frame('确')+frame('认')+'data: [DONE]\n\n');return}
    if(q==='嵌套'){
      res.end(frame('<think><ana')+frame('lysis>内部</analysis>隐藏')+frame('</think>答复')+'data: [DONE]\n\n')
      return
    }
    if(q==='损坏'){
      const bytes=Buffer.from(frame('{"ok":"!"}')+'data: [DONE]\n\n')
      bytes[bytes.indexOf('!')]=0xff
      res.end(bytes)
      return
    }
    res.end(frame('{"ok":')+frame(q==='错误'?'?}':'true}')+'data: [DONE]\n\n')
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const addr=server.address()
  assert.ok(addr&&typeof addr==='object')
  const old=process.env
  t.after(async()=>{
    await closeEngine()
    server.closeAllConnections()
    server.close()
    process.env=old
  })
  process.env={NEXUS_LOCAL_REVIEW:'1',NEXUS_LOCAL_BASE_URL:'http://127.0.0.1:'+addr.port+'/v1',
    NEXUS_LOCAL_MODEL:'Qwen3-4B-Q4_K_M',NEXUS_LOCAL_TIMEOUT_MS:'60000',NEXUS_MODEL_SESSION_KEY:'a'.repeat(64),
    NEXUS_MODEL_SESSION_PORT:String(addr.port)}
  const stop=new AbortController()
  const check=Promise.withResolvers<void>(),entered=Promise.withResolvers<void>()
  const waiting=assert.rejects(generate(message('旧问题'),{signal:stop.signal,beforeSend:()=>{entered.resolve();return check.promise}}),
    {name:'AbortError'})
  const chunks:string[]=[]
  const onToken=(s:string)=>chunks.push(s)
  const ask=(q:string)=>generate(message(q),{signal,jsonSchema:{type:'object'},onToken})
  try{
    await promptly(entered.promise)
    stop.abort()
    await promptly(waiting)
    await promptly(assert.rejects(ask('错误'),/结构化/))
  }finally{check.resolve()}
  assert.deepEqual(chunks,[])
  await assert.rejects(ask('损坏'))
  assert.deepEqual(chunks,[])
  assert.equal(await ask('成功'),'{"ok":true}')
  assert.deepEqual(chunks,['{"ok":true}'])
  chunks.length=0
  assert.equal(await generate(message('嵌套'),{signal,onToken}),'答复')
  assert.deepEqual(chunks,['答复'])
  assert.deepEqual(requests,['错误','损坏','成功','嵌套'])
  await t.test('本机模型通过共用入口先提议再作答，两次都复核权限',()=>checkChatModel('local'))
})
