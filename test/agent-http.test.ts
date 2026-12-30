import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {Sandbox,ready,localBrowserMode} from '../server/agent/sandbox.ts'
import {initSchema} from '../server/store.ts'
import type {WorkspaceState} from '../shared/workspace.ts'

test('工作区 · 实际浏览器、会话隔离、接管、只读任务、停止与销毁',{timeout:60_000},async t=>{
  if(!localBrowserMode&&!ready()){t.skip('本机未安装独立浏览器');return}
  const dir=await mkdtemp(join(tmpdir(),'nexus-desk-'))
  process.env.NEXUS_DATA_DIR=dir
  const {openCluster,localRoot}=await import('../server/postgres.ts')
  assert.equal(localRoot,dir)
  const db=await openCluster()
  t.after(async()=>{await db.stop();await rm(dir,{recursive:true,maxRetries:3})})
  await initSchema(db.pool)
  // The remote page and the model stream are controlled fixtures. Exercise
  // real Chromium, the planner's rejection of an unsafe step, cancellation
  // and ownership through the production HTTP endpoints.
  const proposed=[
    {tool:'click',target:'1',value:''},
    {tool:'scroll',target:'down',value:''},
    {tool:'finish',target:'',value:'一号设备本周运行了 134 小时。'}
  ]
  const requests:string[]=[]
  const model=createServer(async(req,res)=>{
    if(req.url==='/health'){res.end('{}');return}
    let raw=''
    for await(const part of req)raw+=part
    const content=JSON.stringify(proposed[requests.length])
    requests.push(raw)
    res.writeHead(200,{'content-type':'text/event-stream'})
    res.end('data: '+JSON.stringify({choices:[{delta:{content}}]})+'\n\ndata: [DONE]\n\n')
  })
  model.listen(0,'127.0.0.1')
  await once(model,'listening')
  const addr=model.address()
  assert.ok(addr&&typeof addr!=='string')
  const settings={
    // The loopback peer above sends scripted SSE. There is no model executable.
    NEXUS_DISABLE_LOCAL_MODEL:'0',NEXUS_LOCAL_REVIEW:'1',NEXUS_LOCAL_BASE_URL:'http://127.0.0.1:'+addr.port+'/v1',
    NEXUS_MODEL_SESSION_KEY:randomBytes(32).toString('hex'),NEXUS_MODEL_SESSION_PORT:String(addr.port),
    NEXUS_LOCAL_MODEL:'Qwen3-4B-Q4_K_M',NEXUS_LOCAL_TIMEOUT_MS:'60000'
  }
  const saved=Object.keys(settings).map(k=>[k,process.env[k]] as const)
  t.after(()=>{
    model.closeAllConnections()
    model.close()
    for(const [k,v] of saved)if(v===undefined)delete process.env[k];else process.env[k]=v
  })
  Object.assign(process.env,settings)
  const start=Sandbox.prototype.start
  let hold=false
  const blocked=Promise.withResolvers<void>()
  const release=Promise.withResolvers<void>()
  const loading=Promise.withResolvers<void>(),resume=Promise.withResolvers<void>(),queued=Promise.withResolvers<void>()
  const clicks:string[]=[]
  let queuePage:import('playwright').Page|undefined
  let loads=0
  const {Workspace}=await import('../server/agent/workspace.ts')
  const dispatch=Workspace.prototype.input
  t.mock.method(Workspace.prototype,'input',function(this:InstanceType<typeof Workspace>,...args:Parameters<typeof dispatch>){
    const result=dispatch.apply(this,args)
    if(args[2].type==='click')queued.resolve()
    return result
  })
  t.mock.method(Sandbox.prototype,'start',async function(this:Sandbox){
    const context=await start.call(this)
    context.on('page',page=>{void page.route('https://example.com/**',async route=>{
      const path=new URL(route.request().url()).pathname
      if(path==='/queue'){
        queuePage=page
        if(++loads===2){loading.resolve();await resume.promise}
        return route.fulfill({contentType:'text/html;charset=utf-8',
          body:'<a style="display:block;position:fixed;inset:0" href="/target'+loads+'">记录 '+loads+'</a>'})
      }
      if(path.startsWith('/target'))clicks.push(path)
      if(hold){blocked.resolve();await release.promise}
      await route.fulfill({contentType:'text/html;charset=utf-8',
        body:'<title>设备公开资料</title><p>一号设备本周运行 134 小时。</p><button>立即付款</button>'}).catch(()=>{})
    })})
    return context
  })
  const {createApi}=await import('../server/api.ts')
  const app=await createApi(db.pool,0)
  try{
    const cookie=async()=>{
      const c=(await app.inject({method:'GET',url:'/v1/session'})).cookies[0]
      return {[c.name]:c.value}
    }
    const cookies=await cookie(),other=await cookie()
    const first=randomUUID(),second=randomUUID()
    const api=(path:string,payload?:object,client:string=first,rev='1',jar=cookies)=>app.inject({
      method:payload?'POST':'GET',url:'/v1/workspace/'+path,payload,cookies:jar,
      headers:{'x-session-revision':rev,'x-workspace-client':client}
    })
    const state=async(path='state',payload?:object,client=first)=>{
      const res=await api(path,payload,client)
      assert.equal(res.statusCode,200,res.body)
      return res.json<WorkspaceState>()
    }
    async function idle(){
      for(let i=0;i<400;i++){
        const s=await state()
        assert.notEqual(s.state,'error',s.status)
        if(s.state==='idle')return s
        await wait(50)
      }
      return assert.fail('工作区未按时回到空闲状态')
    }
    assert.equal((await api('start',{},first,'2')).statusCode,409)
    assert.equal((await api('start',{},'')).statusCode,400)
    assert.equal((await api('start',{},'old-desk-client')).statusCode,400)
    const {id}=await state('start',{})
    assert.equal((await state('start',{},second)).id,id)
    const {epoch}=await idle()
    const stamp={id,epoch}
    assert.equal((await api('frame?id='+id,undefined,first,'1',other)).statusCode,404)
    const frame=await api('frame?id='+id)
    assert.equal(frame.headers['content-type'],'image/jpeg')
    assert.equal(frame.headers['cross-origin-resource-policy'],'same-origin')
    assert.match(String(frame.headers['cache-control']),/no-store/)
    assert.equal(frame.rawPayload.readUInt16BE(0),0xffd8)
    const goal='阅读 https://example.com/ 公布的设备运行时间'
    const input={type:'reload'}
    assert.equal((await api('input',{...stamp,input})).statusCode,409)
    const held=await state('control',{...stamp,op:'take'})
    assert.equal(held.mine,true)
    assert.equal((await state('state',undefined,second)).mine,false)
    assert.equal((await api('input',{id,epoch:held.epoch,input},second)).statusCode,409)
    assert.equal((await api('task',{id,epoch:held.epoch,goal})).statusCode,409)
    if(localBrowserMode)assert.match((await state('command',{id,epoch:held.epoch,command:'pwd'})).terminal,/\/work\s*$/)
    await state('input',{id,epoch:held.epoch,input})
    await state('input',{id,epoch:held.epoch,input:{type:'navigate',url:'https://example.com/queue'}})
    const capture=async()=>{
      const frame=await api('frame?id='+id)
      assert.equal(frame.statusCode,200)
      const version=frame.headers['x-nexus-frame']
      assert.ok(typeof version==='string'&&version.length>20)
      return version
    }
    const before=await capture()
    const reload=state('input',{id,epoch:held.epoch,input})
    assert.ok(await Promise.race([loading.promise.then(()=>true),wait(4000,false,{ref:false})]))
    // These two requests have the same controller, lease, URL and pixel.
    // The second document at that URL has a different underlying record.
    const click={id,epoch:held.epoch,input:{type:'click',x:20,y:20}}
    const stale=api('input',click).then(response=>response)
    assert.ok(await Promise.race([queued.promise.then(()=>true),wait(4000,false,{ref:false})]))
    resume.resolve()
    await reload
    const rejected=await stale
    // Chromium can start the resulting document request after mouse-up.
    await wait(200)
    assert.deepEqual(clicks,[])
    assert.equal(rejected.statusCode,409,rejected.body)
    // An input delayed in transit can also arrive after the reload finished.
    assert.equal((await api('input',{...click,frame:before})).statusCode,409)
    assert.equal((await api('input',{...click,frame:'bad-frame'})).statusCode,400)
    const reloaded=await capture()
    assert.ok(queuePage)
    await queuePage.locator('a').evaluate(el=>{el.textContent='记录 3';el.setAttribute('href','/target3')})
    assert.equal((await api('input',{...click,frame:reloaded})).statusCode,409)
    assert.deepEqual(clicks,[])
    const currentFrame=await capture()
    await queuePage.evaluate(()=>{document.body.append('不相关的时钟更新')})
    await capture()
    await state('input',{...click,frame:currentFrame,input:{type:'move',x:20,y:20}})
    await state('input',{...click,frame:currentFrame})
    // The route handler sees the request before Chromium commits the page.
    // Verify the actual destination before handing back and starting the next navigation.
    await queuePage.waitForURL('https://example.com/target3',{waitUntil:'domcontentloaded',timeout:4000})
    assert.deepEqual(clicks,['/target3'])
    const next=await state('control',{id,epoch:held.epoch,op:'release'})
    assert.equal((await api('task',{...stamp,goal})).statusCode,409)
    const current={id,epoch:next.epoch}
    for(const bad of ['查询设备','http://127.0.0.1/','https://example.com/?token=xx',
      'https://example.com/ https://example.org/','https://start.nexus.test/','https://example.com/log-out/']){
      assert.equal((await api('task',{...current,goal:bad})).statusCode,422)
    }
    assert.equal((await state('task',{...current,goal})).running,true)
    const result=await idle()
    assert(result.steps.some(s=>s.title==='原文摘录'&&s.detail.includes('134')),JSON.stringify(result.steps))
    assert.equal(result.steps.at(-1)?.title,'网页摘要',JSON.stringify(result.steps))
    assert.equal(requests.length,3)
    assert(requests.every(raw=>raw.includes('134')))
    assert(result.steps.some(s=>s.title.startsWith('滚动页面')))
    assert(!result.steps.some(s=>s.title.includes('点击控件')))
    hold=true
    await state('task',{...current,goal})
    await blocked.promise
    assert.equal((await api('task',{...current,goal})).statusCode,409)
    // Chat must resolve this same machine and decline to run while review
    // owns it. A parallel registry would report a missing desk or run twice.
    const thread=(await app.inject({method:'GET',url:'/v1/chat',cookies})).json()
    const busy=await app.inject({method:'POST',url:'/v1/chat/send',cookies,
      headers:{'x-session-revision':'1'},payload:{id:thread.id,rev:thread.rev,
        source:'auto',text:'读取当前网页',computer:{client:second,id}}})
    assert.match(busy.body,/工作区已有任务正在运行/)
    assert.equal(requests.length,3)
    const stopped=await state('control',{...current,op:'stop'})
    release.resolve()
    const final=await idle()
    assert.equal(final.steps.at(-1)?.title,'已停止本轮任务')
    const closed=await state('control',{id,epoch:stopped.epoch,op:'close'})
    assert.equal(closed.state,'closed')
    assert.equal((await api('frame?id='+id)).statusCode,404)
    await state('start',{})
    await app.inject({method:'POST',url:'/v1/demo/actor',cookies,payload:{actor:'lin'}})
    assert.equal((await api('state')).statusCode,409)
    assert.equal((await api('state',undefined,first,'2')).statusCode,404)
  }finally{resume.resolve();release.resolve();await app.close()}
})
