// Standalone protocol regression. No real profile, system service, model
// or external network is involved. The OS assigns all test ports.
import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {once} from 'node:events'
import {mkdtempDisposable,writeFile} from 'node:fs/promises'
import {createServer as httpServer} from 'node:http'
import {createServer as tcpServer} from 'node:net'
import {randomBytes} from 'node:crypto'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {promisify} from 'node:util'
import test from 'node:test'
import {serviceHealth,serviceHome,serviceReadiness,schedulerLabel,serviceShutdown,temporaryServiceError} from '../scripts/service-http.mjs'
import {serviceOwner} from '../scripts/service-identity.mjs'

async function listen(t,server){
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(async()=>{
    server.closeAllConnections?.()
    await new Promise(resolve=>server.close(resolve))
  })
  return server.address().port
}
const health={application:'nexus-workbench',database:'PostgreSQL',instance:randomBytes(16).toString('hex'),workers:2}
const secret=randomBytes(32).toString('hex')

test('启动探测 · 接受后立即重置只中断本次请求，同一进程可继续检查',async t=>{
  const port=await listen(t,tcpServer(socket=>socket.resetAndDestroy()))
  for(let n=0;n<64;n++)await assert.rejects(serviceHealth(port,{timeout:1500}),temporaryServiceError)
  const ready=await listen(t,httpServer((req,res)=>{
    assert.equal(req.socket.localAddress,'127.0.0.1')
    assert.equal(req.url,'/v1/health')
    assert.equal(req.headers['x-nexus-control'],undefined)
    res.writeHead(200,{'content-type':'application/json; charset=utf-8'})
    res.end(JSON.stringify(health))
  }))
  assert.deepEqual(await serviceHealth(ready),health)
})

test('启动探测 · 不跟随重定向，不在健康检查或 UI 请求中附带控制口令',async t=>{
  const seen=[]
  const port=await listen(t,httpServer((req,res)=>{
    seen.push(req.url)
    if(req.url==='/v1/local/shutdown'){
      assert.equal(req.method,'POST')
      assert.equal(req.headers['x-nexus-control'],secret)
    }else assert.equal(req.headers['x-nexus-control'],undefined)
    res.writeHead(307,{location:'/elsewhere'}).end()
  }))
  await assert.rejects(serviceHealth(port),{code:'ERR_NEXUS_RESPONSE'})
  await assert.rejects(serviceHome(port),{code:'ERR_NEXUS_RESPONSE'})
  await assert.rejects(serviceShutdown(port,secret),{code:'ERR_NEXUS_RESPONSE'})
  assert.deepEqual(seen,['/v1/health','/','/v1/local/shutdown'])
})

test('启动探测 · 拒绝伪健康、无效 JSON、超长和截断响应，不回显原文',async t=>{
  let body
  const port=await listen(t,httpServer((req,res)=>{
    res.writeHead(200,{'content-type':'application/json'})
    if(body===null){res.write('{');res.socket.destroy();return}
    res.end(body)
  }))
  for(body of [secret,'x'.repeat(70_000),JSON.stringify({...health,instance:''}),
    JSON.stringify({...health,application:'other'}),JSON.stringify({...health,workers:'2'}),JSON.stringify({...health,runtime:'simulated'})]){
    await assert.rejects(serviceHealth(port),e=>e.code==='ERR_NEXUS_RESPONSE'&&!String(e).includes(secret))
  }
  body=null
  await assert.rejects(serviceHealth(port),temporaryServiceError)
  body=JSON.stringify({closing:false})
  await assert.rejects(serviceShutdown(port,secret),{code:'ERR_NEXUS_RESPONSE'})
})

test('启动探测 · 限制端口、支持主动取消和完整请求超时',{timeout:5000},async t=>{
  let seen=0
  const server=httpServer((req,res)=>{seen++;res.writeHead(200,{'content-type':'application/json'});res.write('{')})
  const port=await listen(t,server)
  for(const invalid of [0,-1,80,65536,1.5,String(port),'localhost'])await assert.rejects(serviceHealth(invalid),RangeError)
  await assert.rejects(serviceShutdown(port,'invalid'),TypeError)
  await assert.rejects(serviceHealth(port,{signal:AbortSignal.abort()}),{name:'AbortError'})
  assert.equal(seen,0)
  const controller=new AbortController()
  const hit=once(server,'request')
  const pending=serviceHealth(port,{signal:controller.signal})
  const [req]=await hit
  const socket=req.socket,errors=[]
  socket.on('error',e=>errors.push(e.code))
  const closed=new Promise(resolve=>socket.once('close',resolve))
  controller.abort()
  await assert.rejects(pending,{name:'AbortError'})
  await closed
  assert.equal(socket.destroyed,true)
  assert.ok(errors.every(code=>['ECONNRESET','ECONNABORTED','EPIPE'].includes(code)))
  await assert.rejects(serviceHealth(port,{timeout:120}),{name:'TimeoutError'})
  assert.equal(seen,2)
})

test('启动探测 · 即便同端口的服务就绪，旧实例也不能通过检查或发送停机口令',
  {skip:!['darwin','linux'].includes(process.platform)},async t=>{
    const seen=[]
    const port=await listen(t,httpServer((req,res)=>{
      seen.push([req.method,req.url,req.headers['x-nexus-control']!==undefined])
      res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(health))
    }))
    await using profile=await mkdtempDisposable(join(tmpdir(),'nexus-old-instance-'))
    const state={pid:process.pid,port,secret,instance:randomBytes(16).toString('hex'),owner:await serviceOwner(profile.path)}
    await writeFile(join(profile.path,'service.json'),JSON.stringify(state),{mode:0o600})
    const env={NEXUS_PORT:String(port),NEXUS_DATA_DIR:profile.path}
    const cli=fileURLToPath(new URL('../scripts/service.mjs',import.meta.url))
    for(const command of ['check','stop']){
      const result=await promisify(execFile)(process.execPath,[cli,command],{env,timeout:5000}).catch(e=>e)
      assert.equal(result.code,1)
      assert.match(result.stdout,/^MISMATCH /)
      assert(!(result.stdout+result.stderr).includes(secret))
    }
    assert.deepEqual(seen,[['GET','/v1/health',false],['GET','/v1/health',false]])
  })

test('工作台状态 · 区分进程、调度和未上报的旧服务',()=>{
  assert.equal(serviceReadiness({workers:1,runtime:'ready'}),'WORKERS')
  for(const runtime of ['starting','degraded'])assert.equal(serviceReadiness({workers:2,runtime}),'SCHEDULERS')
  assert.equal(serviceReadiness({workers:2,runtime:'ready'}),'READY')
  assert.equal(serviceReadiness({workers:2}),'READY')
  assert.match(schedulerLabel('degraded'),/调度异常/)
  assert.match(schedulerLabel('starting'),/启动中/)
  assert.equal(schedulerLabel(undefined),'未报告调度状态')
  assert.equal(schedulerLabel('ready'),'调度正常')
})
