import test from 'node:test'
import assert from 'node:assert/strict'
import {syncBuiltinESMExports} from 'node:module'
import dns,{lookup} from 'node:dns/promises'
import https,{request,type RequestOptions} from 'node:https'
import {EventEmitter} from 'node:events'
import {Readable} from 'node:stream'
import {publicPeerOrigin,publicPeerFetch} from '../server/peers/transport.ts'

const origin='https://group.example.org'
const url=origin+'/v1/peers/'
const join={method:'POST',body:'{}',headers:{'content-type':'application/json'},redirect:'error'} as const

test('粘贴中继地址时只接受标准 HTTPS 域名，可带默认端口或根斜线',()=>{
  assert.equal(publicPeerOrigin(origin),origin)
  assert.equal(publicPeerOrigin('HTTPS://GROUP.Example.ORG:443/'),origin)
  for(const raw of ['http://group.example.org','https://company','https://dev.local','https://corp.internal',
    'https://start.nexus.test/','https://127.0.0.1','https://[::1]','https://93.184.216.34','https://2130706433',
    'https://0x7f.0.0.1','https://user@group.example.org','https://@group.example.org','https://a..com',
    'https://a-.com','https://bad_name.com','https://'+('x'.repeat(64))+'.com',origin+'.',origin+'\n',
    origin+'/api/..',origin+'/%2e',origin+'/path',origin+'?',origin+'#',origin+':8443',origin+'//'])
    assert.throws(()=>publicPeerOrigin(raw),{statusCode:400},raw)
})

test('公网中继逐次检查 DNS，连接锁定验证过的地址，禁止转发和扩展接口',async t=>{
  let addresses=['93.184.216.34'],status=200
  let body=[Buffer.from('{"ok":true}')]
  const waiting=Promise.withResolvers<void>()
  let hang=false
  const resolver=t.mock.method(dns,'lookup',async(host:string)=>{
    assert.equal(host,'group.example.org')
    if(hang)await waiting.promise
    return addresses.map(address=>({address,family:4}))
  })
  const calls:{url:URL;options:RequestOptions}[]=[]
  const transport=t.mock.method(https,'request',(url:URL,options:RequestOptions,receive:(r:Readable)=>void)=>{
    calls.push({url,options})
    return Object.assign(new EventEmitter(),{end(data:string){
      assert.equal(data,join.body)
      receive(Object.assign(Readable.from(body),{statusCode:status,headers:{location:'https://other.example.org/'}}))
    }})
  })
  try{
    syncBuiltinESMExports()
    assert.equal(lookup,resolver)
    assert.equal(request,transport)
    for(const bad of ['admin','invite','ask?u=2','join/','../peers/join','reply#','%73ync'])
      await assert.rejects(publicPeerFetch(url+bad,join))
    await assert.rejects(publicPeerFetch(url+'join',{...join,method:'GET'}))
    await assert.rejects(publicPeerFetch(url+'join',{...join,body:'a'.repeat(8193)}))
    await assert.rejects(publicPeerFetch(url+'join',{...join,signal:AbortSignal.abort()}),{name:'AbortError'})
    assert.equal(resolver.mock.callCount(),0)
    assert.equal(calls.length,0)

    const result=await publicPeerFetch(url+'join',join)
    assert.deepEqual(await result.json(),{ok:true})
    const {url:target,options}=calls[0]
    assert.equal(target.href,url+'join')
    assert.equal(options.agent,false)
    assert.equal(options.rejectUnauthorized,true)
    assert.equal(options.family,4)
    assert.equal(options.method,'POST')
    assert.equal(options.signal?.aborted,false)
    assert.equal((options.headers as Record<string,string>).authorization,undefined)
    addresses=['127.0.0.1']
    let pinned=''
    options.lookup!('group.example.org',{family:4},(error,address)=>{assert.ifError(error);pinned=String(address)})
    assert.equal(pinned,'93.184.216.34')
    assert.equal(resolver.mock.callCount(),1)
    for(const bad of ['127.0.0.1','192.168.1.1','169.254.169.254','168.63.129.16','::1']){
      addresses=['93.184.216.34',bad]
      await assert.rejects(publicPeerFetch(url+'join',join))
    }
    assert.equal(calls.length,1)
    addresses=['93.184.216.34']
    const auth='Bearer '+'a'.repeat(64)
    const config={...join,headers:{...join.headers,authorization:auth}}
    status=307
    await assert.rejects(publicPeerFetch(url+'sync',config))
    assert.equal(calls.length,2)
    assert.equal((calls[1].options.headers as Record<string,string>).authorization,auth)
    status=401
    assert.equal((await publicPeerFetch(url+'sync',config)).status,401)
    status=200
    body=[Buffer.alloc(1_500_000),Buffer.alloc(1)]
    await assert.rejects(publicPeerFetch(url+'sync',config))
    hang=true
    const stop=new AbortController()
    const pending=publicPeerFetch(url+'sync',{...config,signal:stop.signal})
    stop.abort()
    await assert.rejects(pending,{name:'AbortError'})
    assert.equal(calls.length,4)
  }finally{
    waiting.resolve()
    resolver.mock.restore()
    transport.mock.restore()
    syncBuiltinESMExports()
  }
})
