import assert from 'node:assert/strict'
import test from 'node:test'
import {setTimeout as delay} from 'node:timers/promises'
import type {RuntimeItem} from '../shared/runtime-overview.ts'
import type {NoticeView} from '../shared/notices.ts'
import type {Snapshot} from '../shared/today.ts'
import type {RuntimeReport} from '../shared/runtime-health.ts'
import {setup,until} from './fixtures/bridge-recovery.ts'

test('企业回执 · 临时工作区与回环工单服务',{timeout:65_000},async t=>{
  const {vendor,restart,login,pool}=await setup(t)
  await t.test('明确指定的配置不可用应提示处理，并可在修复后恢复',async()=>{
    const user=await login()
    const configured=process.env.NEXUS_BRIDGE_CONFIG!
    const report=async():Promise<RuntimeReport>=>(await user.call('runtime/tasks')).runtime
    process.env.NEXUS_BRIDGE_CONFIG=configured+'.missing'
    try{
      await restart()
      const info=await report()
      assert.equal(info.state,'degraded')
      assert.deepEqual(info.checks.find(c=>c.id==='bridge'),{id:'bridge',state:'unavailable'})
      assert.doesNotMatch(JSON.stringify(info),/bridge.json|.missing|NEXUS_BRIDGE|token|127\.0\.0\.1/)
      const health=await user.call('health')
      assert.equal(health.runtime,'degraded')
      assert.ok(!health.checks)
    }finally{
      process.env.NEXUS_BRIDGE_CONFIG=configured
      await restart()
    }
    await until(async()=>(await report()).checks.some(c=>c.id==='bridge'&&c.state==='ok'))
    assert.deepEqual(vendor.calls,[])
  })

  await t.test('提交已受理且未办结时，进度须区分已安排核对、暂停和需本人重新授权',async()=>{
    const user=await login()
    await user.start()
    const ticket=await user.submit('DUE',{post:'pending'})
    const summary=async():Promise<RuntimeItem>=>(await user.call('runtime/tasks')).items
      .find((r:RuntimeItem)=>r.id==='action:'+ticket.id)
    const expected=async(blocked:boolean)=>{
      const item=await summary()
      const today:Snapshot=await user.call('today')
      const messages:NoticeView=await user.call('chat/notices')
      const column=blocked?today.focus:today.waiting
      const opposite=blocked?today.waiting:today.focus
      assert.equal(column.find(it=>it.id===ticket.id)?.reason,item.detail)
      assert.ok(!opposite.some(it=>it.id===ticket.id))
      const note=messages.items.find(it=>it.href===item.href)
      assert.equal(note?.detail,blocked?item.detail:undefined)
      assert.doesNotMatch(JSON.stringify([column,opposite,messages]),/核对本次工单进度|DUE|127\.0\.0\.1|token/)
      return note
    }
    const waiting=await summary()
    assert.equal(waiting.state,'waiting')
    assert.ok(waiting.nextAt&&waiting.nextAt>Date.now()+60_000)
    assert.doesNotMatch(JSON.stringify(waiting),/NEXUS|token|DUE|127\.0\.0\.1/)
    await expected(false)
    await user.control('pause')
    const paused=await summary()
    assert.equal(paused.state,'review')
    assert.match(paused.detail,/暂停/)
    assert.equal(paused.nextAt,undefined)
    await expected(true)
    await user.control('resume')
    assert.ok((await summary()).nextAt)
    await expected(false)
    await pool.query('UPDATE bridge_out SET check_rev=NULL,check_device=NULL,next_at=NULL,rev=rev+1 WHERE id=$1',[ticket.id])
    const manual=await summary()
    assert.equal(manual.state,'review')
    assert.match(manual.detail,/按原号/)
    assert.equal(manual.nextAt,undefined)
    const note=await expected(true)
    assert.ok(note&&!note.read)
    await user.call('chat/notices',{op:'read',id:note.id})
    await pool.query("UPDATE bridge_out SET rev=rev+1,updated=clock_timestamp() WHERE id=$1",[ticket.id])
    assert.equal((await expected(true))?.read,true)
    assert.deepEqual(vendor.methods(ticket),['POST'])
    const checked=await user.send('check',await user.read(ticket))
    assert.equal(checked.status,'confirmed')
    const today:Snapshot=await user.call('today')
    assert.ok(![...today.focus,...today.waiting].some(row=>row.id===ticket.id))
    assert.ok(today.history.some(row=>row.id===ticket.id))
    assert.equal(((await user.call('chat/notices')) as NoticeView).items.find(it=>it.href===manual.href),undefined)
    assert.deepEqual(vendor.methods(ticket),['POST','GET'])
  })

  await t.test('积压和慢响应的岗位不能阻塞另一工作区，汇报真实核查状态',async()=>{
    const busy=await login(),other=await login()
    await busy.start()
    await other.start()
    const gate=Promise.withResolvers<void>()
    const head=await busy.submit('FIRST',{post:'pending',holdGet:gate.promise})
    const next=await busy.submit('SECOND',{post:'pending'})
    for(let i=0;i<12;i++)await busy.submit('QUEUE-'+i,{post:'pending'})
    const quiet=await other.submit('QUIET',{post:'pending'})
    const before=vendor.calls.filter(it=>it.method==='POST').length
    await restart()
    try{
      await until(()=>vendor.methods(head).includes('GET'))
      const untilAt=performance.now()+1000
      while(!vendor.methods(quiet).includes('GET')&&performance.now()<untilAt)await delay(25)
      assert.deepEqual(vendor.methods(quiet),['POST','GET'])
      assert.deepEqual(vendor.methods(next),['POST'],'同一工作区岗位内保持先后次序')
      await until(async()=>(await other.read(quiet)).status==='confirmed')
      const runtime:RuntimeReport=(await other.call('runtime/tasks')).runtime
      assert.deepEqual(runtime.checks.find(r=>r.id==='bridge'),{id:'bridge',state:'ok'})
      assert.doesNotMatch(JSON.stringify(runtime),/FIRST|QUIET|127\.0\.0\.1|QUEUE-/)
    }finally{gate.resolve()}
    await until(async()=>(await busy.read(next)).status==='confirmed')
    assert.deepEqual(vendor.methods(head),['POST','GET'])
    assert.equal(vendor.calls.filter(it=>it.method==='POST').length,before)
  })
})
