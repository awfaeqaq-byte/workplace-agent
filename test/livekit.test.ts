import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {test} from 'node:test'
import Fastify from 'fastify'
import {TokenVerifier} from 'livekit-server-sdk'
import {registerLiveKit,signLocalParticipant} from '../server/meetings/livekit.ts'
import type {RoomView} from '../shared/meeting-room.ts'

test('LiveKit · 短时单房，管家只听，发言人只能发布麦克风，双方均不可改写授权或发消息',async()=>{
  const settings={apiKey:randomBytes(15).toString('hex'),secret:randomBytes(40).toString('hex'),room:'meeting-'+randomUUID()}
  const verifier=new TokenVerifier(settings.apiKey,settings.secret)
  const listener='agent-'+randomUUID()
  for(const role of ['agent','speaker'] as const){
    const identity=role==='agent'?listener:'speaker-'+randomUUID()
    const token=await signLocalParticipant(settings,{role,name:'核对',identity,until:Date.now()+24000},listener)
    const result=await verifier.verify(token)
    const expires=(result as {exp?:number}).exp??0
    assert.ok(expires>Math.floor(Date.now()/1000)&&expires<=Math.floor(Date.now()/1000)+20)
    assert.equal(result.sub,identity)
    assert.deepEqual(result.attributes,{'nexus.role':role,'nexus.listener':listener,'nexus.consent':'meeting-audio-v1'})
    assert.deepEqual(result.video,{
      roomJoin:true,room:settings.room,hidden:false,canSubscribe:role==='agent',canPublish:role==='speaker',
      ...role==='speaker'?{canPublishSources:['microphone']}:{},canPublishData:false,canUpdateOwnMetadata:false
    })
  }
})

test('LiveKit · 服务器在启动前拒绝远程请求、无效授权、伪造来源、过期场次及不存在的发言席',async t=>{
  const app=Fastify(),id=randomUUID(),lease=randomUUID()
  t.after(async()=>{await app.close()})
  const view:RoomView={id,state:'listening',rev:2,minutes:true,auto:false,
    started:new Date().toISOString(),expires:new Date(Date.now()+240000).toISOString(),
    notes:[],created:0,batches:0,characters:0}
  let checks=0
  const stop=registerLiveKit(app,async(req,room)=>{
    checks++
    if(req.headers['x-session-revision']!=='7'||room!==id)throw Object.assign(Error('身份失效'),{statusCode:403})
    return view
  })
  const post=async(payload:object,host='127.0.0.1:4233',rev=7,remoteAddress='127.0.0.1')=>{
    const r=await app.inject({method:'POST',url:'/v1/local/meetings/livekit',remoteAddress,
      headers:{host,'x-session-revision':String(rev)},payload})
    assert.match(String(r.headers['cache-control']??'no-store'),/no-store/)
    assert.doesNotMatch(r.payload,/livekit-server|secret|token|localhost|example\.org|\.env/i)
    return r.statusCode
  }
  const grant={id,lease,op:'join',name:'小周',role:'speaker',consent:true}
  assert.equal(await post(grant,'example.org:4233'),403)
  assert.equal(await post(grant,undefined,7,'192.0.2.3'),403)
  assert.equal(await post({...grant,consent:false}),422)
  assert.equal(await post({...grant,source:'screen_share'}),422)
  assert.equal(await post({...grant,url:'https://example.org'}),422)
  assert.equal(await post({...grant,name:'小周：小王'}),422)
  assert.equal(await post({...grant,name:'甲'.repeat(21)}),422)
  assert.equal(checks,0)
  const lobby={id,op:'status'}
  assert.equal(await post({...lobby,lease}),422)
  assert.equal(await post(lobby,undefined,8),403)
  assert.equal(await post({...lobby,id:randomUUID()}),403)
  assert.equal(await post(lobby,undefined,7,'192.0.2.3'),403)
  const status=await app.inject({method:'POST',url:'/v1/local/meetings/livekit',payload:lobby,
    headers:{host:'127.0.0.1:4233','x-session-revision':'7'}})
  assert.deepEqual(status.json(),{state:'idle'})
  assert.match(String(status.headers['cache-control']),/no-store/)
  assert.equal(await post(grant,undefined,8),403)
  assert.equal(await post({...grant,id:randomUUID()}),403)
  assert.equal(await post(grant),409)
  assert.equal(await post({id,lease,op:'heartbeat'}),409)
  assert.equal(await post({id,lease,op:'connected'}),409)
  assert.equal(await post({id,lease,op:'receiving',seq:1,speakers:[]}),409)
  view.state='revoked'
  assert.equal(await post(lobby),409)
  assert.equal(await post({...grant,role:'agent'}),409)
  view.state='listening'
  view.expires=new Date(0).toISOString()
  assert.equal(await post({...grant,role:'agent'}),409)
  await stop(id)
})
