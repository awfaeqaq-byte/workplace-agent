import assert from 'node:assert/strict'
import test from 'node:test'
import {setup,until} from './fixtures/bridge-recovery.ts'

test('企业回执 · 中断后台核对后只按原号恢复',{timeout:45000},async t=>{
  const {pool,login,restart,vendor}=await setup(t)
  const {readConfig}=await import('../server/bridge/connector.ts')
  const {recover}=await import('../server/bridge/outbox.ts')
  const service=await readConfig()
  assert.ok(service)
  const user=await login()
  await user.start()

  await t.test('等审计锁时关停，锁释放后不再发起查询',async()=>{
    const item=await user.submit('WAITING',{post:'pending'})
    const blocker=await pool.connect()
    let close:ReturnType<typeof recover>|undefined
    try{
      await blocker.query('BEGIN')
      await blocker.query('LOCK TABLE bridge_audit IN SHARE MODE')
      close=recover(pool,service)
      await until(async()=>!!(await pool.query(`SELECT 1 FROM pg_stat_activity
        WHERE wait_event_type='Lock' AND query LIKE 'INSERT INTO bridge_audit%'`)).rowCount)
    }finally{
      const stopped=close?.()
      await blocker.query('ROLLBACK')
      blocker.release()
      await stopped
    }
    assert.deepEqual(vendor.methods(item),['POST'])
    const pending=await user.read(item)
    assert.deepEqual([pending.status,pending.receipt,pending.autoCheck],['pending',item.receipt,true])
    await restart()
    await until(async()=>(await user.read(item)).status==='confirmed')
    assert.deepEqual(vendor.methods(item),['POST','GET'])
  })

  await t.test('关停取消等待中的查询，保留受理凭证，恢复时重新查原号',async()=>{
    const gate=Promise.withResolvers<void>()
    const item=await user.submit('READING',{post:'pending',holdGet:gate.promise})
    const close=recover(pool,service)
    try{
      await until(()=>vendor.methods(item).includes('GET'))
      const stopped=close()
      gate.resolve()
      await stopped
    }finally{gate.resolve();await close()}
    const pending=await user.read(item)
    assert.deepEqual([pending.status,pending.receipt,pending.autoCheck],['pending',item.receipt,true])
    assert.match(pending.note,/中断/)
    await restart()
    await until(async()=>(await user.read(item)).status==='confirmed')
    assert.deepEqual(vendor.methods(item),['POST','GET','GET'])
  })
})
