import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {mkdir,mkdtempDisposable} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import Fastify from 'fastify'
import type {Pool} from 'pg'
import {openHub} from '../server/peers/hub.ts'
import {fail,type Context} from '../server/store.ts'

test('小组进度接口只向配对的当前个人工作区返回只读状态，解绑或撤销即不可见',async()=>{
  await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-peer-http-'))
  const app=Fastify()
  const hub=openHub(join(dir.path,'hub'))
  hub.server.listen(0,'127.0.0.1')
  await once(hub.server,'listening')
  try{
    const addr=hub.server.address()
    assert(addr&&typeof addr==='object')
    const origin='http://127.0.0.1:'+addr.port
    for(const key of Object.keys(process.env))if(key.startsWith('NEXUS_'))delete process.env[key]
    Object.assign(process.env,{NEXUS_CODEX_CHAT:'1',NEXUS_CODEX_BIN:join(dir.path,'no-real-model'),
      NEXUS_DATA_DIR:dir.path,NEXUS_PEER_ORIGIN:origin})
    const {localRoot}=await import('../server/postgres.ts')
    assert.equal(localRoot,dir.path)
    const {registerPeers}=await import('../server/peers/http.ts')
    const {peerClient}=await import('../server/peers/client.ts')
    const owner:Context={tenant:'local-fixture',actor:'lin',rev:1}
    let paired=false
    const session={...owner}
    const pool={query:async()=>({rowCount:1})} as unknown as Pool
    registerPeers(app,pool,async req=>{
      if(req.headers['x-workspace-scope']==='old')fail(409)
      return session
    },()=>paired)
    const url='/v1/chat/peers/tasks'
    const get=(scope='active',rev='1')=>app.inject({url,method:'GET',
      headers:{'x-session-revision':rev,'x-workspace-scope':scope}})
    assert.equal((await get()).statusCode,403)
    paired=true
    assert.equal((await get('')).statusCode,409)
    assert.equal((await get('old')).statusCode,409)
    assert.equal((await get('active','2')).statusCode,409)
    session.device='team'
    assert.equal((await get()).statusCode,403)
    delete session.device
    assert.deepEqual((await get()).json(),{items:[]})
    const second=join(dir.path,'teammate')
    await mkdir(second,{mode:0o700})
    const desktop=peerClient(dir.path,origin,async()=>true)
    const teammate=peerClient(second,origin,async()=>true)
    try{
      await desktop.invoke(owner,{op:'join',code:hub.invite('alice')})
      await teammate.invoke(owner,{op:'join',code:hub.invite('bob')})
      const id=randomUUID()
      await desktop.invoke(owner,{op:'ask',id,to:'bob',question:'请核对联调信息'})
      const result=await get()
      assert.equal(result.statusCode,200)
      assert.equal(result.headers['cache-control'],'private, no-store')
      assert.equal(result.json().items[0].id,'peer:'+id)
      assert.equal(result.json().items[0].state,'waiting')
      await teammate.invoke(owner,{op:'reply',id,answer:'需要继续联调'})
      const reply=await get()
      assert.equal(reply.json().items[0].state,'review')
      assert.doesNotMatch(reply.body,/联调|alice|bob/)
      const path='/v1/chat/peers'
      const read=()=>app.inject({url:path,method:'GET',headers:{'x-session-revision':'1','x-workspace-scope':'active'}})
      const {peerBinding}=(await read()).json()
      assert.match(peerBinding,/^[a-f0-9]{64}$/)
      const post=(payload:object,scope='active',binding=peerBinding)=>app.inject({url:path,method:'POST',payload,
        headers:{'x-session-revision':'1','x-workspace-scope':scope,...(binding?{'x-peer-binding':binding}:{})}})
      const cmd={op:'delegate',as:'alice',source:'question',mode:'review',from:'bob',
        attempt:{id:randomUUID(),issuedAt:Date.now()}}
      session.tenant='other-workspace'
      for(const binding of ['',peerBinding,'old-view']){
        assert.equal((await post({op:'leave'},'active',binding)).statusCode,403)
      }
      session.tenant=owner.tenant
      for(const binding of ['','0'.repeat(64),'old-view']){
        for(const action of [cmd,{op:'ask',to:'bob',as:'alice',id:randomUUID(),question:'旧页面的委托'},
          {op:'permit',as:'alice',from:'bob',question:'旧问题',answer:'禁止外发'},{op:'leave'}]){
          const denied=await post(action,'active',binding)
          assert.equal(denied.statusCode,409)
          assert.match(denied.json().message,/刷新/)
        }
        const current=(await read()).json()
        assert.equal(current.peerBinding,peerBinding)
        assert(!current.delegate&&!current.permit)
        assert.equal(current.tickets.length,1)
      }
      const original=await post(cmd)
      assert.equal(original.statusCode,200)
      assert(!original.body.includes(cmd.attempt.id))
      paired=false
      assert.equal((await post(cmd)).statusCode,403)
      paired=true
      assert.equal((await post(cmd,'old')).statusCode,409)
      assert.equal((await post({...cmd,source:'runtime'})).statusCode,409)
      const duplicate=(await post(cmd)).json()
      assert.equal(duplicate.replayed,true)
      assert.deepEqual(duplicate.delegate,original.json().delegate)
      assert.equal((await post({op:'undelegate',id:duplicate.delegate.id})).statusCode,200)
      assert.equal((await post(cmd)).json().delegate,undefined)
      hub.revoke('alice')
      assert.deepEqual((await get()).json(),{items:[],offline:true})
      await desktop.invoke(owner,{op:'leave'})
      assert.deepEqual((await get()).json(),{items:[]})
    }finally{await desktop.close();await teammate.close()}
  }finally{await app.close();await hub.close()}
})
