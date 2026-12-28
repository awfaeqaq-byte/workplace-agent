import {EventEmitter} from 'node:events'
import type {ServerResponse} from 'node:http'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {RuntimeStreams} from '../server/runtime/streams.ts'

class Channel extends EventEmitter{
  destroyed=false
  writableEnded=false
  writable=true
  sent:string[]=[]
  handle(){return this as unknown as ServerResponse}
  write(value:string){this.sent.push(value);return this.writable}
  destroy(){this.destroyed=true;this.emit('close')}
  end(value:string){this.writableEnded=true;this.sent.push(value);this.emit('close')}
}
const context={tenant:'private-scope',actor:'lin' as const,rev:7}

test('变化事件不含业务标识，普通连接看不到云电脑，重订阅必须重新核验',()=>{
  const streams=new RuntimeStreams()
  const normal=new Channel(),paired=new Channel(),foreign=new Channel()
  streams.attach(normal.handle(),context,false)
  streams.attach(paired.handle(),context,true)
  streams.attach(foreign.handle(),{...context,tenant:'other'},true)
  streams.announce(context.tenant,'turn-desktop-lin-7')
  streams.announce(context.tenant,'runtime-lin')
  assert.deepEqual(normal.sent,['retry: 1800\nevent: ready\ndata: {}\n\n','event: runtime\ndata: {}\n\n'])
  assert.deepEqual(paired.sent,[normal.sent[0],'event: desktop\ndata: {}\n\n',normal.sent[1]])
  assert.deepEqual(foreign.sent,[normal.sent[0]])
  streams.resync()
  streams.announce(context.tenant,'runtime-lin')
  streams.heartbeat()
  for(const ch of [normal,paired,foreign]){
    assert.equal(ch.writableEnded,true)
    assert.equal(ch.sent.at(-1),'event: resync\ndata: {}\n\n')
    assert.doesNotMatch(ch.sent.join(''),/private-scope|lin|7/)
  }
})

test('一台设备退出、过期和心跳过期不会关闭同岗位其他设备的连接',()=>{
  const streams=new RuntimeStreams()
  const [old,other,expired,quiet]=Array.from({length:4},()=>new Channel())
  streams.attach(old.handle(),{...context,device:'a'},false)
  streams.attach(other.handle(),{...context,rev:8,device:'b'},false)
  streams.attach(expired.handle(),{...context,rev:9,device:'c'},false,Date.now()-1)
  streams.announce(context.tenant,'identity-7')
  streams.announce(context.tenant,'runtime-lin')
  streams.attach(quiet.handle(),{...context,rev:10,device:'d'},false,Date.now()-1)
  streams.heartbeat()
  for(const ch of [old,expired,quiet]){
    assert.equal(ch.writableEnded,true)
    assert.equal(ch.sent.length,2)
    assert.equal(ch.sent.at(-1),'event: identity\ndata: {}\n\n')
  }
  assert.equal(other.writableEnded,false)
  assert.deepEqual(other.sent.slice(1),['event: runtime\ndata: {}\n\n',': connected\n\n'])
  streams.close()
  assert.equal(other.writableEnded,true)
})

test('慢连接直接断开并释放，正常读者仍能收到事件',()=>{
  const streams=new RuntimeStreams()
  const [stuck,normal,gone]=Array.from({length:3},()=>new Channel())
  streams.attach(stuck.handle(),context,false)
  streams.attach(normal.handle(),context,false)
  gone.destroyed=true
  streams.attach(gone.handle(),context,false)
  stuck.writable=false
  streams.heartbeat()
  assert.equal(stuck.destroyed,true)
  streams.announce(context.tenant,'runtime-lin')
  assert.equal(normal.sent.length,3)
  assert.equal(stuck.sent.length,2)
  assert.equal(gone.sent.length,0)
  normal.writableEnded=true
  streams.heartbeat()
  assert.equal(normal.sent.length,3)
  streams.close()
})

test('参会变动只唤醒本工作区获邀设备，不向其他设备或过期会话投递消息',()=>{
  const streams=new RuntimeStreams()
  const [first,other,foreign,expired,local]=Array.from({length:5},()=>new Channel())
  streams.attach(first.handle(),{...context,device:'invited'},false)
  streams.attach(other.handle(),{...context,rev:8,device:'other-device'},false)
  streams.attach(foreign.handle(),{...context,tenant:'elsewhere',device:'invited'},false)
  streams.attach(expired.handle(),{...context,rev:9,device:'old-device'},false,Date.now()-1)
  streams.attach(local.handle(),context,false)
  streams.meetingChanged(context.tenant,new Set(['invited','old-device']))
  assert.deepEqual(first.sent.slice(1),['event: meeting\ndata: {}\n\n'])
  for(const peer of [other,foreign,local])assert.equal(peer.sent.length,1)
  assert.equal(expired.writableEnded,true)
  assert.equal(expired.sent.at(-1),'event: identity\ndata: {}\n\n')
  streams.close()
})
