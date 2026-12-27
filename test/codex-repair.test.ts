import assert from 'node:assert/strict'
import test from 'node:test'
import {mkdtempDisposable,readdir} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import Fastify from 'fastify'
import cookie from '@fastify/cookie'

// Use an isolated, listening server so the origin check exercises its actual port.
// Never open the desktop browser, run Codex, or read a user's existing workspace.
test('本机网页重新配对只打开默认浏览器，发起方收不到票据',async t=>{
  await using tmp=await mkdtempDisposable(join(tmpdir(),'nexus-repair-'))
  const previous=process.env
  process.env={...previous,NEXUS_DATA_DIR:tmp.path,NEXUS_CODEX_CHAT:'1'}
  for(const key of ['NEXUS_PUBLIC_ORIGIN','NEXUS_PUBLIC_PROXY','NEXUS_WORKER_ID','NEXUS_PEER_ORIGIN'])delete process.env[key]
  t.after(()=>{process.env=previous})
  const {registerCodexAccess}=await import('../server/chat/pairing.ts')
  const instance='b'.repeat(32)
  const opened:string[]=[]
  const endpoint='/v1/chat/pair-local'
  async function start(open:(url:string)=>Promise<void>,id:string|undefined){
    const app=Fastify()
    t.after(()=>app.close())
    await app.register(cookie)
    const paired=registerCodexAccess(app,id,open)
    app.get('/v1/chat/status',async req=>({paired:paired(req)}))
    const origin=await app.listen({host:'127.0.0.1',port:0})
    const headers={host:new URL(origin).host,origin,'content-type':'application/json','sec-fetch-site':'same-origin'}
    const send=(extra:Record<string,string>={},payload:unknown={to:'peers'},remoteAddress='127.0.0.1',url=endpoint)=>
      app.inject({method:'POST',url,headers:{...headers,...extra},payload:JSON.stringify(payload),remoteAddress})
    return {app,origin,send}
  }
  const open=async(url:string)=>{opened.push(url)}
  const {app,origin,send}=await start(open,instance)
  const invalidHeaders:Record<string,string>[]=[{origin:''},{origin:'null'},{origin:'https://example.org'},
    {host:'example.org',origin:'http://example.org'},{'sec-fetch-site':'cross-site'},{'sec-fetch-site':'same-site'},
    {'x-forwarded-host':'example.org'},{'x-forwarded-for':'127.0.0.1'},{forwarded:'for=127.0.0.1'}]
  for(const invalid of invalidHeaders){
    assert.equal((await send(invalid)).statusCode,403)
  }
  assert.equal((await send({},undefined,'192.0.2.1')).statusCode,403)
  assert.equal((await send({'content-type':'text/plain'})).statusCode,415)
  for(const invalid of [{to:'//example.org'},{to:'peers',url:origin},{to:'assistant',port:1234},{},null]){
    assert.equal((await send({},invalid)).statusCode,400)
  }
  assert.equal((await send({},undefined,undefined,endpoint+'?url=example.org')).statusCode,400)
  assert.equal((await (await start(open,undefined)).send()).statusCode,404)
  process.env.NEXUS_PUBLIC_PROXY='1'
  assert.equal((await (await start(open,instance)).send()).statusCode,404)
  delete process.env.NEXUS_PUBLIC_PROXY
  assert.equal(opened.length,0)
  const [first,second]=await Promise.all([send(),send()])
  assert.deepEqual([first.statusCode,second.statusCode].sort(),[200,429])
  const result=first.statusCode===200?first:second
  assert.deepEqual(result.json(),{opened:true})
  assert.equal(result.cookies.length,0)
  assert.equal(result.headers.location,undefined)
  assert.equal(opened.length,1)
  const ticket=new URL(opened[0])
  assert.equal(ticket.origin,origin)
  assert.match(ticket.pathname,/^\/codex-pair\/[0-9a-f]{48}$/)
  assert.equal(ticket.search,'?to=peers')
  assert(!JSON.stringify(result.headers).includes(ticket.pathname.slice(-48)))
  assert.deepEqual(await readdir(tmp.path),['.codex-pair-'+instance+'-'+ticket.pathname.slice(-48)])
  assert.deepEqual((await app.inject('/v1/chat/status')).json(),{paired:false})
  const follow=await app.inject(ticket.pathname+ticket.search)
  assert.equal(follow.statusCode,303)
  assert.equal(follow.headers.location,'/#/handoff?peers=1')
  assert.equal((await app.inject(ticket.pathname)).statusCode,404)
  const {name,value}=follow.cookies[0]
  assert.deepEqual((await app.inject({url:'/v1/chat/status',cookies:{[name]:value}})).json(),{paired:true})
  const failure=await start(async url=>{opened.push(url);throw Error(url)},instance)
  const host=new URL(failure.origin).host.replace('127.0.0.1','localhost')
  const failed=await failure.send({host,origin:'http://'+host},{to:'assistant'})
  assert.equal(failed.statusCode,503)
  assert.equal(opened.length,2)
  assert.equal(new URL(opened[1]).origin,failure.origin)
  assert.equal(new URL(opened[1]).search,'?to=assistant')
  assert(!failed.body.includes('codex-pair/'))
  assert.deepEqual(await readdir(tmp.path),[])
})
