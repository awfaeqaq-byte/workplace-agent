import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import test from 'node:test'
import {checkSubmission,expireSubmissions,recordSubmission} from '../server/peers/submissions.ts'
import {peerAction} from '../server/peers/client.ts'
import {pair,request,question,grant,result} from './fixtures/peer-recovery.ts'

const attempt=()=>({id:randomUUID(),issuedAt:Date.now()})
const permit={op:'permit',from:'alice',question,answer:'这次按约定自动答复'}

test('调查的本机响应遗失，重启后同号重试读取原结果，清除结果后重试也不重新调用',async()=>{
  await using x=await pair()
  const t=request()
  await x.a(t)
  const cmd={op:'investigate',source:'runtime',id:t.id,attempt:attempt()}
  await x.b(cmd)
  await x.tick()
  const first=(await x.finish()).work?.[0]
  assert.equal(first?.status,'ready')
  await x.restart()
  const retry=await x.b(cmd)
  assert.equal(retry.replayed,true)
  assert.deepEqual(retry.work?.[0],first)
  assert(!JSON.stringify(retry).includes(cmd.attempt.id))
  await x.tick()
  assert.equal(x.calls.length,1)
  await x.b({op:'discard',id:t.id})
  const cleared=await x.b(cmd)
  assert.equal(cleared.replayed,true)
  assert(!cleared.work?.length)
  await x.tick()
  assert.equal(x.calls.length,1)
  await x.b({...cmd,attempt:attempt()})
  await x.tick()
  assert.equal((await x.finish()).work?.[0].status,'ready')
  assert.equal(x.calls.length,2)
})

test('同号并发授权只受理一次，授权用完后重试不能交给下一张工单',async()=>{
  for(const settings of [grant,permit]){
    await using x=await pair()
    const cmd={...settings,attempt:attempt()}
    const states=await Promise.all(Array.from({length:4},()=>x.b(cmd)))
    assert.equal(states.filter(s=>!s.replayed).length,1)
    const first=request()
    await x.a(first)
    await x.tick()
    await x.finish()
    await x.restart()
    const retry=await x.b(cmd)
    assert.equal(retry.replayed,true)
    assert(!retry.delegate&&!retry.permit)
    const second=request()
    await x.a(second)
    await x.tick()
    assert.deepEqual(x.replies,[{id:first.id,answer:settings===permit?permit.answer:result.receipt}])
    assert.equal((await x.a()).tickets.find(t=>t.id===second.id)?.status,'pending')
    const history=JSON.parse(await x.read()).submissions
    assert(history)
    assert.doesNotMatch(JSON.stringify(history),/草稿|本机分析|联调进度|约定自动答复|alice|runtime/)
  }
})

test('同一操作号不能改授权范围、内容、时间或会话版本，撤销后不能恢复',async()=>{
  await using x=await pair()
  const cmd={...grant,attempt:attempt()}
  const first=await x.b(cmd)
  await x.b({op:'undelegate',id:first.delegate!.id})
  assert.equal((await x.b(cmd)).replayed,true)
  for(const changed of [
    {...cmd,mode:'review'},{...cmd,source:'project'},{...cmd,from:'other'},
    {...cmd,attempt:{...cmd.attempt,issuedAt:cmd.attempt.issuedAt-1}},
    {...permit,attempt:cmd.attempt},
  ])await assert.rejects(x.b(changed),{statusCode:409})
  x.faults.revision++
  await assert.rejects(x.current(cmd),{statusCode:409})
  assert.equal((await x.current()).delegate,undefined)
  assert.equal((await x.current({...cmd,attempt:attempt()})).delegate?.from,'alice')
  assert.deepEqual(x.replies,[])
})

test('过期或未来的操作不再授予权限，过期记录自动清除；旧版无操作号的命令仍可用',async t=>{
  let now=Date.now()
  t.mock.method(Date,'now',()=>now)
  await using x=await pair()
  const cmd={...permit,attempt:attempt()}
  for(const bad of [{id:'bad',issuedAt:now},{id:randomUUID(),issuedAt:-1},{...cmd.attempt,extra:true}])
    assert(!peerAction.safeParse({...cmd,attempt:bad}).success)
  await assert.rejects(x.b({...cmd,attempt:{...cmd.attempt,issuedAt:now+60_001}}),{statusCode:409})
  await x.b(cmd)
  await x.b({op:'revoke'})
  now+=24*60*60_000
  await x.tick()
  assert(!(await x.read()).includes(cmd.attempt.id))
  await assert.rejects(x.b(cmd),{statusCode:409})
  assert(!(await x.b()).permit)
  assert((await x.b(permit)).permit)
})

test('保护记录满额时拒绝已移出的旧操作，迟到的记录先到期也不能让旧操作再次生效',t=>{
  let now=Date.now()
  t.mock.method(Date,'now',()=>now)
  const device:Parameters<typeof checkSubmission>[0]={}
  const original={...grant,attempt:attempt()}
  function accept(cmd:typeof original){
    const entry=checkSubmission(device,1,cmd)
    assert(entry&&entry!=='replayed')
    recordSubmission(device,entry)
  }
  accept(original)
  const later=Array.from({length:200},()=>({...grant,attempt:{id:randomUUID(),issuedAt:now-1000}}))
  for(const cmd of later)accept(cmd)
  assert.equal(device.submissions?.entries.length,200)
  assert.throws(()=>checkSubmission(device,1,original),{statusCode:409})
  assert.equal(checkSubmission(device,1,later[0]),'replayed')
  now+=24*60*60_000-500
  assert(expireSubmissions(device))
  assert.throws(()=>checkSubmission(device,1,original),{statusCode:409})
  now+=500
  assert(expireSubmissions(device))
  assert.equal(device.submissions,undefined)
  accept({...grant,attempt:attempt()})
})

test('超过八小时才首次送达的授权已失效，已消耗的旧授权只能查询',async t=>{
  let now=Date.now()
  t.mock.method(Date,'now',()=>now)
  await using x=await pair()
  const original={...permit,attempt:attempt()}
  const delayed={...grant,attempt:attempt()}
  await x.b(original)
  await x.b({op:'revoke'})
  now+=8*60*60_000
  assert.equal((await x.b(original)).replayed,true)
  await assert.rejects(x.b(delayed),{statusCode:409})
  assert(!(await x.b()).delegate)
})

test('延迟送达的授权只用原有剩余时间，不能从收到请求时再延长八小时',async t=>{
  let now=Date.now()
  t.mock.method(Date,'now',()=>now)
  for(const settings of [grant,permit]){
    await using x=await pair()
    const cmd={...settings,attempt:attempt()}
    now+=7*60*60_000
    const board=await x.b(cmd)
    const applied=board.delegate??board.permit as {expires:number}
    assert.equal(applied.expires,cmd.attempt.issuedAt+8*60*60_000)
    now+=60*60_000
    await x.a(request())
    await x.tick()
    await x.finish()
    assert.equal(x.calls.length,0)
    assert.deepEqual(x.replies,[])
  }
})

test('首次提交在受理前断网不会占用操作号，恢复后仍可原号申请一次',async()=>{
  await using x=await pair()
  const cmd={...grant,attempt:attempt()}
  await x.disconnect()
  await assert.rejects(x.b(cmd),{statusCode:422})
  assert(!(await x.read()).includes(cmd.attempt.id))
  await x.restart()
  await x.reconnect()
  const original=await x.b(cmd)
  assert(original.delegate)
  assert(!original.replayed)
  assert.equal((await x.b(cmd)).replayed,true)
})
