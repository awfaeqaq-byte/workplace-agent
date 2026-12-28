import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempDisposable} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {setTimeout as wait} from 'node:timers/promises'
import {pickDue} from '../server/runtime/dispatch.ts'
import {initSchema,scoped,tx} from '../server/store.ts'
import {claimLive,initLiveStore} from '../server/live/store.ts'
import {claimOne} from '../server/kernel/runtime.ts'
import {initStudio} from '../server/kernel/store.ts'

test('重启或并行领取时，多个岗位公平分配已到期工作',async t=>{
  await using temp=await mkdtempDisposable(join(tmpdir(),'nx-runtime-turns-'))
  process.env.NEXUS_DATA_DIR=temp.path
  const {openCluster,localRoot}=await import('../server/postgres.ts')
  assert.equal(localRoot,temp.path)
  let db=await openCluster()
  const tenant=randomUUID(),other=randomUUID()
  const labels=new Map<string,string>()
  const reset=async()=>{
    await db.pool.query('DELETE FROM sessions')
    await db.pool.query("INSERT INTO sessions(id,actor) VALUES ($1,'lin'),($2,'lin')",[tenant,other])
    labels.clear()
  }
  const add=async (label:string,age:number)=>{
    const id=randomUUID(),who=label.startsWith('C')?other:tenant,actor=label.startsWith('B')?'legal':'lin'
    const at=new Date(Date.now()-age*1000)
    const job={id,rev:1,status:'queued',goal:'核对交付',query:'',notes:'不应写入调度状态',urls:[],runs:[],createdAt:at,everyMinutes:60}
    await db.pool.query('INSERT INTO live_jobs(id,tenant,scope,ready_at,body) VALUES($1,$2,$3,$4,$5)',
      [id,who,'live-'+actor,at,job])
    await db.pool.query(`INSERT INTO studio_runs(id,tenant,scope,key,digest,identity,body,input,due)
      VALUES($1,$2,$3,$4,'digest',$5,$6,$7,$8)`,[id,who,'studio-'+actor,randomUUID(),{tenant:who,actor,rev:1},
      {id,rev:1,status:'queued',started:at,updated:at,trace:[]},
      {mode:'agent',model:'rules',goal:'合计数量',source:{kind:'note',text:'数量\\n3'}},at])
    labels.set(id,label)
    return id
  }
  const take=async(lane:'live'|'studio')=>{
    const id=lane==='live'?(await claimLive(db.pool,30000))?.job.id:(await claimOne(db.pool))?.id
    return id&&labels.get(id)
  }
  try{
    for(const init of [initSchema,initLiveStore,initStudio])await init(db.pool)
    for(const lane of ['live','studio'] as const){
      await t.test(lane+' · 同岗有序，工作区和岗位都轮到，单岗仍能占用空位',async()=>{
        await reset()
        for(const [name,at] of [['A1',90],['A2',80],['A3',70],['B1',60],['B2',50],['C1',40],['A4',-300]] as const)await add(name,at)
        const order=[]
        for(let i=0;i<7;i++)order.push(await take(lane))
        assert.deepEqual(order,['A1','B1','C1','A2','B2','A3',undefined])
      })
      await t.test(lane+' · 两个执行器并发领取，不能同时吃掉同岗两件旧任务',async()=>{
        await reset()
        await add('A1',90);await add('A2',60);await add('B1',30)
        const got=await Promise.all([take(lane),take(lane)])
        assert.deepEqual(got.sort(),['A1','B1'])
        assert.equal(await take(lane),'A2')
      })
      await t.test(lane+' · 同岗位仍可用两个并发位置，已锁的第一项不会堵住其他岗位',async()=>{
        await reset()
        const first=await add('A1',90)
        await add('B1',20)
        await tx(db.pool,async c=>{
          await c.query('SELECT 1 FROM '+(lane==='live'?'live_jobs':'studio_runs')+' WHERE id=$1 FOR UPDATE',[first])
          const next=await Promise.race([take(lane),wait(1500,'blocked',{ref:false})])
          assert.equal(next,'B1')
        })
        await add('A2',10)
        assert.equal(await take(lane),'A1')
        assert.equal(await take(lane),'A2')
      })
    }
    await t.test('未提交不扣轮次，普通岗位无权读取调度表，删除工作区一并清除',async()=>{
      await reset()
      await add('A1',90);await add('B1',75)
      await assert.rejects(tx(db.pool,async c=>{
        assert.ok(await pickDue(c,'live'))
        throw Error('no lease')
      }),/no lease/)
      assert.equal((await db.pool.query('SELECT * FROM runtime_dispatch')).rows.length,0)
      assert.equal(await take('live'),'A1')
      const {rows}=await db.pool.query('SELECT * FROM runtime_dispatch')
      assert.deepEqual(Object.keys(rows[0]).sort(),['scope','served_at','tenant'])
      await assert.rejects(scoped(db.pool,{tenant,actor:'lin',rev:1},'live-lin',
        c=>c.query('SELECT * FROM runtime_dispatch')),{code:'42501'})
      await reset()
      assert.equal((await db.pool.query('SELECT * FROM runtime_dispatch')).rowCount,0)
    })
    await t.test('新任务不能凭刚加入的身份越过更早已经等待一轮的职责',async()=>{
      await reset()
      await add('A1',90);await add('A2',70)
      assert.equal(await take('live'),'A1')
      await wait(15)
      await add('B1',0)
      assert.equal(await take('live'),'A2')
      assert.equal(await take('live'),'B1')
    })
    await t.test('领取顺序在本机服务重启后保留，两种任务独立轮转',async()=>{
      await reset()
      await add('A1',90);await add('A2',70);await add('B1',50)
      assert.equal(await take('live'),'A1')
      await db.stop()
      db=await openCluster()
      await initSchema(db.pool)
      assert.equal(await take('studio'),'A1')
      assert.equal(await take('live'),'B1')
      assert.equal(await take('studio'),'B1')
    })
  }finally{await db.stop()}
})
