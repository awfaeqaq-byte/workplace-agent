import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {syncBuiltinESMExports} from 'node:module'
import {EventEmitter} from 'node:events'
import {Readable} from 'node:stream'
import https,{request} from 'node:https'
import dns,{lookup} from 'node:dns/promises'
import type {FastifyInstance} from 'fastify'
import type {BrowserContext,Route} from 'playwright'
import {registerWorkspaces} from '../server/agent/http.ts'
import {allowedTools,drive} from '../server/agent/loop.ts'
import {connectNetwork,home,publicAddress,publicIp} from '../server/agent/network.ts'
import {Workspace,emptyViewport} from '../server/agent/workspace.ts'
import type {Tool} from '../shared/workspace.ts'

// Offline policy fixtures only. Do not invoke the Workspace constructor: its
// normal boot path would launch WSL. Use the real lease and dispatch methods.
function localDesk(extra:Record<string,unknown>={}){
  const visible={...emptyViewport(),title:'独立测试',url:home}
  return Object.assign(Object.create(Workspace.prototype),{
    id:randomUUID(),session:{tenant:randomUUID(),actor:'director',rev:1},
    life:new AbortController(),lease:new AbortController(),epoch:1,serial:0,loading:false,
    error:'',status:'',steps:[],terminal:'',files:[],downloads:[],lastView:visible,
    machineQueue:Promise.resolve(),started:Promise.resolve(),lastActivity:Date.now(),disposed:false,
    browser:{
      observe:async()=>['标题 测试','网址 '+home,'正文','测试正文'].join('\n'),
      viewport:async()=>visible,
    },
    ...extra,
  }) as Workspace
}
const stamp=(d:Workspace)=>({id:d.id,epoch:d.version})
const noop=async()=>{}
const docs=[{name:'report.txt',size:25}]
const permitted=(goal:string)=>allowedTools(goal,home,docs,[],12)
const ask={tool:'ask' as const,target:'',value:'请确认下一步。'}
const blocked=(goal:string,...tools:Tool[])=>assert.deepEqual(permitted(goal).filter(t=>tools.includes(t)),[],goal)

test('工作区策略 · 地址静态校验与保留地址拒绝，不查 DNS',()=>{
  assert.equal(publicAddress(home),home)
  assert.equal(publicAddress('https://example.com/public'),'https://example.com/public')
  for(const url of [
    'file:///mock.txt','about:blank','https://localhost/','http://127.0.0.1/',
    'http://192.168.1.1/','http://[::1]/','https://example.com:8443/',
    'https://demo:demo@example.com/','https://example.com/?token=placeholder'
  ])assert.throws(()=>publicAddress(url))
  for(const ip of ['127.0.0.1','192.168.1.1','169.254.0.1','::1','10.0.0.1','192.0.2.1'])assert.equal(publicIp(ip),false)
})

test('工作区策略 · 网络拦截器对非读取请求、数据体和 WebSocket 直接拒绝',async()=>{
  let handle!:(route:Route)=>Promise<unknown>,socket!:(s:{close:()=>void})=>void
  const context={
    route:async(_:string,f:typeof handle)=>{handle=f},
    routeWebSocket:async(_:string,f:typeof socket)=>{socket=f},
  } as unknown as BrowserContext
  await connectNetwork(context,{download:noop,status:()=>{}},new AbortController().signal)
  for(const [method,body] of [['POST',''],['PUT',''],['GET','demo']]){
    let aborted=false
    await handle({
      request:()=>({isNavigationRequest:()=>true,resourceType:()=>'document',
        // A reserved host is a second guard against accidental network I/O.
        url:()=>'https://policy.invalid/',method:()=>method,postDataBuffer:()=>body?Buffer.from(body):null}),
      abort:async()=>{aborted=true},fulfill:async()=>assert.fail('应拒绝请求')
    } as unknown as Route)
    assert.equal(aborted,true)
  }
  let closed=false
  socket({close:()=>{closed=true}})
  assert.ok(closed)
})

test('工作区策略 · 读取现有文件没有赋予创建文件的权限',()=>{
  assert.ok(permitted('把结论保存为 summary.txt').includes('write_file'))
  blocked('只查看工作区 report.txt 内容，不保存','write_file')
  blocked('读取本地 report.txt','write_file')
  blocked('上传的 report.txt 有几行？','write_file')
})

test('工作区策略 · 仅阅读、禁止打开、查询本地数据都不应允许额外联网或输入',()=>{
  assert.ok(permitted('打开 https://example.com/').includes('open'))
  assert.ok(permitted('上网搜索公开天气资料').includes('search'))
  blocked('不要打开 https://example.com/，只解释这个网址','open','search','click')
  blocked('请只看当前网页，勿点击，勿输入','open','click','press','fill','search')
  blocked('查询本地数据','search','open','fill')
})

test('工作区策略 · 控制权切换立即中止旧租约，队列中的自动操作失效',async()=>{
  const d=localDesk(),client=randomUUID(),started=Promise.withResolvers<void>(),wait=Promise.withResolvers<void>()
  let sent=false
  Object.assign(d,{machine:{list:async()=>{sent=true;return []}}})
  await d.run(new AbortController().signal,()=>{},async signal=>{
    const prior=await d.acquire(signal)
    const task=d.act({tool:'list',target:'',value:''},prior.epoch,prior.signal,async()=>{
      started.resolve();await wait.promise
    })
    await started.promise
    const taken=d.control(client,stamp(d),'take')
    assert.equal(prior.signal.aborted,true)
    wait.resolve()
    await assert.rejects(task,{name:'AbortError'})
    await taken
    await assert.rejects(d.control(randomUUID(),stamp(d),'release'),{statusCode:409})
    const old=stamp(d)
    await d.control(client,old,'release')
    await assert.rejects(d.input(client,old,{type:'key',key:'Enter'}),{statusCode:409})
    assert.equal(sent,false)
  })
})

test('工作区策略 · 接管发生在模型规划期间，旧动作不得执行，归还时保留重新核查提示',async()=>{
  const d=localDesk()
  const client=randomUUID()
  let attempts=0,actions=0,second=''
  Object.assign(d,{act:async()=>{actions++;return '不应发生'}})
  await d.run(new AbortController().signal,()=>{},signal=>drive(d,'列出工作区文件',[],signal,noop,async input=>{
    if(++attempts===1){
      await d.control(client,stamp(d),'take')
      await d.control(client,stamp(d),'release')
      return {tool:'list',target:'',value:''}
    }
    second=JSON.stringify(input.history)
    return ask
  }))
  assert.equal(actions,0)
  assert.match(second,/交还|接管/)
})

test('工作区策略 · 未执行的动作不能作为网页读取成功凭据解锁文件生成',async()=>{
  const d=localDesk()
  let attempts=0,enabled=false
  await d.run(new AbortController().signal,()=>{},signal=>drive(d,'打开 https://example.com/ 后将页面写入 summary.txt',[],signal,noop,async input=>{
    if(++attempts===1)return {tool:'finish',target:'',value:'已经打开网页。'}
    enabled=input.allowed.includes('write_file')
    return ask
  }))
  assert.equal(attempts,2)
  assert.equal(enabled,false)
})

test('工作区策略 · 销毁工作区后到达的画面元数据不能重新进入已清空状态',async()=>{
  const late=Promise.withResolvers<ReturnType<typeof emptyViewport>>()
  const d=localDesk({browser:{viewport:()=>late.promise}})
  const pending=d.view('client')
  await d.close()
  late.resolve({...emptyViewport(),title:'旧页面',url:'https://example.com/'})
  const after=await pending
  assert.equal(after.state,'closed')
  assert.equal(after.url,'')
  assert.equal(d.visible.title,'')
})

test('工作区策略 · 同源子资源重定向重新复核，普通站内资源照常读取，不转发身份，旧下载中止',async t=>{
  // Replace both transport and resolver in this isolated Node test process.
  // Assert that the live ESM bindings are mocks before invoking any handler.
  const calls:string[]=[]
  const received=Promise.withResolvers<void>(),deliver=Promise.withResolvers<void>()
  let location='/public/readme'
  const resolving=Promise.withResolvers<void>(),dnsReturn=Promise.withResolvers<void>()
  const resolver=t.mock.method(dns,'lookup',async(host:string)=>{
    if(host==='slow.example.com'){resolving.resolve();await dnsReturn.promise}
    return [{address:'93.184.216.34',family:4}]
  })
  const transport=t.mock.method(https,'request',(url:URL,options:{headers:Record<string,string>},receive:(r:Readable)=>void)=>{
    calls.push(url.href)
    for(const k of ['authorization','cookie','referer'])assert.equal(options.headers[k],undefined)
    const redirect=url.pathname==='/redirect'
    return Object.assign(new EventEmitter(),{end(){
      if(url.pathname==='/late'){
        received.resolve()
        void deliver.promise.then(()=>receive(Object.assign(Readable.from([Buffer.from('late')]),{
          statusCode:200,headers:{'content-disposition':'attachment; filename="late.txt"'}
        })))
        return
      }
      receive(Object.assign(Readable.from([Buffer.from('hello')]),{statusCode:redirect?302:200,headers:redirect?{location}:{}}))
    }})
  })
  try{
    syncBuiltinESMExports()
    assert.equal(request,transport)
    assert.equal(lookup,resolver)
    let handle!:(route:Route)=>Promise<void>
    const context={
      route:async(_:string,cb:typeof handle)=>{handle=cb},
      routeWebSocket:noop,
    } as unknown as BrowserContext
    let owner=new AbortController(),saved=0
    await connectNetwork(context,{download:async()=>{saved++},status:()=>{},operationSignal:()=>owner.signal},new AbortController().signal)
    const run=async(navigation=false,slow=false)=>{
      let outcome=''
      calls.length=0
      await handle({
        request:()=>({isNavigationRequest:()=>navigation,resourceType:()=>navigation?'document':'script',
          url:()=>slow?'https://slow.example.com/guide':navigation?'https://docs.example.com/late':'https://docs.example.com/redirect',
          method:()=>'GET',postDataBuffer:()=>null,headers:()=>({cookie:'local',authorization:'local',referer:'local'})}),
        abort:async()=>{outcome='blocked'},
        fulfill:async(r:{body:Buffer})=>{outcome=r.body.toString()},
      } as unknown as Route)
      return outcome
    }
    assert.equal(await run(),'hello')
    assert.deepEqual(calls,['https://docs.example.com/redirect','https://docs.example.com/public/readme'])
    for(location of ['/payment','/login','https://other.example.com/guide','http://127.0.0.1/']){
      assert.equal(await run(),'blocked')
      assert.equal(calls.length,1)
    }
    const late=run(true)
    await received.promise
    owner.abort()
    deliver.resolve()
    assert.equal(await late,'blocked')
    assert.equal(saved,0)
    assert.equal(await run(),'blocked')
    assert.equal(calls.length,0)
    owner=new AbortController()
    location='/public/readme'
    assert.equal(await run(),'hello')
    const pending=run(false,true)
    await resolving.promise
    owner.abort()
    try{
      const outcome=await Promise.race([pending,new Promise<null>(resolve=>setImmediate(()=>resolve(null)))])
      assert.equal(outcome,'blocked')
      assert.equal(calls.length,0)
    }finally{dnsReturn.resolve()}
    await new Promise<void>(resolve=>setImmediate(resolve))
    assert.equal(calls.length,0)
  }finally{
    transport.mock.restore()
    resolver.mock.restore()
    syncBuiltinESMExports()
  }
})

test('工作区策略 · 旧帧到达时拒绝旧代次，新接管窗口不复用旧画面',async()=>{
  const old=Promise.withResolvers<Buffer>()
  let count=0
  const d=localDesk({browser:{frame:async()=>++count===1?old.promise:Buffer.from('new')}})
  const previous=d.frame(d.id)
  await d.control(randomUUID(),stamp(d),'take')
  const next=d.frame(d.id)
  old.resolve(Buffer.from('old'))
  await assert.rejects(previous,{statusCode:409})
  assert.equal((await next).toString(),'new')
  assert.equal(count,2)
})

test('工作区策略 · 后台标签自行关闭后，排队的关闭请求不能误关挪到原位置的其他标签',async()=>{
  const ready=Promise.withResolvers<void>()
  const active=Symbol(),target=Symbol(),other=Symbol()
  const tabDocuments=[active,target,other]
  const closed:symbol[]=[]
  const d=localDesk({machineQueue:ready.promise,browser:{documentKey:active,tabDocuments,
    input:async({index}:{index:number})=>{closed.push(tabDocuments[index])}}})
  const client=randomUUID()
  await d.control(client,stamp(d),'take')
  const pending=d.input(client,stamp(d),{type:'closeTab',index:1})
  tabDocuments.splice(1,1)
  ready.resolve()
  await assert.rejects(pending,{statusCode:409})
  assert.deepEqual(closed,[])
  await d.input(client,stamp(d),{type:'closeTab',index:1})
  assert.deepEqual(closed,[other])
})

test('工作区策略 · 并发预览共用一次截图，切换标签时旧帧和新帧交错也只交付新屏幕',async()=>{
  const first=Promise.withResolvers<Buffer>(),second=Promise.withResolvers<Buffer>()
  let shots=0
  const d=localDesk({browser:{input:noop,frame:async()=>++shots===1?first.promise:second.promise}})
  const client=randomUUID()
  await d.control(client,stamp(d),'take')
  const old=Promise.all(Array.from({length:20},()=>d.frame(d.id)))
  assert.equal(shots,1)
  await d.input(client,stamp(d),{type:'tab',index:1})
  const next=Promise.all(Array.from({length:20},()=>d.frame(d.id)))
  assert.equal(shots,2)
  first.resolve(Buffer.from('old'))
  await new Promise<void>(resolve=>setImmediate(resolve))
  const extra=d.frame(d.id)
  assert.equal(shots,2)
  second.resolve(Buffer.from('current'))
  const frames=[...await old,...await next,await extra]
  assert.ok(frames.every(value=>value.toString()==='current'))
  assert.equal(shots,2)
})

test('工作区策略 · 已交付的写入允许落盘，停止或销毁后不再补发读取，不恢复已清理目录',async()=>{
  for(const intent of ['stop','close'] as const){
    const sent=Promise.withResolvers<void>(),resume=Promise.withResolvers<void>()
    let reads=0
    const d=localDesk({machine:{put:async()=>{sent.resolve();await resume.promise;return docs},
      get:async()=>{reads++;return Buffer.from('正文')},close:noop}})
    const job=d.run(new AbortController().signal,()=>{},async signal=>{
      const lease=await d.acquire(signal)
      return d.act({tool:'write_file',target:'report.txt',value:'正文'},lease.epoch,lease.signal,noop)
    })
    await sent.promise
    await d.control(randomUUID(),stamp(d),intent)
    resume.resolve()
    await assert.rejects(job,{name:'AbortError'})
    assert.equal(reads,0)
    assert.deepEqual(d.documents,intent==='close'?[]:docs)
  }
})

test('工作区策略 · 销毁后迟到的人工输入与终端返回不写回工作区',async()=>{
  const sent=Promise.withResolvers<void>(),done=Promise.withResolvers<string>()
  const d=localDesk({machine:{command:async()=>{sent.resolve();return done.promise},close:noop}})
  const client=randomUUID()
  await d.control(client,stamp(d),'take')
  const job=d.command(client,stamp(d),'pwd')
  await sent.promise
  await d.control(client,stamp(d),'close')
  done.resolve('old text')
  await assert.rejects(job,{statusCode:409})
  const view=await d.view(client)
  assert.equal(view.state,'closed')
  assert.equal(view.terminal,'')
  assert.deepEqual(view.steps,[])
})

test('工作区策略 · 抢回后旧窗口输入与交还均失效，新窗口可以交还',async()=>{
  const a=randomUUID(),b=randomUUID()
  let clicks=0
  const d=localDesk({browser:{input:async()=>{clicks++}}})
  await d.control(a,stamp(d),'take')
  const first=stamp(d)
  await d.control(b,first,'take')
  await assert.rejects(d.input(a,first,{type:'click',x:1,y:2}),{statusCode:409})
  await assert.rejects(d.input(a,stamp(d),{type:'click',x:1,y:2}),{statusCode:409})
  await assert.rejects(d.control(a,stamp(d),'release'),{statusCode:409})
  await d.input(b,stamp(d),{type:'click',x:1,y:2})
  await d.control(b,stamp(d),'release')
  assert.equal(clicks,1)
})

test('工作区策略 · 关闭即释放名额，同一身份重启不会被较慢的销毁响应删除',async t=>{
  // Stub boot before constructing any Workspace. Handler registration itself
  // is in memory: no Fastify instance, server, browser or process is started.
  const proto=Workspace.prototype as unknown as {boot:()=>Promise<void>}
  const boot=t.mock.method(proto,'boot',async function(this:Workspace){Object.assign(this,{loading:false})})
  assert.equal(proto.boot,boot)
  type RouteFn=(req:object)=>Promise<unknown>
  let shutdown!:()=>Promise<void>
  const routes=new Map<string,RouteFn>()
  const app={
    addHook:(_:string,hook:typeof shutdown)=>{shutdown=hook},
    post:(key:string,fn:RouteFn)=>{routes.set(key,fn)}, get:()=>{},
  } as unknown as FastifyInstance
  const session=()=>({tenant:randomUUID(),rev:1,actor:'director' as const})
  let s=session()
  const desks=registerWorkspaces(app,async()=>s)
  const client=randomUUID()
  const dispose=(d:Workspace)=>routes.get('/v1/workspace/control')!({
    body:{...stamp(d),op:'close'},headers:{'x-session-revision':'1','x-workspace-client':client}
  })
  try{
    const start=routes.get('/v1/workspace/start')!
    await assert.rejects(start({body:{},headers:{'x-session-revision':'9','x-workspace-client':client}}),{statusCode:409})
    assert.equal(boot.mock.callCount(),0)
    for(let i=0;i<7;i++){s=session();await dispose(desks.ensure(s))}
    const closing=Promise.withResolvers<void>(),postpone=Promise.withResolvers<void>()
    const d=desks.ensure(s)
    Object.assign(d,{machine:{close:async()=>{closing.resolve();await postpone.promise}}})
    const pending=dispose(d)
    await closing.promise
    const replacement=desks.ensure(s)
    postpone.resolve()
    await pending
    assert.equal(desks.ensure(s,replacement.id),replacement)
    assert.throws(()=>desks.ensure(s,d.id),{statusCode:409})
    // No network, renderer or pending machine task should block a handover.
    const pendingAction=Promise.withResolvers<void>(),pendingMeta=Promise.withResolvers<ReturnType<typeof emptyViewport>>()
    Object.assign(replacement,{machineQueue:pendingAction.promise,browser:{viewport:()=>pendingMeta.promise}})
    try{
      const response=routes.get('/v1/workspace/control')!({
        body:{...stamp(replacement),op:'take'},headers:{'x-session-revision':'1','x-workspace-client':client}
      })
      const result=await Promise.race([response,new Promise<null>(resolve=>setImmediate(()=>resolve(null)))])
      assert.ok(result,'接管响应不能等待旧动作或网页标题')
      assert.equal((result as {mine:boolean}).mine,true)
      assert.equal((result as {state:string}).state,'paused')
    }finally{
      pendingAction.resolve()
      pendingMeta.resolve(emptyViewport())
    }
    const owner=s
    s=session()
    await assert.rejects(dispose(replacement),{statusCode:404})
    assert.equal(replacement.closed,false)
    s=owner
    for(let i=0;i<4;i++)desks.ensure(session())
    assert.throws(()=>desks.ensure(session()),{statusCode:429})
  }finally{await shutdown()}
})

test('工作区策略 · 自动操作检查控件与焦点所在表单，人接管时废弃迟到的审查结果',async()=>{
  const reviewing=Promise.withResolvers<void>(),late=Promise.withResolvers<string>()
  let detail='button 开始 | 表单 post https://example.com/',dispatched=0
  const d=localDesk({browser:{
    describe:async()=>{if(detail)return detail;reviewing.resolve();return late.promise},
    act:async()=>{dispatched++;return '已执行'},
    viewport:async()=>emptyViewport()
  }})
  await d.run(new AbortController().signal,()=>{},async signal=>{
    const lease=await d.acquire(signal)
    const run=(target:string)=>d.act({tool:target==='Enter'?'press':'click',target,value:''},lease.epoch,lease.signal,noop)
    await assert.rejects(run('1'),/已拦截/)
    detail='当前焦点 | 账号口令 | password'
    await assert.rejects(run('Enter'),/已拦截/)
    detail='link 文档 | 链接 https://example.com/docs'
    await run('2')
    assert.equal(dispatched,1)
    detail=''
    const check=run('3')
    await reviewing.promise
    await d.control(randomUUID(),stamp(d),'take')
    late.resolve('link 公开文档')
    await assert.rejects(check,{name:'AbortError'})
    assert.equal(dispatched,1)
  })
})

test('工作区策略 · 会议邀请与带准入口令的链接不能通过地址栏、结果或跳转进入普通网页',()=>{
  for(const u of [
    'https://meeting.tencent.com/dm/example',
    'http://meet.google.com/aaa-bbbb-ccc',
    'https://example.com/redir?next=https%3A%2F%2Fmeet.google.com%2Faaa-bbbb-ccc',
    'https://example.com/join?pwd=DEMO',
    'https://example.com/redirect?%70wd=DEMO',
  ])assert.throws(()=>publicAddress(u),/会议管家/,u)
  assert.equal(publicAddress('https://docs.feishu.cn/docx/example'),'https://docs.feishu.cn/docx/example')
})
