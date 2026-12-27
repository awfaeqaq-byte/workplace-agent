import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempDisposable,readFile,writeFile,unlink} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import Fastify from 'fastify'
import type {Pool} from 'pg'
import type {Engine} from '../shared/chat.ts'

// Simulate an OS sleep without fast-forwarding libuv's timer queue. A
// request can be processed before the next housekeeping interval on wake.
const minute=60_000
const day=24*60*minute
const fixture='#!'+process.execPath+'\n'+String.raw`
const fs=require('node:fs')
const op=process.argv[2]
fs.appendFileSync(__dirname+'/calls',op+'\n')
if(op==='login'){
  if(fs.existsSync(__dirname+'/slow'))setTimeout(()=>process.exit(0),30_000)
  else process.exit(fs.existsSync(__dirname+'/signed-out')?1:0)
}else if(op==='exec'){
  fs.readFileSync(0)
  console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'测试回答'}}))
  console.log(JSON.stringify({type:'turn.completed'}))
}else process.exit(2)
`

test('本机唤醒 · 登录状态会过期，配对后的状态轮询和首次生成都先复核，失败不发出模型请求',async t=>{
  await using tmp=await mkdtempDisposable(join(tmpdir(),'nexus-resume-cli-'))
  const bin=join(tmp.path,'mock.cjs'),logout=join(tmp.path,'signed-out')
  await writeFile(bin,fixture,{mode:0o700})
  const prior=process.env
  t.after(()=>{process.env=prior})
  process.env={HOME:tmp.path,CODEX_HOME:tmp.path,TMPDIR:tmp.path,PATH:'/usr/bin:/bin',NEXUS_CODEX_BIN:bin,
    NEXUS_DATA_DIR:tmp.path,NEXUS_CODEX_CHAT:'1',NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LIVE_MODEL:'0'}
  const {codexStatus,codexGenerate,codexWarm}=await import('../server/chat/codex.ts')
  const {registerAssistant}=await import('../server/chat/http.ts')
  let clock=Date.now()
  t.mock.method(Date,'now',()=>clock)
  const calls=async()=>(await readFile(join(tmp.path,'calls'),'utf8')).trim().split('\n')
  const pool={connect:async()=>({query:async()=>({rows:[]}),release(){}})} as unknown as Pool
  const app=Fastify()
  registerAssistant(app,pool,async()=>({tenant:'fixture',actor:'director',rev:1}),req=>req.headers['x-mock-paired']==='yes')
  const probe=async(paired=true)=>(await app.inject({url:'/v1/chat/status',headers:{'x-mock-paired':paired?'yes':'no'}})).json<Engine>().state
  const generate=()=>codexGenerate([{role:'user',content:'测试问题'}],{signal:new AbortController().signal})
  try{
    await codexWarm()
    for(let i=0;i<8;i++)assert.equal(await probe(),'ready')
    assert.deepEqual(await calls(),['login'])
    await writeFile(logout,'')
    clock+=day
    assert.notEqual(codexStatus().state,'ready')
    assert.equal(await probe(false),'missing')
    assert.deepEqual(await calls(),['login'])
    const statuses=await Promise.all([probe(),probe(),probe()])
    assert.ok(statuses.every(s=>s==='starting'||s==='missing'))
    for(let i=0;i<150&&codexStatus().state==='starting';i++)await wait(20)
    assert.equal(codexStatus().state,'missing')
    for(let i=0;i<8;i++)assert.equal(await probe(),'missing')
    assert.deepEqual(await calls(),['login','login'])
    await unlink(logout)
    clock+=2*minute
    assert.equal(await probe(),'starting')
    await codexWarm()
    assert.equal(await probe(),'ready')
    assert.deepEqual(await calls(),['login','login','login'])
    // No polling tab remained open overnight. A send must also be safe.
    await writeFile(logout,'')
    clock+=day
    await assert.rejects(generate(),/登录/)
    assert.deepEqual(await calls(),['login','login','login','login'])
    await unlink(logout)
    await codexWarm()
    assert.equal(await generate(),'测试回答')
    assert.deepEqual((await calls()).slice(-2),['login','exec'])
    clock-=day
    assert.notEqual(codexStatus().state,'ready')
    await codexWarm()
    assert.equal((await calls()).at(-1),'login')
    // Even a successful response can predate the sleep. A suspended
    // timeout alone is insufficient proof this check just completed.
    clock+=day
    const late=generate()
    clock+=day
    await assert.rejects(late,/登录/)
    assert.equal((await calls()).at(-1),'login')
    assert.equal(codexStatus().state,'missing')
    await codexWarm()
    const queued=generate()
    clock+=day
    await assert.rejects(queued,/登录/)
    assert.equal((await calls()).at(-1),'login')
    // Use a shorter real timer to exercise termination of a hung login.
    await writeFile(join(tmp.path,'slow'),'')
    clock+=day
    const timeout=AbortSignal.timeout
    let limit=0
    const timer=t.mock.method(AbortSignal,'timeout',(ms:number)=>{limit=ms;return timeout(180)})
    try{
      await assert.rejects(codexWarm(),/登录/)
      assert.ok(limit>0&&limit<=10_000)
      assert.equal(codexStatus().state,'missing')
    }finally{timer.mock.restore()}
  }finally{await app.close()}
})

test('本机唤醒 · 过期桌面在首次读取或操作前关闭，不能用旧接管权或聊天桌面编号续期',async t=>{
  const {Workspace,emptyViewport}=await import('../server/agent/workspace.ts')
  const {registerWorkspaces}=await import('../server/agent/http.ts')
  let clock=Date.now(),inputs=0
  t.mock.method(Date,'now',()=>clock)
  const proto=Workspace.prototype as unknown as {boot:()=>Promise<void>}
  t.mock.method(proto,'boot',async function(this:InstanceType<typeof Workspace>){
    Object.assign(this,{loading:false,browser:{viewport:async()=>emptyViewport(),input:async()=>{inputs++}}})
  })
  const app=Fastify()
  const s={tenant:randomUUID(),actor:'director' as const,rev:1}
  const desks=registerWorkspaces(app,async()=>s)
  const client=randomUUID()
  const request=(path:string,payload?:object)=>app.inject({url:'/v1/workspace/'+path,method:payload?'POST':'GET',payload,
    headers:{'x-session-revision':'1','x-workspace-client':client}})
  const stamp=(d:InstanceType<typeof Workspace>)=>({id:d.id,epoch:d.version})
  try{
    const desk=desks.ensure(s)
    await desk.control(client,stamp(desk),'take')
    clock+=45*minute-1
    assert.equal((await request('state')).json().mine,true)
    assert.equal((await request('input',{...stamp(desk),input:{type:'reload'}})).statusCode,200)
    assert.equal(inputs,1)
    clock+=45*minute-1
    assert.equal((await request('state')).json().mine,true)
    // A status poll is not an interaction. The next input is already stale.
    clock+=2
    assert.equal((await request('input',{...stamp(desk),input:{type:'reload'}})).statusCode,404)
    assert.equal(inputs,1)
    assert.ok(desk.closed)
    assert.equal((await request('state')).statusCode,404)
    for(const next of ['read','control','chat','restart']){
      const old=desks.ensure(s)
      clock+=day
      if(next==='read')assert.equal((await request('state')).statusCode,404)
      if(next==='control')assert.equal((await request('control',{...stamp(old),op:'take'})).statusCode,404)
      if(next==='chat')assert.throws(()=>desks.ensure(s,old.id),{statusCode:409})
      if(next==='restart')assert.notEqual((await request('start',{})).json().id,old.id)
      assert.ok(old.closed,next)
    }
    const current=desks.ensure(s)
    await current.run(new AbortController().signal,()=>{},async()=>{
      clock+=minute
      assert.ok((await request('state')).json().running)
      assert.equal(desks.ensure(s,current.id),current)
      await wait(1)
    })
    assert.equal(current.closed,false)
    assert.equal((await request('state')).json().state,'idle')
    // A manual action accepted just before sleep can still be waiting for
    // a browser command. No HTTP request occurs between wake and dispatch.
    await current.control(client,stamp(current),'take')
    const queue=Promise.withResolvers<void>()
    Object.assign(current,{machineQueue:queue.promise})
    const delayed=current.input(client,stamp(current),{type:'reload'})
    clock+=day
    queue.resolve()
    await assert.rejects(delayed,{statusCode:409})
    assert.equal(inputs,1)
    assert.equal(current.closed,true)
    const recovered=desks.ensure(s)
    await assert.rejects(recovered.control(client,stamp(current),'take'),{statusCode:409})
    await recovered.control(client,stamp(recovered),'take')
    await recovered.input(client,stamp(recovered),{type:'reload'})
    await recovered.control(client,stamp(recovered),'release')
    assert.equal(inputs,2)
    // A long-suspended task must not issue a delayed click or renew the
    // stale instance as it unwinds. Recent, valid tasks above still run.
    let dispatched=false
    await assert.rejects(recovered.run(new AbortController().signal,()=>{},async signal=>{
      const lease=await recovered.acquire(signal)
      return recovered.act({tool:'scroll',target:'down',value:''},lease.epoch,lease.signal,async()=>{
        clock+=day
        Object.assign(recovered,{browser:{act:async()=>{dispatched=true}}})
      })
    }),{statusCode:409})
    assert.equal(dispatched,false)
    assert.equal(recovered.closed,true)
    // Expired desks in other sessions cannot retain all five slots.
    const original=desks.ensure(s)
    for(let i=0;i<4;i++)desks.ensure({...s,tenant:randomUUID()})
    clock+=day
    const fresh=desks.ensure({...s,tenant:randomUUID()})
    assert.ok(original.closed)
    assert.equal(fresh.closed,false)
  }finally{await app.close()}
})
