import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempDisposable} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {setTimeout as wait} from 'node:timers/promises'
import {initSchema,scoped,type Context} from '../server/store.ts'
import {initTeams} from '../server/team/session.ts'

test('团队操作等待锁与提交前都要核对实际设备期限',async t=>{
  await using data=await mkdtempDisposable(join(tmpdir(),'nx-runtime-authority-'))
  process.env.NEXUS_DATA_DIR=data.path
  const {openCluster,localRoot}=await import('../server/postgres.ts')
  assert.equal(localRoot,data.path)
  const {pool,stop}=await openCluster()
  try{
    await initSchema(pool)
    await initTeams(pool)
    const tenant=randomUUID()
    await pool.query("INSERT INTO sessions(id,actor) VALUES ($1,'team')",[tenant])
    await pool.query("INSERT INTO team_spaces(tenant,name,owner_actor) VALUES ($1,'测试','lin')",[tenant])
    const device=async():Promise<Context>=>{
      const id=randomUUID()
      const {rows:[row]}=await pool.query(`INSERT INTO team_devices(id,tenant,actor,label,secure,expires_at)
        VALUES ($1,$2,'lin','测试设备',false,clock_timestamp()+interval '550 milliseconds') RETURNING rev`,[id,tenant])
      return {tenant,actor:'lin',rev:row.rev,device:id}
    }
    await t.test('等设备行锁时自然到期的请求不能进入业务函数',async()=>{
      const s=await device()
      const lock=await pool.connect()
      let entered=false
      try{
        await lock.query('BEGIN')
        await lock.query('SELECT id FROM team_devices WHERE id=$1 FOR UPDATE',[s.device])
        const result=assert.rejects(scoped(pool,s,'test',async()=>{entered=true}),{statusCode:401})
        const end=performance.now()+1800
        while(true){
          const {rowCount}=await pool.query(`SELECT 1 FROM pg_stat_activity WHERE pid<>pg_backend_pid()
            AND query ILIKE '%FROM team_devices%' AND wait_event_type='Lock'`)
          if(rowCount)break
          assert.ok(performance.now()<end,'request must wait for the held lock')
          await wait(4)
        }
        await lock.query(`SELECT pg_sleep(GREATEST(0,extract(epoch FROM expires_at-clock_timestamp()))+.02)
          FROM team_devices WHERE id=$1`,[s.device])
        await lock.query('ROLLBACK')
        await result
        assert.equal(entered,false)
      }finally{await lock.query('ROLLBACK');lock.release()}
    })
    await t.test('操作中到期的设备拿不到内容，待提交数据回滚，不影响同岗的另一个设备',async()=>{
      const s=await device()
      let inserted=false
      await assert.rejects(scoped(pool,s,'expiry',async c=>{
        await c.query("INSERT INTO flows(tenant,scope,body) VALUES ($1,'expiry','{}')",[tenant])
        inserted=true
        await c.query('SELECT pg_sleep(0.6)')
        return 'private result'
      }),{statusCode:401})
      assert.equal(inserted,true)
      const next=await device()
      const records=await scoped(pool,next,'expiry',async c=>c.query('SELECT 1 FROM flows'))
      assert.equal(records.rowCount,0)
    })
  }finally{await stop()}
})
