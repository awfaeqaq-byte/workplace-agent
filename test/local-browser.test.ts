import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {Sandbox,localBrowserMode,localBrowserLabel,ready} from '../server/agent/sandbox.ts'
import {home,connectNetwork,readOnlyAddress} from '../server/agent/network.ts'
import {Workspace} from '../server/agent/workspace.ts'

test('公开浏览 · 检查公开页面和重定向中的账户操作',()=>{
  assert.equal(readOnlyAddress('https://example.com/doc').pathname,'/doc')
  for(const bad of ['https://example.com/logout','https://example.com/%64elete/1',
    'https://example.com/sign-in','http://10.0.0.7/','https://a:b@example.com/','file:///home/']){
    assert.throws(()=>readOnlyAddress(bad))
  }
})

const local={skip:!localBrowserMode,timeout:40000}
test('本机临时浏览器 · 本地首页、读屏、人工接管、任务范围与文件禁用',local,async t=>{
  assert.equal(ready(),false)
  const w=new Workspace({tenant:randomUUID(),actor:'director',rev:1})
  t.after(()=>w.close())
  const signal=AbortSignal.timeout(30000)
  await w.waitReady(signal)
  const stamp=()=>({id:w.id,epoch:w.version})
  const s=await w.view('test')
  assert.equal(s.url,home)
  assert.equal(s.isolation,localBrowserLabel)
  assert.equal((await w.frame(w.id)).readUInt16BE(0),0xffd8)
  assert.match(await w.inspect(signal),/Nexus/)
  await w.control('test',stamp(),'take')
  await assert.rejects(w.input('test',stamp(),{type:'navigate',url:'http://127.0.0.1/'}),/公开网页/)
  await assert.rejects(w.command('test',stamp(),'pwd'),{statusCode:403})
  await assert.rejects(w.upload('test',stamp(),'test.txt',Buffer.from('x')),{statusCode:403})
  assert.throws(()=>w.getFile(w.id,'test.txt'),{statusCode:403})
  await w.control('test',stamp(),'release')
  w.taskOrigin='https://example.org'
  await w.run(signal,()=>{},async s=>{
    const {epoch}=await w.acquire(s)
    const verify=async()=>{}
    await assert.rejects(w.act({tool:'open',target:'https://other.org/page',value:''},epoch,s,verify),/授权站点/)
    for(const tool of ['list','read_file','write_file','terminal'] as const){
      await assert.rejects(w.act({tool,target:'test.txt',value:'x'},epoch,s,verify),{statusCode:403})
    }
  })
  assert.deepEqual(w.documents,[])
  await w.close()
  assert.equal((await w.view('test')).state,'closed')
})

test('本机临时浏览器 · 实际 Chromium 拦截站外导航，不运行页面脚本，不提供本机文件工具',local,async t=>{
  const machine=new Sandbox(()=>{})
  t.after(()=>machine.close())
  const context=await machine.start()
  assert.deepEqual(await context.cookies(),[])
  const statuses:string[]=[]
  await connectNetwork(context,{
    taskOrigin:()=> 'https://example.org',
    status:text=>statuses.push(text),
    download:async()=>assert.fail('不应有下载')
  },AbortSignal.timeout(30000))
  const p=await context.newPage()
  await p.goto(home)
  await p.setContent('<title>原始内容</title><script>document.title="执行脚本"</script>')
  assert.equal(await p.title(),'原始内容')
  await assert.rejects(p.goto('https://other.org/',{timeout:4000}),/BLOCKED_BY_CLIENT/)
  assert.match(statuses.join(''),/授权站点/)
  await assert.rejects(machine.command('pwd'),/不提供/)
  await assert.rejects(machine.get('test.txt'),/不提供/)
  await assert.rejects(machine.put('test.txt',Buffer.from('x')),/不提供/)
  await assert.rejects(machine.list(),/不提供/)
})
