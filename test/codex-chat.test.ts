import test from 'node:test'
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {mkdtempDisposable,readFile,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'

// This executable has no SDK, network requests or real account. Record names
// of inherited variables only, never their values.
const fixture=`#!${process.execPath}
const fs=require('node:fs')
const args=process.argv.slice(2)
const stdin=args[0]==='exec'?fs.readFileSync(0,'utf8'):''
const record={args,stdin,env:Object.keys(process.env),cwd:process.cwd()}
fs.appendFileSync(__dirname+'/calls',JSON.stringify(record)+'\\n')
if(args[0]==='login'&&args[1]==='status'){
  console.error('Logged in using ChatGPT')
  process.exit(0)
}
if(args[0]!=='exec')process.exit(2)
const send=(type,data={})=>console.log(JSON.stringify({type,...data}))
const item=(type,text)=>send('item.completed',{item:{type,text}})
send('turn.started')
item('error','warning-only')
item('reasoning','internal-only')
console.error('stderr-only')
if(stdin.includes('hold-open')){
  fs.writeFileSync(__dirname+'/started','1')
  setTimeout(()=>process.exit(3),8000)
}else{
  if(stdin.includes('malformed'))console.log('not-json')
  if(stdin.includes('sensitive-reply'))item('agent_message','口令:fixture')
  else if(stdin.includes('json-reply'))item('agent_message','{"desk":"general"}')
  else if(!stdin.includes('no-answer'))item('agent_message','已收到，明天见。')
  if(stdin.includes('failed-turn'))send('turn.failed',{error:{message:'diagnostic-only'}})
  else if(!stdin.includes('truncated'))send('turn.completed')
  if(stdin.includes('bad-exit'))process.exitCode=1
}
`

type Call={args:string[];stdin:string;env:string[];cwd:string}
const message=(content:string)=>[{role:'user' as const,content}]
test('Codex 对话 · 仅手动启用的本机进程可使用隔离 CLI',async t=>{
  await using tmp=await mkdtempDisposable(join(tmpdir(),'nexus-codex-'))
  const bin=join(tmp.path,'fake codex.cjs')
  await writeFile(bin,fixture,{mode:0o700})
  const prior=process.env
  t.after(()=>{process.env=prior})
  process.env={
    HOME:tmp.path,CODEX_HOME:tmp.path,TMPDIR:tmp.path,PATH:'/usr/bin:/bin',
    NEXUS_CODEX_BIN:bin,NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LIVE_MODEL:'0',
    OPENAI_API_KEY:'fixture',DATABASE_URL:'fixture',NEXUS_MODEL_SESSION_KEY:'fixture',
  }
  const {codexEnabled,codexStatus,codexWarm,codexGenerate}=await import('../server/chat/codex.ts')
  const calls=async():Promise<Call[]>=>{
    const log=await readFile(join(tmp.path,'calls'),'utf8')
    return log.trim().split('\n').map(line=>JSON.parse(line))
  }
  const chunks:string[]=[]
  const generate=(input:string,signal=new AbortController().signal)=>
    codexGenerate(message(input),{signal,onToken:token=>chunks.push(token)})
  await t.test('默认关闭，团队、代理及后台进程不准启动 CLI，敏感问题拒绝发送',async()=>{
    assert.equal(codexEnabled(),false)
    await assert.rejects(codexWarm())
    process.env.NEXUS_CODEX_CHAT='1'
    for(const key of ['NEXUS_PUBLIC_ORIGIN','NEXUS_PUBLIC_PROXY','NEXUS_WORKER_ID']){
      process.env[key]=key==='NEXUS_PUBLIC_ORIGIN'?'https://team.invalid':'1'
      assert.equal(codexEnabled(),false,key)
      await assert.rejects(generate('disabled'))
      delete process.env[key]
    }
    assert.equal(codexEnabled(),true)
    await assert.rejects(generate('口令:fixture'),/拒绝/)
    await assert.rejects(generate('文'.repeat(45000)),/过长/)
    assert.ok(!existsSync(join(tmp.path,'calls')))
  })
  await t.test('相对路径拒绝执行，并发预热合并为一次登录检查，不调用模型',async()=>{
    process.env.NEXUS_CODEX_BIN='relative/fake.cjs'
    try{
      await assert.rejects(codexWarm())
      assert.equal(codexStatus().state,'missing')
    }finally{process.env.NEXUS_CODEX_BIN=bin}
    await Promise.all([codexWarm(),codexWarm(),codexWarm()])
    assert.equal(codexStatus().state,'ready')
    assert.equal(codexStatus().provider,'codex')
    assert.deepEqual((await calls()).map(c=>c.args.slice(0,2)),[['login','status']])
  })
  await t.test('只经 stdin 传递问题，关闭用户配置、工具及记忆，最终答复仅回调一次',async()=>{
    const question='请确认明天的安排 $(echo test)'
    const reply=await generate(question)
    assert.equal(reply,'已收到，明天见。')
    assert.deepEqual(chunks,[reply])
    const log=await calls()
    for(const call of log){
      for(const key of ['OPENAI_API_KEY','DATABASE_URL','NEXUS_MODEL_SESSION_KEY'])assert.ok(!call.env.includes(key),key)
    }
    const exec=log.filter(c=>c.args[0]==='exec')
    assert.equal(exec.length,1)
    const [{args,stdin,cwd}]=exec
    assert.notEqual(cwd,process.cwd())
    assert.ok(!existsSync(cwd),'执行完毕应清理临时目录')
    assert.equal(args.at(-1),'-')
    assert.ok(stdin.includes(question))
    assert.ok(!args.join(' ').includes(question))
    for(const flag of ['--ignore-user-config','--skip-git-repo-check','--ephemeral','--no-subagents','--no-read-memories','--json']){
      assert.ok(args.includes(flag),flag)
    }
    assert.equal(args[args.indexOf('--sandbox')+1],'read-only')
    assert.equal(args[args.indexOf('--web-search')+1],'disabled')
    assert.equal(args[args.indexOf('-m')+1],'gpt-6.1-sol')
    assert.ok(args.includes('model_provider="openai_http"'))
    assert.ok(args.some(arg=>arg.includes('requires_openai_auth=true')&&arg.includes('supports_websockets=false')))
    const disabled=args.filter((_,i)=>args[i-1]==='--disable')
    for(const tool of ['shell_tool','unified_exec','computer_use','apps','hooks','plugins','image_generation','multi_agent','multi_agent_v2','memories']){
      assert.ok(disabled.includes(tool),tool)
    }
  })
  await t.test('无回复、失败、缺少结束帧及非零退出均不展示片段或原始报错',async()=>{
    chunks.length=0
    for(const scenario of ['no-answer','failed-turn','truncated','bad-exit','sensitive-reply','malformed']){
      await assert.rejects(generate(scenario),(err:Error)=>{
        assert.doesNotMatch(err.message,/stderr-only|diagnostic-only|internal-only|warning-only/)
        return true
      })
      assert.deepEqual(chunks,[],scenario)
    }
  })
  await t.test('要求结构化答复时，普通文本不传给调用方',async()=>{
    const options={signal:new AbortController().signal,jsonSchema:{type:'object'},onToken:(text:string)=>chunks.push(text)}
    await assert.rejects(codexGenerate(message('plain'),options),/结构化/)
    assert.deepEqual(chunks,[])
    const answer=await codexGenerate(message('json-reply'),options)
    assert.deepEqual(JSON.parse(answer),{desk:'general'})
    assert.deepEqual(chunks,[answer])
  })
  await t.test('已取消的请求不发出，进行中的请求可停止，之后能再次提问',async()=>{
    chunks.length=0
    const before=(await calls()).length
    await assert.rejects(generate('never-start',AbortSignal.abort()),{name:'AbortError'})
    assert.equal((await calls()).length,before)
    const ctrl=new AbortController()
    const interrupted=assert.rejects(generate('hold-open',ctrl.signal),{name:'AbortError'})
    try{
      const deadline=Date.now()+4000
      while(!existsSync(join(tmp.path,'started'))&&Date.now()<deadline)await wait(20)
      assert.ok(existsSync(join(tmp.path,'started')))
      assert.equal(codexStatus().state,'generating')
      await assert.rejects(generate('busy'),/处理另一条请求/)
    }finally{
      ctrl.abort()
      await interrupted
    }
    assert.deepEqual(chunks,[])
    assert.equal(await generate('again'),'已收到，明天见。')
  })
})
