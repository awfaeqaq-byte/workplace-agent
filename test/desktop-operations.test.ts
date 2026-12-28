import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import test from 'node:test'
import {setTimeout as wait} from 'node:timers/promises'
import fastify from 'fastify'
import {chromium,type Page} from 'playwright'
import {controlFeed} from '../server/desktop/feed.ts'
import {RuntimeTurns} from '../server/runtime/turns.ts'
import {initSchema,type Context} from '../server/store.ts'

test('视频切换 · 人员接管发生在最后一次画面核验期间时，不再滚动',async()=>{
  const stop=new AbortController()
  let samples=0,detached=false
  const session={
    async send(method:string){
      switch(method){
        case 'Emulation.setFocusEmulationEnabled':return
        case 'Page.getFrameTree':return {frameTree:{frame:{id:'main'}}}
        case 'Page.createIsolatedWorld':return {executionContextId:1}
        case 'Runtime.evaluate':return {result:{objectId:'player'}}
        case 'Runtime.callFunctionOn':
          if(++samples===2)stop.abort()
          return {result:{value:{state:'video',id:1,focused:true,ready:true,x:10,y:20}}}
        default:assert.fail('接管后不应触发 '+method)
      }
    },
    async detach(){detached=true}
  }
  const page={context:()=>({newCDPSession:async()=>session})} as unknown as Page
  await assert.rejects(controlFeed(page,'next',stop.signal),{name:'AbortError'})
  assert.equal(samples,2)
  assert.equal(detached,true)
})

// Real local HTTP, Chromium and Postgres. No connection reaches the public sites.
test('云电脑 · 浏览、视频、中断导航和终端命令共享隔离的任务记录',
  {skip:process.platform!=='darwin',timeout:45000},async t=>{
    const dir=await mkdtemp(join(resolve(tmpdir()),'nx-desktop-ops-'))
    process.env.NEXUS_DATA_DIR=dir
    process.env.NEXUS_CODEX_CHAT='1'
    const {openCluster,localRoot}=await import('../server/postgres.ts')
    const {registerDesktop}=await import('../server/desktop/http.ts')
    assert.equal(localRoot,dir)
    const app=fastify(),db=await openCluster()
    t.after(async()=>{
      await app.close()
      await db.stop()
      await rm(dir,{recursive:true,maxRetries:5,retryDelay:180})
    })
    await initSchema(db.pool)
    const session:Context={tenant:randomUUID(),actor:'director',rev:1}
    const other={...session,tenant:randomUUID()}
    await db.pool.query('INSERT INTO sessions(id) VALUES ($1),($2)',[session.tenant,other.tenant])
    const requests:string[]=[]
    const started=Promise.withResolvers<void>()
    const launch=chromium.launchPersistentContext.bind(chromium)
    t.mock.method(chromium,'launchPersistentContext',async(...args:Parameters<typeof launch>)=>{
      const context=await launch(...args)
      await context.route('**/*',route=>{
        if(!route.request().isNavigationRequest())return route.abort()
        const url=new URL(route.request().url())
        requests.push(url.pathname)
        if(url.pathname==='/slow'){
          started.resolve()
          return // Remain pending until the desktop cancels this page load.
        }
        const content=url.hostname==='www.douyin.com'?'<input type=password>':url.pathname==='/listing'?
          '<meta charset=utf-8><h1>课程列表</h1><a href="/challenge">课程目录</a>':url.pathname==='/challenge'?
          '<meta charset=utf-8><body style="height:100vh" onclick="document.body.innerHTML=\'<h1>课程目录</h1>\'"><div role="dialog">请完成安全验证</div>':'<h1>Fixture</h1>'
        return route.fulfill({contentType:'text/html',body:content})
      })
      return context
    })
    let caller=session
    // Pause the final authority check after durable acceptance, before spawn.
    function gate(){
      return {id:randomUUID(),ready:Promise.withResolvers<void>(),go:Promise.withResolvers<void>()}
    }
    let launching:ReturnType<typeof gate>|undefined
    registerDesktop(app,db.pool,async req=>{
      const pending=launching
      if(pending){
        const body=req.body as {operationId?:string;op:string;id?:string}
        if(body.operationId===pending.id){
          const found=await db.pool.query("SELECT id FROM runtime_turns WHERE id=$1 AND step='executing'",[pending.id])
          if(found.rowCount){pending.ready.resolve();await pending.go.promise}
        }
        if(body.op==='cancel'&&body.id===pending.id)setImmediate(()=>pending.go.resolve())
      }
      return caller
    },()=>true,'fixture')
    const origin=await app.listen({host:'127.0.0.1',port:0})
    const post=(body:object,signal=AbortSignal.timeout(10000))=>fetch(origin+'/v1/chat/desktop',{method:'POST',body:JSON.stringify(body),
      headers:{origin,'content-type':'application/json','sec-fetch-site':'same-origin',
        'x-session-revision':'1','x-workspace-scope':'fixture'},signal})
    async function ok(body:object){
      const response=await post(body)
      const json=await response.json()
      assert.equal(response.status,200,JSON.stringify(json))
      return json
    }
    async function finished(id:string){
      for(let i=0;i<80;i++){
        const {task}=await ok({op:'task',id})
        if(task.state!=='running')return task
        await wait(40)
      }
      assert.fail('没有取得终端任务回执')
    }
    const state=await ok({op:'state'})
    assert.equal(state.operationsSupported,true)
    const first={op:'open',url:'https://shop.example.org/price?keyword=private',operationId:randomUUID(),
      ticket:state.ticket,confirmed:true}
    const opened=await ok(first)
    assert.equal(opened.task.kind,'visit')
    assert.equal(opened.task.step,'navigated')
    assert.equal(opened.task.state,'done')
    assert.deepEqual(await ok(first),{task:opened.task,replayed:true})
    assert.equal((await post({...first,url:'https://shop.example.org/other'})).status,409)
    assert.deepEqual(requests,['/price'])
    const site=await ok({...first,op:'site',url:'https://www.douyin.com/',ticket:opened.ticket,operationId:randomUUID()})
    assert.equal(site.task.step,'login')
    assert.equal(site.task.state,'failed')
    const feed={op:'feed',action:'next',ticket:site.ticket,confirmed:true,operationId:randomUUID()}
    const checked=await ok(feed)
    assert.equal(checked.task.kind,'feed')
    assert.equal(checked.task.step,'login')
    assert.equal(checked.feed.changed,false)
    assert.equal((await post({...feed,action:'previous'})).status,409)
    const id=randomUUID()
    const slow={...first,url:'https://shop.example.org/slow',ticket:checked.ticket,operationId:id}
    const pending=post(slow)
    assert.equal(await Promise.race([started.promise,pending]),undefined)
    const progress=(await ok({op:'tasks'})).tasks
    assert.equal(progress[0].id,id)
    assert.equal(progress[0].step,'navigating')
    assert.equal(progress[0].state,'running')
    assert.equal(progress.length,4)
    assert.doesNotMatch(JSON.stringify(progress),/shop|private|keyword|ticket|url|douyin|fingerprint|slow/)
    assert.equal((await ok(slow)).replayed,true)
    caller=other
    assert.deepEqual(await ok({op:'tasks'}),{tasks:[]})
    assert.equal((await post({op:'cancel',id})).status,409)
    caller={...session,device:'remote'}
    assert.equal((await post({op:'tasks'})).status,403)
    caller=session
    const stopped=await ok({op:'cancel',id})
    assert.equal(stopped.task.state,'stopped')
    assert.equal((await pending).status,409)
    assert.deepEqual(await ok(slow),{...stopped,replayed:true})
    const next=await ok({op:'site',url:'https://www.baidu.com/',ticket:(await ok({op:'state'})).ticket,confirmed:true})
    assert.equal(next.connected,true)
    assert.equal(next.task,undefined)
    assert.deepEqual(requests,['/price','/','/slow','/'])
    assert.deepEqual((await ok({op:'tasks'})).tasks[0],stopped.task)

    await t.test('终端 · 先确认后运行，同一请求重复送达只写一次，非零退出不算成功',async()=>{
      assert.equal(next.terminalTaskSupported,true)
      const command='printf private_output >> private.txt; printf private_output'
      const run={op:'run',operationId:randomUUID(),command,confirmed:true,ticket:next.ticket}
      assert.equal((await post({...run,confirmed:false})).ok,false)
      assert.equal((await post({op:'task',id:run.operationId})).status,404)
      const results=await Promise.all([ok(run),ok(run)])
      const initial=results.find(r=>!r.replayed)
      assert.equal(results.filter(r=>r.replayed).length,1)
      assert.equal(initial.job.id,run.operationId)
      const receipt=await finished(run.operationId)
      assert.equal(receipt.kind,'terminal')
      assert.equal(receipt.state,'done')
      assert.equal(receipt.step,'exited')
      assert.deepEqual(await ok(run),{task:receipt,replayed:true})
      assert.equal((await post({...run,command:'exit 1'})).status,409)
      const saved=await ok({op:'file',path:'private.txt'})
      assert.equal(Buffer.from(saved.base64,'base64').toString(),'private_output')
      const failed=await ok({...run,operationId:randomUUID(),ticket:initial.ticket,command:'exit 7'})
      const failure=await finished(failed.job.id)
      assert.equal(failure.state,'failed')
      assert.equal(failure.step,'command_failed')
      assert.equal((await ok({op:'state'})).job.code,7)
      const capped=await ok({...run,operationId:randomUUID(),ticket:failed.ticket,command:'python3 -c "print(70000*chr(65))"'})
      assert.equal((await finished(capped.job.id)).step,'output_limit')
    })

    await t.test('终端 · 停止只作用于对应进程，旧按钮和旧客户端仍可用',async()=>{
      const begin=async()=>{
        const {ticket}=await ok({op:'state'})
        const run={op:'run',operationId:randomUUID(),ticket,confirmed:true,command:'sleep 20'}
        const started=await ok(run)
        assert.equal(started.task.state,'running')
        assert.equal(started.task.step,'executing')
        assert.equal((await ok({...run,ticket:started.ticket})).replayed,true)
        return started.job.id
      }
      const first=await begin()
      assert.equal((await ok({op:'cancel',id:first})).task.state,'stopped')
      assert.equal((await ok({op:'state'})).job.reason,'stopped')
      const second=await begin()
      assert.equal((await post({op:'cancel',id:first})).status,409)
      assert.equal((await post({op:'stop',id:first})).status,409)
      assert.equal((await ok({op:'task',id:second})).task.state,'running')
      const stopped=await ok({op:'stop',id:second})
      assert.equal(stopped.job.reason,'stopped')
      assert.equal((await ok({op:'task',id:second})).task.state,'stopped')
      const legacy=await ok({op:'run',command:'sleep 20',ticket:stopped.ticket,confirmed:true})
      assert.equal(legacy.task,undefined)
      assert.equal((await ok({op:'stop',id:legacy.job.id})).job.reason,'stopped')
      assert.doesNotMatch(JSON.stringify(await ok({op:'tasks'})),/sleep|printf|private|command"|output"|ticket|fingerprint/)
      const records=await db.pool.query('SELECT * FROM runtime_turns')
      assert.doesNotMatch(JSON.stringify(records.rows),/sleep|printf|private|shop\.example|python3|AAAAA/)
    })
    await t.test('终端 · 启动前停止不会写文件，受理后仅丢失 HTTP 响应仍可按编号查到结果',async()=>{
      const command='printf once >> gated.txt'
      const start=async(controller:AbortController)=>{
        const {ticket}=await ok({op:'state'})
        const lock=launching=gate()
        const request={op:'run',operationId:lock.id,confirmed:true,ticket,command}
        const pending=post(request,controller.signal)
        assert.equal(await Promise.race([lock.ready.promise,pending]),undefined)
        return {lock,request,pending}
      }
      const first=await start(new AbortController())
      const stopped=await ok({op:'cancel',id:first.lock.id})
      assert.equal(stopped.task.state,'stopped')
      assert.equal((await first.pending).status,409)
      assert.equal((await post({op:'file',path:'gated.txt'})).ok,false)
      const controller=new AbortController()
      const second=await start(controller)
      controller.abort()
      await assert.rejects(second.pending,{name:'AbortError'})
      second.lock.go.resolve()
      launching=undefined
      const task=await finished(second.lock.id)
      assert.equal(task.state,'done')
      assert.deepEqual(await ok(second.request),{task,replayed:true})
      const saved=await ok({op:'file',path:'gated.txt'})
      assert.equal(Buffer.from(saved.base64,'base64').toString(),'once')
    })

    await t.test('终端 · 瞬间完成的命令在首个已结束响应中就能看到产物，仍过滤隐藏与临时文件',async t=>{
      const {ticket}=await ok({op:'state'})
      const operationId=randomUUID()
      // Force the process to finish before the launch response gets its
      // receipt. This window must not combine a new job with an old file list.
      const original=RuntimeTurns.prototype.get
      t.mock.method(RuntimeTurns.prototype,'get',async function(this:RuntimeTurns,...args:Parameters<typeof original>){
        for(let i=0;i<80;i++){
          const task=await original.apply(this,args)
          if(args[1]!==operationId||task?.state!=='running')return task
          await wait(20)
        }
        assert.fail('命令未按时结束')
      })
      const command='printf new > fast.txt; printf hidden > .hidden; mkdir -p tmp; printf temp > tmp/temp.txt'
      const result=await ok({op:'run',operationId,command,ticket,confirmed:true})
      assert.equal(result.task.state,'done')
      assert.equal(result.job.reason,'exited')
      assert.equal(result.job.id,operationId)
      assert.ok(result.files.some((f:{path:string;size:number})=>f.path==='fast.txt'&&f.size===3))
      assert.deepEqual(result.files,(await ok({op:'state'})).files)
      assert.doesNotMatch(JSON.stringify(result.files),/\.hidden|temp\.txt/)
    })
    await t.test('云电脑 · 验证时保留任务，人工接管不会取消，只有原任务和当前画面可交还',async()=>{
      const state=await ok({op:'state'})
      assert.equal(state.handoffSupported,true)
      const id=randomUUID()
      const visit={...first,url:'https://shop.example.org/challenge',interactive:true,operationId:id,ticket:state.ticket}
      const request=post(visit)
      async function held(id:string,step:string){
        for(let i=0;i<80;i++){
          const receipt=await post({op:'task',id})
          if(receipt.ok){
            const {handoff,task}=await receipt.json()
            assert.equal(task.state,'running',JSON.stringify(task))
            if(handoff&&task.step===step)return handoff
          }
          await wait(50)
        }
        assert.fail('未进入等待状态')
      }
      const handoff=await held(id,'awaiting_verification')
      const frame=await post({op:'frame'})
      const view=frame.headers.get('x-desktop-view')
      assert.ok(view)
      const resume={op:'resume',id,view,token:handoff.token}
      assert.ok(handoff.token)
      assert.equal((await post({...resume,id:randomUUID()})).status,409)
      assert.equal((await post({...resume,view:randomUUID()})).status,409)
      assert.equal((await post({...resume,token:randomUUID()})).status,409)
      assert.equal((await post(resume)).status,409)
      assert.equal((await ok({op:'task',id})).handoff.token,handoff.token)
      assert.equal((await post({op:'input',view,input:{kind:'click',x:0.45,y:0.45}})).status,204)
      assert.equal((await post(resume)).status,204)
      const result=await (await request).json()
      assert.equal(result.task.state,'done')
      assert.equal((await post(resume)).status,409)
      assert.equal(requests.filter(p=>p==='/challenge').length,1)
      assert.ok(!JSON.stringify(await ok({op:'tasks'})).includes(handoff.token))
      const listing=await ok({...first,url:'https://shop.example.org/listing',ticket:result.ticket,operationId:randomUUID()})
      const before=(await post({op:'frame'})).headers.get('x-desktop-view')
      const linkId=randomUUID()
      const open=post({op:'observe',view:before,target:'课程目录',ticket:listing.ticket,interactive:true,confirmed:true,operationId:linkId})
      const nextHold=await held(linkId,'awaiting_verification')
      const after=(await post({op:'frame'})).headers.get('x-desktop-view')
      assert.notEqual(before,after)
      assert.equal((await post({op:'input',view:after,input:{kind:'click',x:0.45,y:0.45}})).status,204)
      assert.equal((await post({op:'resume',id:linkId,token:nextHold.token,view:after})).status,204)
      const linked=await (await open).json()
      assert.equal(linked.observation.state,'opened')
      assert.match(linked.observation.text,/课程目录/)
      assert.equal(requests.filter(p=>p==='/challenge').length,2)
      const loginId=randomUUID()
      const login=post({...visit,op:'site',url:'https://www.douyin.com/',ticket:linked.ticket,operationId:loginId})
      await held(loginId,'awaiting_login')
      assert.equal((await ok({op:'cancel',id:loginId})).task.state,'stopped')
      assert.equal((await login).status,409)
      assert.equal((await ok({op:'task',id:loginId})).handoff,undefined)
    })
  })
