import {EventEmitter} from 'node:events'
import {setTimeout as wait} from 'node:timers/promises'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import type {Pool,PoolClient} from 'pg'
import {RuntimeHealth} from '../server/runtime/health.ts'
import {listenForChanges,streamEvent} from '../server/runtime/events.ts'

class Listener extends EventEmitter{
  released=0
  commands:string[]=[]
  fail=false
  async query(sql:string){
    this.commands.push(sql)
    if(this.fail)throw Error('offline')
  }
  release(destroy:boolean){assert.equal(destroy,true);this.released++}
  send(payload:string){this.emit('notification',{channel:'nexus_changes',payload})}
}
const sample=(health:RuntimeHealth)=>health.snapshot().checks.find(c=>c.id==='events')?.state
async function until(condition:()=>boolean){
  const end=performance.now()+2200
  while(!condition()&&performance.now()<end)await wait(5)
  assert.ok(condition())
}

test('通知断线、首次重连失败、再次订阅失败，最终补查一次，旧连接不影响新连接',async()=>{
  const health=new RuntimeHealth()
  const first=new Listener(),bad=new Listener(),last=new Listener()
  bad.fail=true
  let attempts=0,syncs=0
  const pool={connect:async()=>{
    attempts++
    if(attempts===1)return first
    if(attempts===2)throw Error('offline')
    return attempts===3?bad:last
  }} as unknown as Pool
  const events:string[]=[]
  const close=await listenForChanges(pool,health,(t,s)=>events.push(t+'/'+s),()=>syncs++,5)
  try{
    assert.equal(sample(health),'ok')
    for(const value of ['','{','null','[]','{"tenant":1}', '{"tenant":"t","scope":null}'])first.send(value)
    assert.deepEqual(events,[])
    first.send(JSON.stringify({tenant:'t',scope:'identity'}))
    first.emit('error',new Error('disconnected'))
    first.emit('end')
    assert.equal(sample(health),'retrying')
    await until(()=>syncs===1)
    assert.equal(sample(health),'ok')
    assert.equal(attempts,4)
    assert.equal(first.released,1)
    assert.equal(bad.released,1)
    first.emit('end')
    first.send(JSON.stringify({tenant:'t',scope:'stale'}))
    last.send(JSON.stringify({tenant:'t',scope:'sales'}))
    assert.deepEqual(events,['t/identity','t/sales'])
    assert.equal(last.released,0)
  }finally{await close()}
  assert.equal(last.released,1)
  assert.equal(syncs,1)
})

test('监听端正常结束也会重连，停机时正在获取的连接到达后直接释放',async()=>{
  const health=new RuntimeHealth()
  const first=new Listener(),later=new Listener()
  let calls=0
  const waiting=Promise.withResolvers<PoolClient>()
  const pool={connect:async()=>++calls===1?first:waiting.promise} as unknown as Pool
  const close=await listenForChanges(pool,health,()=>assert.fail(),()=>assert.fail(),5)
  first.emit('end')
  await until(()=>calls===2)
  const stopped=close()
  waiting.resolve(later as unknown as PoolClient)
  await stopped
  assert.equal(later.released,1)
  assert.deepEqual(later.commands,[])
  assert.equal(first.released,1)
})

test('通知仅用于同工作区、同岗位的刷新，未知范围、其他岗位和团队中的本地演练不广播',()=>{
  const s={actor:'director' as const,rev:1,tenant:'t'}
  assert.equal(streamEvent(s,'t','identity'),'identity')
  assert.equal(streamEvent(s,'x','identity'),undefined)
  assert.equal(streamEvent(s,'t','conversation-director'),'refresh')
  assert.equal(streamEvent(s,'t','conversation-legal'),undefined)
  assert.equal(streamEvent(s,'t','arbitrary'),undefined)
  assert.equal(streamEvent({...s,device:'d'},'t','sales'),undefined)
  assert.equal(streamEvent(s,'t','sales'),'refresh')
  assert.equal(streamEvent({...s,actor:'legal'},'t','sales'),undefined)
})

test('运行中任务按岗位通知，云电脑还需同一配对和身份版本，设备吊销只通知本人',()=>{
  const s={tenant:'w',actor:'lin' as const,rev:7}
  const team={...s,device:'device'}
  assert.equal(streamEvent(s,'w','runtime-lin'),'runtime')
  assert.equal(streamEvent(team,'w','runtime-lin'),'runtime')
  assert.equal(streamEvent(s,'w','notices-lin'),'notices')
  assert.equal(streamEvent(team,'w','notices-lin'),'notices')
  assert.equal(streamEvent(team,'w','notices-legal'),undefined)
  assert.equal(streamEvent(s,'other','notices-lin'),undefined)
  assert.equal(streamEvent({...s,actor:'guest'},'w','notices-guest'),undefined)
  assert.equal(streamEvent(team,'w','runtime-legal'),undefined)
  assert.equal(streamEvent(s,'other','runtime-lin'),undefined)
  assert.equal(streamEvent({...s,actor:'status'},'w','runtime-status'),undefined)
  assert.equal(streamEvent({...s,actor:'guest'},'w','runtime-guest'),undefined)
  assert.equal(streamEvent(s,'w','turn-desktop-lin-7'),undefined)
  assert.equal(streamEvent(s,'w','turn-desktop-lin-7',true),'desktop')
  assert.equal(streamEvent(team,'w','turn-desktop-lin-7',true),undefined)
  assert.equal(streamEvent({...s,actor:'legal'},'w','turn-desktop-legal-7',true),undefined)
  assert.equal(streamEvent(s,'w','turn-desktop-lin-6',true),undefined)
  assert.equal(streamEvent(s,'w','turn-chat-lin-7',true),undefined)
  assert.equal(streamEvent(team,'w','identity-7'),'identity')
  assert.equal(streamEvent(team,'w','identity-8'),undefined)
  assert.equal(streamEvent(s,'w','identity-7'),undefined)
})

test('首次连接失败也能启动，空闲探测失败会释放订阅再补查，结束后不再探测',async()=>{
  const health=new RuntimeHealth()
  const slow=new Listener(),last=new Listener()
  let attempts=0,syncs=0
  const pool={connect:async()=>{
    if(++attempts===1)throw Error('offline')
    return attempts===2?slow:last
  }} as unknown as Pool
  const close=await listenForChanges(pool,health,()=>assert.fail(),()=>{syncs++},15,15)
  try{
    assert.equal(sample(health),'retrying')
    await until(()=>syncs===1)
    slow.fail=true
    await until(()=>syncs===2&&last.commands.includes('SELECT 1'))
    assert.equal(attempts,3)
    assert.equal(slow.released,1)
    assert.equal(sample(health),'ok')
  }finally{await close()}
  const sent=last.commands.length
  await wait(40)
  assert.equal(last.commands.length,sent)
  assert.equal(last.released,1)
})
