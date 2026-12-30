import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import type {ServerResponse} from 'node:http'
import {syncBuiltinESMExports} from 'node:module'
import {test,type TestContext} from 'node:test'
import {setImmediate as settle} from 'node:timers/promises'
import type {Pool} from 'pg'
import {listenForChanges} from '../server/runtime/events.ts'
import {RuntimeHealth} from '../server/runtime/health.ts'
import {RuntimeStreams} from '../server/runtime/streams.ts'

class Listener extends EventEmitter{
  commands:string[]=[]
  released=0
  onQuery?:(sql:string)=>Promise<void>
  async query(sql:string){
    this.commands.push(sql)
    await this.onQuery?.(sql)
  }
  release(destroy:boolean){assert.equal(destroy,true);this.released++}
  notify(){this.emit('notification',{channel:'nexus_changes',payload:JSON.stringify({tenant:'team',scope:'runtime-lin'})})}
}
class Browser extends EventEmitter{
  destroyed=false
  writableEnded=false
  received:string[]=[]
  handle(){return this as unknown as ServerResponse}
  write(value:string){this.received.push(value);return true}
  end(value:string){this.received.push(value);this.writableEnded=true;this.emit('close')}
  destroy(){this.destroyed=true;this.emit('close')}
}
const session={tenant:'team',actor:'lin' as const,rev:1,device:'tablet'}

async function listen(t:TestContext,...clients:Listener[]){
  // Also update the named timers/promises import used for idle waits.
  t.mock.timers.enable({apis:['setTimeout']})
  syncBuiltinESMExports()
  t.after(()=>{t.mock.timers.reset();syncBuiltinESMExports()})
  const streams=new RuntimeStreams()
  const health=new RuntimeHealth()
  const pool={connect:async()=>clients.shift()} as unknown as Pool
  const close=await listenForChanges(pool,health,streams.announce,streams.resync,10,100)
  const tick=(ms:number)=>t.mock.timers.tick(ms)
  const state=()=>health.snapshot().checks.find(c=>c.id==='events')!.state
  return {streams,close,tick,state}
}

test('重连时同批到达的变化不能抢在重新验证身份之前发给旧设备',async t=>{
  const first=new Listener(),next=new Listener()
  const {streams,close,tick,state}=await listen(t,first,next)
  const old=new Browser(),current=new Browser()
  try{
    streams.attach(old.handle(),session,false)
    first.emit('end')
    await settle()
    assert.equal(state(),'retrying')
    // PostgreSQL can deliver NOTIFY in the same read as the LISTEN reply,
    // before the query promise resumes. A device may have been revoked.
    next.onQuery=async()=>next.notify()
    tick(10)
    await settle()
    assert.equal(state(),'ok')
    assert.equal(first.released,1)
    assert.deepEqual(old.received.slice(1),['event: resync\ndata: {}\n\n'])
    assert.equal(old.writableEnded,true)
    streams.attach(current.handle(),{...session,device:'new',rev:2},false)
    first.notify()
    next.notify()
    assert.deepEqual(current.received.slice(1),['event: runtime\ndata: {}\n\n'])
  }finally{streams.close();await close()}
  assert.equal(next.released,1)
})

test('心跳等待到期与停机发生在同一轮时，不再启动数据库查询',async t=>{
  const client=new Listener()
  const {close,tick}=await listen(t,client)
  tick(100)
  await close()
  assert.deepEqual(client.commands,['LISTEN nexus_changes'])
  assert.equal(client.released,1)
})

test('监听刚连上就再次断开时继续退避，通过一次心跳后恢复正常重试间隔',async t=>{
  const first=new Listener(),brief=new Listener(),stable=new Listener(),last=new Listener()
  const {close,tick}=await listen(t,first,brief,stable,last)
  const advance=async(ms:number)=>{tick(ms);await settle()}
  try{
    first.emit('end')
    await settle()
    await advance(10)
    assert.deepEqual(brief.commands,['LISTEN nexus_changes'])
    brief.emit('end')
    await settle()
    await advance(19)
    assert.deepEqual(stable.commands,[])
    await advance(1)
    await advance(100)
    assert.deepEqual(stable.commands,['LISTEN nexus_changes','SELECT 1'])
    stable.emit('end')
    await settle()
    await advance(10)
    assert.deepEqual(last.commands,['LISTEN nexus_changes'])
  }finally{await close()}
})

test('探测无响应时断开，超时后才响应的旧连接不能恢复旧订阅',async t=>{
  const first=new Listener(),next=new Listener()
  const {streams,close,tick,state}=await listen(t,first,next)
  const late=Promise.withResolvers<void>()
  const old=new Browser()
  try{
    streams.attach(old.handle(),session,false)
    first.onQuery=()=>late.promise
    tick(100)
    await settle()
    assert.deepEqual(first.commands,['LISTEN nexus_changes','SELECT 1'])
    tick(8000)
    await settle()
    assert.equal(first.released,1)
    assert.equal(state(),'retrying')
    late.resolve()
    first.notify()
    await settle()
    assert.equal(state(),'retrying')
    tick(10)
    await settle()
    assert.equal(state(),'ok')
    assert.deepEqual(old.received.slice(1),['event: resync\ndata: {}\n\n'])
  }finally{late.resolve();streams.close();await close()}
})

test('单台设备写入失败不影响其他设备收到变化和重连提示',()=>{
  const streams=new RuntimeStreams()
  const writeFailed=new Browser(),endFailed=new Browser(),other=new Browser()
  for(const peer of [writeFailed,endFailed,other])streams.attach(peer.handle(),session,false)
  writeFailed.write=()=>{throw Error('socket closed')}
  endFailed.end=()=>{throw Error('socket closed')}
  streams.announce('team','runtime-lin')
  assert.equal(writeFailed.destroyed,true)
  streams.resync()
  assert.equal(endFailed.destroyed,true)
  assert.deepEqual(other.received.slice(1),['event: runtime\ndata: {}\n\n','event: resync\ndata: {}\n\n'])
  assert.equal(other.writableEnded,true)
})

test('异步报告网络错误的设备立即退出，后续心跳和参会事件只发给正常连接',()=>{
  const streams=new RuntimeStreams()
  const broken=new Browser(),other=new Browser()
  for(const peer of [broken,other])streams.attach(peer.handle(),session,false)
  broken.emit('error',Error('connection reset'))
  streams.heartbeat()
  streams.meetingChanged('team',new Set([session.device]))
  assert.equal(broken.destroyed,true)
  assert.equal(broken.received.length,1)
  assert.deepEqual(other.received.slice(1),[': connected\n\n','event: meeting\ndata: {}\n\n'])
  streams.close()
})
