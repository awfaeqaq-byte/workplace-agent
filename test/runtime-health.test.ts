import assert from 'node:assert/strict'
import {test} from 'node:test'
import {RuntimeHealth,observe} from '../server/runtime/health.ts'

test('后台检查不能用接口可达替代，空转的成功轮询也算就绪',async()=>{
  let t=10
  const health=new RuntimeHealth(()=>t)
  assert.equal(health.snapshot().state,'starting')
  const initial=health.snapshot().checks
  assert.deepEqual(initial.map(c=>c.id),['live','handoff','files','studio','watches','companion','notices','events'])
  for(const {id} of initial)assert.equal(await observe(health,id,async()=>false),false)
  assert.equal(health.snapshot().state,'ready')
  t+=50_000
  assert.equal(health.snapshot().state,'degraded')
  assert.equal(health.snapshot().checks.find(c=>c.id==='live')?.state,'delayed')
  assert.equal(health.snapshot().checks.find(c=>c.id==='companion')?.state,'delayed')
  for(const {id} of initial)await observe(health,id,async()=>{})
  assert.equal(health.snapshot().state,'ready')
})

test('失败只公开组件和重试状态，较旧的并发检查不能覆盖新结果',async()=>{
  const health=new RuntimeHealth(()=>0)
  const slow=Promise.withResolvers<void>()
  const waiting=observe(health,'live',()=>slow.promise)
  const error=new Error('某公司密件 /private/meeting/42')
  await assert.rejects(observe(health,'live',async()=>{throw error}),err=>err===error)
  slow.resolve()
  await waiting
  assert.equal(health.snapshot().state,'degraded')
  assert.deepEqual(health.snapshot().checks[0],{id:'live',state:'retrying'})
  assert.doesNotMatch(JSON.stringify(health.snapshot()),/密件|meeting|42/)
  health.record('live',true)
  assert.equal(health.snapshot().checks[0].state,'ok')
  assert.equal(await observe(undefined,'live',async()=>17),17)
})

test('启动卡住、成功后卡住以及没有再收到事件心跳都可见，恢复后清除异常',async()=>{
  let t=0
  const health=new RuntimeHealth(()=>t)
  const blocked=Promise.withResolvers<void>()
  const task=observe(health,'files',()=>blocked.promise)
  t=70_000
  assert.ok(health.snapshot().checks.every(c=>c.state==='delayed'))
  blocked.resolve()
  await task
  assert.deepEqual(health.snapshot().checks[2],{id:'files',state:'ok'})
  health.record('events',true)
  t+=70_000
  assert.ok(health.snapshot().checks.every(c=>c.state==='delayed'))
  health.record('events',false)
  assert.equal(health.snapshot().checks.at(-1)?.state,'retrying')
})
