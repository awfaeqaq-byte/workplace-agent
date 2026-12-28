import assert from 'node:assert/strict'
import {test} from 'node:test'
import {randomUUID} from 'node:crypto'
import {restartWithBusyPort} from './fixtures/runtime-port-recovery.mjs'
import {mkdtempDisposable,access,writeFile,readFile,unlink} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as wait} from 'node:timers/promises'
import pg from 'pg'

test('工作区所有权贯穿启动、数据库连接丢失和停机清理',async t=>{
  await using root=await mkdtempDisposable(join(tmpdir(),'nx-ownership-'))
  process.env.NEXUS_DATA_DIR=root.path
  const {openCluster,localRoot,connection}=await import('../server/postgres.ts')
  assert.equal(root.path,localRoot)
  const pid=join(root.path,'pgdata/postmaster.pid')
  const lock=async(db:Awaited<ReturnType<typeof openCluster>>)=>{
    assert.ok(!db.reused)
    const {rows}=await db.pool.query("SELECT pid FROM pg_locks WHERE locktype='advisory' AND granted AND classid=0 AND objid=692014")
    assert.equal(rows.length,1)
    await db.pool.query('SELECT pg_terminate_backend($1)',[rows[0].pid])
    await wait(60)
  }
  await t.test('丢失数据库租约后，另一份服务在前任收尾前不能启动',async()=>{
    const db=await openCluster()
    let other:typeof db|undefined
    try{
      await lock(db)
      await assert.rejects(async()=>{other=await openCluster()},/另一个 Nexus/)
      assert.ok(db.lost.aborted)
    }finally{
      if(other)await other.stop()
      await db.stop().catch(e=>{if(!other)throw e})
    }
    await assert.rejects(access(pid),{code:'ENOENT'})
  })
  await t.test('若旧版进程已持有丢失的数据库锁，原进程不能停止对方的数据库',async()=>{
    const db=await openCluster()
    const replacement=new pg.Client(db.config)
    replacement.on('error',()=>{})
    await replacement.connect()
    try{
      await lock(db)
      const {rows:[held]}=await replacement.query('SELECT pg_try_advisory_lock(692014) AS ok')
      assert.ok(held.ok)
      await db.stop()
      assert.equal((await replacement.query('SELECT 1')).rowCount,1)
    }finally{
      await replacement.end().catch(()=>{})
      await db.stop()
      const cleanup=await openCluster()
      await cleanup.stop()
    }
  })
  await t.test('关停期间持锁直到清理完毕，稍后可重新打开且保留实际数据',async()=>{
    const file=join(root.path,'sample'),marker=randomUUID()
    let done=0
    const db=await openCluster({onStopped:async()=>{
      await assert.rejects(access(pid),{code:'ENOENT'})
      await assert.rejects(openCluster(),/另一个 Nexus/)
      done++
    }})
    await writeFile(file,marker)
    await db.pool.query('CREATE TABLE durable AS SELECT $1::text AS value',[marker])
    await Promise.all([db.stop(),db.stop()])
    assert.equal(done,1)
    const next=await openCluster()
    try{
      assert.equal((await next.pool.query('SELECT value FROM durable')).rows[0].value,marker)
      assert.equal(await readFile(file,'utf8'),marker)
    }finally{await next.stop()}
  })
  await t.test('断电后残留已退出的数据库记录，旧端口被占也能取回原数据',async()=>{
    const db=await openCluster()
    const marker=randomUUID(),previous=db.config.port!
    let next:typeof db|undefined
    try{
      await db.pool.query('CREATE TABLE durable_recovery AS SELECT $1::text AS value',[marker])
      await restartWithBusyPort(root.path,previous,db.stop,async()=>{
        next=await openCluster()
        assert.equal(next.config.port,(await connection()).port)
        assert.equal((await next.pool.query('SELECT value FROM durable_recovery')).rows[0].value,marker)
        return next.config.port
      })
    }finally{await db.stop();await next?.stop()}
    await assert.rejects(access(pid),{code:'ENOENT'})
  })
  await t.test('无法确认数据库是否已退出时保留连接配置和原记录',async()=>{
    const db=await openCluster()
    await db.stop()
    const cfg=join(root.path,'connection.json')
    const original=await readFile(cfg)
    const damaged='unfinished status\n'
    await writeFile(pid,damaged,{flag:'wx',mode:0o600})
    let unexpected:typeof db|undefined
    try{
      await assert.rejects(async()=>{unexpected=await openCluster()},/无法确认本地数据库状态/)
      assert.deepEqual(await readFile(cfg),original)
      assert.equal(await readFile(pid,'utf8'),damaged)
    }finally{
      await unexpected?.stop()
      if(await readFile(pid,'utf8').catch(()=>'')===damaged)await unlink(pid)
    }
  })
})
