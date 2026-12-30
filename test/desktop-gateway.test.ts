import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import dns from 'node:dns/promises'
import {syncBuiltinESMExports} from 'node:module'
import {existsSync} from 'node:fs'
import {mkdtempDisposable,writeFile,unlink} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as wait} from 'node:timers/promises'
import test from 'node:test'
import fastify from 'fastify'
import {z} from 'zod'
import {chromium} from 'playwright'
import {initSchema,type Context} from '../server/store.ts'
import type {DesktopState} from '../shared/desktop.ts'

// No real login or model. The child can be held while the owner changes
// screens, takes over, disconnects or switches roles.
const fixture='#!'+process.execPath+'\n'+String.raw`
const fs=require('node:fs')
if(process.argv[2]==='login')process.exit(0)
const prompt=fs.readFileSync(0,'utf8')
if(/fixture-private|[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/.test(prompt)||process.argv.includes('--image'))process.exit(2)
const messages=JSON.parse(prompt.trim().split('\n').at(-1))
const {goal,page,history,feed,context}=JSON.parse(messages.at(-1).content)
const visual=goal==='哪门课是蓝色的'
const action=page?'finish':visual?'screenshot':goal==='你再看看'?'inspect':goal==='刷个抖音看看'?'open':'none'
if(visual&&(context.image||context.promptImage===!!page))process.exit(2)
if(page&&(page.text!=='当前可见文字'||history.at(-1).call.action!==(visual?'screenshot':'inspect')||feed.state!=='playing'))process.exit(2)
const target=action==='finish'?'页面显示课程。':action==='open'?'抖音':''
function finish(){
  console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:JSON.stringify({action,target})}}))
  console.log(JSON.stringify({type:'turn.completed'}))
}
if((action==='inspect'||action==='none')&&fs.existsSync(__dirname+'/hold')){
  fs.writeFileSync(__dirname+'/waiting',String(process.pid))
  const watch=setInterval(()=>{if(!fs.existsSync(__dirname+'/hold')){clearInterval(watch);finish()}},20)
  setTimeout(()=>process.exit(2),5000).unref()
}else finish()
`

test('云电脑工具选择 · 决策不执行，提议绑定当前会话和画面，过期或重放不再操作',{skip:process.platform!=='darwin',timeout:40000},async t=>{
  await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-choice-gateway-'))
  const bin=join(dir.path,'fixture.cjs')
  await writeFile(bin,fixture,{mode:0o700,flag:'wx'})
  const prior=process.env
  t.after(()=>{process.env=prior})
  process.env={...Object.fromEntries(Object.entries(prior).filter(([k])=>!k.startsWith('NEXUS_'))),
    NEXUS_CODEX_CHAT:'1',NEXUS_DATA_DIR:dir.path,NEXUS_CODEX_BIN:bin,NEXUS_DISABLE_LOCAL_MODEL:'1'}
  const {openCluster,localRoot}=await import('../server/postgres.ts')
  const {registerDesktop}=await import('../server/desktop/http.ts')
  const {LocalDesktopBrowser}=await import('../server/desktop/browser.ts')
  assert.equal(localRoot,dir.path)
  const db=await openCluster(),app=fastify()
  const context:Context={tenant:randomUUID(),actor:'director',rev:1}
  try{
    await initSchema(db.pool)
    await db.pool.query('INSERT INTO sessions(id,actor) VALUES ($1,$2)',[context.tenant,context.actor])
    let paired=true
    const manager=registerDesktop(app,db.pool,async()=>context,()=>paired,'fixture')
    assert.ok(manager)
    app.setErrorHandler((error,_,reply)=>reply.code(error instanceof z.ZodError?400:(error as {statusCode?:number}).statusCode??500).send({error:true}))
    const origin=await app.listen({host:'127.0.0.1',port:0})
    const post=(data:object,signal=AbortSignal.timeout(10000))=>fetch(origin+'/v1/chat/desktop',{
      method:'POST',body:JSON.stringify(data),signal,headers:{origin,'content-type':'application/json',
        'sec-fetch-site':'same-origin','x-session-revision':'1','x-workspace-scope':'fixture'}})
    async function ok(body:object){
      const r=await post(body)
      assert.equal(r.status,200)
      return r.json()
    }
    const state=async()=>await ok({op:'state'}) as DesktopState
    const first=await state()
    assert.equal(first.desktopChoiceSupported,true)
    const site={op:'choose',goal:'刷个抖音看看'}
    const feed={op:'choose',goal:'你再看看',view:randomUUID(),feed:true}
    paired=false
    assert.equal((await post(site)).status,403)
    paired=true
    for(const bad of [{...site,image:true},{...site,promptImage:true},{...site,promptImage:true,image:true,thread:randomUUID()},
      {...site,feed:true},{...site,goal:'口令:fixture'},{...site,url:'https://example.org/'},{...site,goal:'x'.repeat(2001)},{...site,goal:'a\u0000b'}]){
      assert.equal((await post(bad)).status,400)
    }
    assert.deepEqual(await ok({...site,goal:'x'.repeat(1998)+'\ny'}),{choice:null})
    const proposal=async(body:object,action:string,view?:string)=>{
      const {choice}=await ok(body)
      assert.ok(z.uuid().safeParse(choice.proposal).success)
      assert.deepEqual(choice,{op:'agent',action,proposal:choice.proposal,...(view?{view}:{})})
      return choice.proposal as string
    }
    const siteProposal=await proposal(site,'open')
    assert.deepEqual(await ok({...site,goal:'介绍一下抖音的用法'}),{choice:null})
    assert.equal((await post(feed)).status,409)
    assert.deepEqual(await ok({...site,goal:'介绍一下抖音的用法',view:feed.view}),{choice:null})
    assert.equal((await post({...site,view:feed.view})).status,409,'旧页面不能用来发起浏览操作')
    let current=feed.view
    const proto=LocalDesktopBrowser.prototype
    let streaming=true
    t.mock.method(proto,'hasFrame',(view:string)=>streaming&&view===current)
    const position=t.mock.method(proto,'position',async(view:string)=>{
      if(view!==current)throw Error('stale')
      return 'https://www.douyin.com/?fixture-private'
    })
    const acted=t.mock.method(proto,'feed',async()=>({state:'playing',changed:false}))
    const seen={state:'seen',host:'www.douyin.com',title:'课程',text:'当前可见文字',links:[]}
    const read=t.mock.method(proto,'observe',async()=>seen)
    position.mock.mockImplementationOnce(async()=>'https://www.example.org/')
    assert.equal((await post(feed)).status,409)
    const proposed=await proposal(feed,'inspect',feed.view)
    const request={op:'agent',confirmed:true,interactive:true,ticket:first.ticket,operationId:randomUUID(),view:feed.view,proposal:proposed}
    // Bypassing choose, changing its plan, or replaying a superseded
    // proposal cannot rotate the ticket, create a task or touch the page.
    for(const bad of [{action:'next'},{target:'抖音'},{url:'https://example.org/'},{goal:'其他任务'},{interactive:false}]){
      assert.equal((await post({...request,...bad})).status,400)
    }
    for(const bad of [{proposal:randomUUID()},{proposal:siteProposal,view:undefined},{view:undefined},{view:randomUUID()}]){
      assert.equal((await post({...request,...bad})).status,409)
    }
    current=randomUUID()
    assert.equal((await post(request)).status,409)
    current=feed.view
    const now=Date.now
    const clock=t.mock.method(Date,'now',()=>now()+46000)
    try{assert.equal((await post(request)).status,409)}finally{clock.mock.restore()}
    assert.equal(acted.mock.callCount(),0)
    assert.equal(read.mock.callCount(),0)
    const after=await state()
    assert.equal(after.ticket,first.ticket)
    assert.equal(after.connected,false)
    assert.deepEqual((await ok({op:'tasks'})).tasks,[])
    const gate=join(dir.path,'hold'),ready=join(dir.path,'waiting')
    async function hold(data:object=feed){
      await writeFile(gate,'')
      const abort=new AbortController()
      const pending=post(data,abort.signal)
      pending.catch(()=>{})
      for(let i=0;i<200&&!existsSync(ready);i++)await wait(10)
      assert.ok(existsSync(ready))
      await unlink(ready)
      return {pending,abort,release:()=>unlink(gate)}
    }
    // Model latency may pause frame streaming without changing documents.
    // Reacquire the frame, never substitute a new document under the plan.
    let released=0
    const retain=t.mock.method(proto,'retainDocument',()=>()=>{released++})
    const refresh=t.mock.method(proto,'frame',async()=>{streaming=true;return {view:current}})
    try{
      const question=await hold({op:'choose',goal:'介绍一下抖音的用法',view:current})
      streaming=false
      await question.release()
      const chat=await question.pending
      assert.equal(chat.status,200)
      assert.deepEqual(await chat.json(),{choice:null})
      assert.equal(refresh.mock.callCount(),0,'普通对话不依赖屏幕，也不应重新取帧')
      streaming=true
      const slow=await hold()
      streaming=false
      await slow.release()
      assert.equal((await slow.pending).status,200)
      assert.equal(refresh.mock.callCount(),1)
      assert.equal(released,2)
    }finally{retain.mock.restore()}
    const stale=await hold()
    assert.equal((await post(site)).status,409)
    assert.equal((await state()).ticket,first.ticket)
    current=randomUUID()
    await stale.release()
    assert.equal((await stale.pending).status,409)
    current=feed.view
    const cancelled=await hold()
    cancelled.abort.abort()
    await assert.rejects(cancelled.pending,{name:'AbortError'})
    for(let i=0;i<100;i++){
      const r=await post(site)
      if(r.status===200)break
      assert.equal(r.status,409)
      await wait(10)
      assert.ok(i<99,'断开后选择锁应及时释放')
    }
    await cancelled.release()
    const unpaired=await hold()
    paired=false
    await unpaired.release()
    assert.equal((await unpaired.pending).status,409)
    paired=true
    t.mock.method(proto,'input',async()=>{})
    const takeover=await hold()
    assert.equal((await post({op:'input',view:current,input:{kind:'click',x:0.1,y:0.2}})).status,204)
    assert.equal((await takeover.pending).status,409)
    await takeover.release()
    const act={op:'feed',action:'inspect',view:current,ticket:first.ticket,confirmed:true,operationId:randomUUID()}
    const output=await ok(act)
    assert.deepEqual(output.observation,seen)
    assert.equal(output.task.step,'playing')
    assert.equal(acted.mock.calls[0].arguments[3],current)
    assert.equal(read.mock.calls[0].arguments[0],current)
    const replay=await ok(act)
    assert.equal(replay.replayed,true)
    assert.equal(replay.observation,undefined)
    assert.equal((await post({...act,view:randomUUID()})).status,409)
    assert.equal((await post({...act,ticket:output.ticket,operationId:randomUUID(),view:randomUUID()})).status,409)
    assert.equal((await state()).ticket,output.ticket)
    assert.equal(acted.mock.callCount(),1)
    assert.equal(read.mock.callCount(),1)
    const history=await ok({op:'tasks'})
    assert.equal(history.tasks.length,1)
    assert.ok(!JSON.stringify(history).includes(seen.text))
    read.mock.mockImplementationOnce(async()=>{throw Error('本次读取不可用')})
    const fallback=await ok({...act,ticket:(await state()).ticket,operationId:randomUUID()})
    assert.equal(fallback.feed.state,'playing')
    assert.equal(fallback.observation,undefined)
    const agent={...request,ticket:fallback.ticket,proposal:await proposal(feed,'inspect',current),operationId:randomUUID()}
    const result=await ok(agent)
    assert.equal(result.task.state,'done')
    assert.equal(result.task.step,'summarized')
    assert.match(result.reply,/页面显示课程/)
    assert.deepEqual(result.feed,{state:'playing',changed:false})
    assert.equal(result.observation,undefined)
    assert.equal(acted.mock.calls.at(-1)!.arguments[3],current)
    const duplicate=await ok(agent)
    assert.equal(duplicate.replayed,true)
    assert.equal(duplicate.reply,undefined)
    assert.equal(duplicate.feed,undefined)
    assert.equal((await post({...agent,ticket:result.ticket,operationId:randomUUID()})).status,409)
    assert.equal((await post({...agent,proposal:randomUUID()})).status,409)
    assert.doesNotMatch(JSON.stringify(await ok({op:'tasks'})),/fixture-private|当前可见文字|页面显示课程|你再看看/)
    assert.equal(acted.mock.callCount(),3)
    assert.equal(read.mock.callCount(),3)
    await t.test('拒绝截图后只继续原任务，跨页面、跨任务和重复授权均无效',async child=>{
      const capture=child.mock.method(proto,'visualFrame',async()=>assert.fail('未授权截图'))
      const choose={op:'choose',promptImage:true,thread:randomUUID(),goal:'哪门课是蓝色的',view:current}
      const id=randomUUID()
      const run={...request,operationId:id,ticket:result.ticket,proposal:await proposal(choose,'screenshot',current)}
      const pending=post(run)
      let token=''
      for(let i=0;i<80&&!token;i++){
        const r=await post({op:'task',id})
        if(r.ok){
          const receipt=await r.json()
          if(receipt.task.step==='awaiting_image')token=receipt.handoff?.token
        }
        if(!token)await wait(20)
      }
      assert.ok(token)
      assert.equal(capture.mock.callCount(),0)
      const consent={op:'imageConsent',view:current,id,token,allow:true}
      for(const override of [{id:randomUUID()},{token:randomUUID()},{view:randomUUID()},{op:'resume',allow:undefined}]){
        assert.equal((await post({...consent,...override})).status,409)
      }
      assert.equal((await post({...consent,allow:1})).status,400)
      assert.equal((await post({op:'input',view:current,input:{kind:'click',x:0.1,y:0.2}})).status,409)
      assert.deepEqual(await ok({...consent,allow:false}),{ok:true})
      assert.equal((await post(consent)).status,409)
      const receipt=await (await pending).json()
      assert.equal(receipt.task.state,'done')
      assert.equal(capture.mock.callCount(),0)
      assert.equal((await ok(run)).replayed,true)
      assert.equal(acted.mock.callCount(),4)
      assert.ok(!JSON.stringify(await ok({op:'tasks'})).includes(token))
    })
    const changed=await hold()
    await manager.expire(context)
    assert.equal((await changed.pending).status,409)
    assert.equal(acted.mock.callCount(),4)
  }finally{await app.close();await db.stop()}
})

test('云电脑工具选择 · 浏览器执行队列再次验证画面，旧指令不能操作新页',{timeout:20000},async t=>{
  const {LocalDesktopBrowser}=await import('../server/desktop/browser.ts')
  await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-choice-frame-'))
  const browser=new LocalDesktopBrowser(dir.path,true)
  const lookup=t.mock.method(dns,'lookup',async()=>[{address:'127.0.0.1',family:4}])
  syncBuiltinESMExports()
  t.after(()=>{lookup.mock.restore();syncBuiltinESMExports()})
  const launch=chromium.launchPersistentContext.bind(chromium)
  t.mock.method(chromium,'launchPersistentContext',async(...args:Parameters<typeof launch>)=>{
    const context=await launch(...args)
    await context.route('**/*',route=>route.fulfill({contentType:'text/html',body:'<input type="password">'}))
    return context
  })
  try{
    const url='https://www.douyin.com/'
    const signal=AbortSignal.timeout(12000)
    await browser.open(url)
    const frame=await browser.frame()
    assert.ok(frame)
    assert.equal((await browser.feed('inspect',signal,undefined,frame.view)).state,'login')
    // Queue the action while the original document is still visible.
    const navigating=browser.open(url,{reuse:true,signal})
    const stale=browser.feed('next',signal,undefined,frame.view)
    await navigating
    assert.equal((await stale).state,'wrongPage')
    assert.equal((await browser.feed('inspect',signal)).state,'login')
  }finally{await browser.close()}
})
