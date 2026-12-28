import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import test from 'node:test'
import {setTimeout as wait} from 'node:timers/promises'
import {pair,request,question,result,grant} from './fixtures/peer-recovery.ts'

test('调查完成时中继断线，两端重启后只核对原工单，确认前不显示或回传暂存内容',async()=>{
  for(const mode of ['review','receipt'] as const){
    await using x=await pair()
    const {id}=await x.begin(mode)
    await x.disconnect()
    const hidden=await x.finish()
    assert.equal(hidden.offline,true)
    assert.equal(hidden.work?.[0]?.status,'confirming')
    assert.doesNotMatch(JSON.stringify(hidden),/联调|草稿|本机分析|本地依据|任务2项/)
    assert.deepEqual(await x.tasks(),{offline:true,items:[]})
    await x.restart()
    assert.equal((await x.b()).work?.[0]?.status,'confirming')
    await x.reconnect()
    const next=request()
    await x.a(next)
    const before=await x.read()
    const status=(await x.tasks()).items.find(t=>t.id==='peer:'+id)
    assert.equal(status?.state,'waiting')
    assert.match(status.detail,/核对工单/)
    assert.equal(await x.read(),before)
    assert.deepEqual(x.replies,[])
    await Promise.all([x.tick(),x.tick(),x.tick()])
    const recovered=await x.b()
    const work=recovered.work?.[0]
    assert.equal(work?.id,id)
    assert.equal(work.status,mode==='review'?'ready':'sent')
    assert.equal(work.draft,result.draft)
    assert.equal(work.findings,result.findings)
    assert.deepEqual(work.refs,result.refs)
    assert.deepEqual(x.calls,[{question,source:'runtime',answer:undefined}])
    assert.deepEqual(x.replies,mode==='review'?[]:[{id,answer:result.receipt}])
    const mailbox=await x.a()
    assert.equal(mailbox.tickets.find(t=>t.id===next.id)?.status,'pending')
    assert.equal(mailbox.tickets.find(t=>t.id===id)?.answer,mode==='review'?undefined:result.receipt)
    assert.doesNotMatch(JSON.stringify(mailbox),/草稿|本机分析|本地依据/)
  }
})

test('断线期间撤回、撤销、取消、身份变更、停用成员或超时，重连后立即销毁暂存结果',async t=>{
  let delta=0
  const now=Date.now
  t.mock.method(Date,'now',()=>now()+delta)
  for(const reason of ['withdraw','undelegate','discard','switch','retire','expire'] as const){
    await using x=await pair()
    const {id,grant}=await x.begin()
    await x.disconnect()
    assert.equal((await x.finish()).work?.[0]?.status,'confirming')
    if(reason==='discard')await x.b({op:'discard',id})
    if(reason==='undelegate')await x.b({op:'undelegate',id:grant})
    if(reason==='switch')x.faults.revision++
    if(reason==='expire')delta+=8*60*60_000
    await x.restart()
    await x.reconnect()
    if(reason==='withdraw')await x.a({op:'cancel',id})
    if(reason==='retire')x.revoke()
    else await x.a(request())
    await x.tick()
    if(reason!=='switch')assert(!(await x.b()).work?.length,reason)
    assert.doesNotMatch(await x.read(),/草稿|本机分析|本地依据|任务2项|confirming/,reason)
    assert.deepEqual(x.replies,[],reason)
    assert.equal(x.calls.length,1,reason)
    assert(!(await x.a()).tickets.some(t=>t.answer),reason)
  }
})

test('回执请求未送达、已送达但响应丢失、成功响应格式错误，均按工单和原统计核对，重启不重做调查',async()=>{
  for(const fault of ['not-received','lost','invalid','accepted'] as const){
    await using x=await pair()
    const {id}=await x.begin()
    x.faults.reply=fault
    const first=await x.finish()
    assert.equal(first.work?.[0].status,fault==='lost'?'sent':'sending',fault)
    const next=request()
    await x.a(next)
    await x.restart()
    await Promise.all([x.tick(),x.tick()])
    assert.equal((await x.b()).work?.[0].status,'sent')
    assert.equal(x.calls.length,1)
    const reply={id,answer:result.receipt}
    assert.deepEqual(x.replies,fault==='lost'?[reply]:[reply,reply])
    const mailbox=await x.a()
    assert.equal(mailbox.tickets.find(t=>t.id===id)?.answer,result.receipt)
    assert.equal(mailbox.tickets.find(t=>t.id===next.id)?.status,'pending')
  }
})

test('同步途中切换身份，旧页面不能获取工单、调查结果或自动答复授权',async()=>{
  await using x=await pair()
  await x.begin('review')
  assert.equal((await x.finish()).work?.[0].status,'ready')
  await x.b({op:'permit',from:'alice',question,answer:'确认联调'})
  x.faults.sync=res=>{x.faults.revision++;return res}
  await assert.rejects(x.b(),/身份已更新/)
  await x.tick()
  assert.doesNotMatch(await x.read(),/草稿|本机分析|本地依据|确认联调/)
})

test('网络恢复时重复编号、问题被替换或授权在同步中失效，都不能释放旧调查结果',async()=>{
  for(const change of ['ambiguous','question','revision'] as const){
    await using x=await pair()
    await x.begin()
    await x.disconnect()
    await x.finish()
    await x.reconnect()
    x.faults.sync=async res=>{
      const data=await res.json()
      if(change==='revision')x.faults.revision++
      if(change==='ambiguous')data.tickets.push({...data.tickets[0],status:'cancelled',question:''})
      if(change==='question')data.tickets[0].question='改过的任务'
      return Response.json(data)
    }
    if(change==='ambiguous'){
      const hidden=await x.b()
      assert.equal(hidden.offline,true)
      assert.doesNotMatch(JSON.stringify(hidden),/联调|草稿|本机分析|本地依据|任务2项/)
      await assert.rejects(x.tick())
      await x.b({op:'discard',id:hidden.work![0].id})
    }else await x.tick()
    assert.doesNotMatch(await x.read(),/草稿|本机分析|本地依据|任务2项|confirming/,change)
    assert.deepEqual(x.replies,[],change)
    assert.equal(x.calls.length,1,change)
  }
})

test('同一岗位的新会话版本无法继承已失效的固定答复授权',async()=>{
  await using x=await pair()
  await x.b({op:'permit',from:'alice',question,answer:'只在旧身份授权'})
  x.faults.revision++
  assert.equal((await x.current()).permit,undefined)
  assert.doesNotMatch(await x.read(),/只在旧身份授权/)
})

test('固定答复未收到有效回执时，已绑定的授权重启后也只能给原工单重发',async()=>{
  await using x=await pair()
  const answer='确认联调'
  await x.b({op:'permit',from:'alice',question,answer})
  await wait(3)
  const first=request(),second=request()
  await x.a(first)
  x.faults.reply='invalid'
  await assert.rejects(x.tick())
  await x.a(second)
  await x.restart()
  await x.tick()
  assert.deepEqual(x.replies,[{id:first.id,answer},{id:first.id,answer}])
  assert.equal((await x.b()).permit,undefined)
  const mailbox=await x.a()
  assert.equal(mailbox.tickets.find(t=>t.id===first.id)?.answer,answer)
  assert.equal(mailbox.tickets.find(t=>t.id===second.id)?.status,'pending')
})

test('中继限流仍可取消待核对任务，解除限流后不会再投递',async()=>{
  await using x=await pair()
  const {id}=await x.begin()
  x.faults.sync=async res=>{await res.body?.cancel();return new Response(null,{status:429})}
  const hidden=await x.finish()
  assert.equal(hidden.offline,true)
  assert.equal(hidden.work?.[0]?.status,'confirming')
  assert.equal((await x.b({op:'discard',id})).work?.length,0)
  x.faults.sync=undefined
  await x.tick()
  assert.deepEqual(x.replies,[])
})

test('同一毫秒内授权前旧信不处理，授权后的多条来信只按中继实际接收顺序领取第一条',async t=>{
  let now=Date.now()
  t.mock.method(Date,'now',()=>now)
  for(const op of ['delegate','permit'] as const){
    for(const sameMillisecond of [false,true])await t.test(op+(sameMillisecond?' 授权同毫秒':' 授权下一毫秒'),async()=>{
      await using x=await pair()
      const earlier=request()
      const first={...request(),id:'ffffffff-ffff-4fff-bfff-ffffffffffff'}
      const second={...request(),id:'00000000-0000-4000-8000-000000000000'}
      await x.a(earlier)
      await x.b(op==='delegate'?grant:{op,from:'alice',question,answer:result.receipt})
      await x.restart()
      if(!sameMillisecond)now++
      await x.a(first)
      await x.a(second)
      await x.a(first)
      await x.tick()
      await x.finish()
      await x.tick()
      assert.deepEqual(x.replies,[{id:first.id,answer:result.receipt}],op)
      assert.equal(x.calls.length,op==='delegate'?1:0)
      assert.equal((await x.a()).tickets.filter(t=>t.status==='pending').length,2)
    })
  }
})

test('约定问题已由本人先答复时，第二封相同来信不能接管自动答复权限',async()=>{
  await using x=await pair()
  await x.b({op:'permit',from:'alice',question,answer:'已授权的固定回复'})
  await wait(3)
  const first=request(),second=request()
  await x.a(first)
  await x.b({op:'reply',id:first.id,answer:'本人改写答复'})
  await x.a(second)
  await x.tick()
  assert.deepEqual(x.replies,[{id:first.id,answer:'本人改写答复'}])
  assert.equal((await x.b()).permit,undefined)
  assert.equal((await x.a()).tickets.find(t=>t.id===second.id)?.status,'pending')
})

test('工单状态与答复矛盾时，不触发统计外发或释放本机内容',async()=>{
  await using x=await pair()
  await x.begin()
  x.faults.sync=async res=>{
    const data=await res.json()
    data.tickets[0].answer='另一份答复'
    return Response.json(data)
  }
  const hidden=await x.finish()
  assert.deepEqual(x.replies,[])
  assert.equal(hidden.offline,true)
  assert.doesNotMatch(JSON.stringify(hidden),/草稿|本机分析|本地依据|任务2项|另一份答复/)
})

test('发件方离线复核结果仅能用于原答复，恢复时原答复已变化则不释放也不重新调用',async()=>{
  for(const changed of [false,true]){
    await using x=await pair()
    const id=randomUUID(),answer='接口仍需核对'
    await x.b({op:'ask',to:'alice',id,question})
    await x.b({op:'investigate',source:'question',id})
    await x.a({op:'reply',id,answer})
    await x.tick()
    assert.deepEqual(x.calls,[{source:'question',question,answer}])
    await x.disconnect()
    assert.equal((await x.finish()).work?.[0]?.status,'confirming')
    await x.restart()
    await x.reconnect()
    if(changed)x.faults.sync=async res=>{
      const data=await res.json()
      data.tickets[0].answer='已改成其他答复'
      return Response.json(data)
    }
    await x.tick()
    const local=await x.b()
    if(changed){
      assert(!local.work?.length)
      assert.doesNotMatch(await x.read(),/草稿|本机分析|本地依据/)
    }else{
      assert.equal(local.work?.[0].status,'ready')
      assert.equal(local.work[0].findings,result.findings)
    }
    assert.equal(x.calls.length,1)
    assert.deepEqual(x.replies,[])
  }
})

test('客户端进程突然退出，重启后只恢复已有结果和未送达的统计，不重做运行中的调查',async t=>{
  for(const point of ['running','confirming','sending','committed'])await t.test(point,async()=>{
    await using x=await pair()
    await x.b(grant)
    const first=request()
    await x.a(first)
    await x.interrupt(point)
    const stored=JSON.parse(await x.read())
    assert.equal(stored.work[0].status,point==='committed'?'sending':point)
    assert.equal((await x.a()).tickets[0].status,point==='committed'?'answered':'pending')
    await x.tick()
    await x.tick()
    const work=(await x.b()).work?.[0]
    assert.equal(work?.status,point==='running'?'failed':'sent')
    if(point==='running')assert.match(work.error!,/中断/)
    else assert.equal(work.findings,'本机分析')
    assert.equal(x.calls.length,0)
    assert.deepEqual(x.replies,['running','committed'].includes(point)?[]:[{id:first.id,answer:result.receipt}])
    assert.equal((await x.a()).tickets[0].answer,point==='running'?undefined:result.receipt)
  })
})

test('固定答复正在断网退避时，独立调查的保留期限仍在本机生效',async t=>{
  let now=Date.now()
  t.mock.method(Date,'now',()=>now)
  await using x=await pair()
  await x.begin('review')
  now+=60*60_000
  await x.b({op:'permit',from:'alice',question,answer:'另一次答复'})
  await x.disconnect()
  assert.equal((await x.finish()).work?.[0]?.status,'confirming')
  now+=7*60*60_000
  await assert.rejects(x.tick())
  const saved=await x.read()
  assert.match(saved,/另一次答复/)
  assert.doesNotMatch(saved,/草稿|本机分析|本地依据|任务2项|confirming/)
})

test('关闭网页后，已完成调查也会核对撤回，清除本地副本且不反复轮询',async t=>{
  let now=Date.now()
  t.mock.method(Date,'now',()=>now)
  await using x=await pair()
  const {id}=await x.begin('review')
  assert.equal((await x.finish()).work?.[0]?.status,'ready')
  let polls=0
  x.faults.sync=res=>{polls++;return res}
  await x.a({op:'cancel',id})
  await x.tick()
  await x.tick()
  assert.equal(polls,0)
  now+=60_000
  await x.tick()
  assert.equal(polls,1)
  assert.doesNotMatch(await x.read(),/草稿|本机分析|本地依据|任务2项/)
  await x.tick()
  assert.equal(polls,1)
})

test('中继标为已撤回时只保留撤回标记，残留的问答内容不得返回页面或触发离线重试',async()=>{
  await using x=await pair()
  await x.begin()
  x.faults.sync=async res=>{
    const data=await res.json()
    Object.assign(data.tickets[0],{status:'cancelled',answer:'残留答复'})
    return Response.json(data)
  }
  const board=await x.finish()
  assert.equal(board.tickets[0]?.status,'cancelled')
  assert.doesNotMatch(JSON.stringify(board),/残留答复|联调进度|草稿|本机分析|本地依据|任务2项/)
  assert.doesNotMatch(await x.read(),/草稿|本机分析|本地依据|任务2项|confirming/)
  assert.deepEqual(x.replies,[])
})

test('固定答复尚未绑定前，先撤回再重投的同文来信不能继承授权，授权前撤回的旧信除外',async t=>{
  const now=Date.now()
  t.mock.method(Date,'now',()=>now)
  for(const old of [true,false]){
    await using x=await pair()
    const first=request(),second=request()
    const enable=()=>x.b({op:'permit',from:'alice',question,answer:'仅一次的固定答复'})
    if(!old)await enable()
    await x.a(first)
    await x.a({op:'cancel',id:first.id})
    if(old)await enable()
    await x.a(second)
    await x.restart()
    await x.tick()
    assert.deepEqual(x.replies,old?[{id:second.id,answer:'仅一次的固定答复'}]:[])
    assert.equal((await x.b()).permit,undefined)
  }
})
