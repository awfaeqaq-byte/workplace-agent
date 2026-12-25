// A delete and immediate recreation must never be mistaken for a normal edit.
import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempDisposable} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {initSchema,type Context} from '../server/store.ts'
import {initWorkFiles,WorkFiles} from '../server/agent/files.ts'

test('工作区移除文件同步撤销持续复算，跨岗和跨企业不受影响，写入失败完整回滚',async()=>{
  await using temp=await mkdtempDisposable(join(tmpdir(),'nexus-computer-watch-'))
  process.env.NEXUS_DATA_DIR=temp.path
  process.env.NEXUS_DISABLE_LOCAL_MODEL='1'
  process.env.NEXUS_LIVE_MODEL='0'
  const {openCluster,localRoot}=await import('../server/postgres.ts')
  const {initStudio}=await import('../server/kernel/store.ts')
  assert.equal(localRoot,temp.path)
  const db=await openCluster()
  try{
    const {pool}=db
    await initSchema(pool)
    await initWorkFiles(pool)
    const user:Context={tenant:randomUUID(),actor:'director',rev:1}
    const other={...user,tenant:randomUUID()}
    await pool.query('INSERT INTO sessions(id) VALUES ($1),($2)',[user.tenant,other.tenant])
    const files=new WorkFiles(pool,user)
    const name='装配.CSV'
    const data=Buffer.from('班组,工时\n甲,23')
    const [old]=await files.put(name,data)
    assert.deepEqual(await files.remove(name,old.version),[],'works even when Studio has not been initialized')
    await initStudio(pool)
    const [initial]=await files.put(name,data)
    const [{version}]=await files.update(name,initial.version,Buffer.from('班组,工时\n甲,43'))
    const insert=async(tenant=user.tenant,scope='studio-director',file=name)=>{
      const id=randomUUID()
      await pool.query(`INSERT INTO studio_watches (id,tenant,scope,identity,body,request,digest,version,lease,next_at)
        VALUES ($1,$2,$3,$4,$5,$6,'digest',$7,$8,clock_timestamp()+interval '1 hour')`,
        [id,tenant,scope,{tenant,actor:scope.slice(7),rev:1},
          {name:file,status:'running',next:new Date().toISOString(),rev:4,checked:1,output:'private',unread:false},
          randomUUID(),initial.version,randomUUID()])
      return id
    }
    const read=async(id:string)=>(await pool.query('SELECT * FROM studio_watches WHERE id=$1',[id])).rows[0]
    const mine=await insert()
    const second=await insert()
    const notMine=[await insert(user.tenant,'studio-legal'),await insert(other.tenant),await insert(user.tenant,'studio-director','其他.csv')]
    await assert.rejects(files.remove(name,initial.version),/文件版本/)
    assert.equal((await read(mine)).body.rev,4)
    // Force only the dependent update to fail. The file must remain readable.
    await pool.query("ALTER TABLE studio_watches ADD CONSTRAINT reject_pause CHECK (body->>'status'<>'paused')")
    await assert.rejects(files.remove(name,version),/reject_pause/)
    assert.equal((await files.list())[0].version,version)
    assert.equal((await read(mine)).body.rev,4)
    await pool.query('ALTER TABLE studio_watches DROP CONSTRAINT reject_pause')
    assert.deepEqual(await files.remove(name.toLowerCase(),version),[])
    const [fresh]=await files.put(name,data)
    assert.notEqual(fresh.version,version)
    for(const id of [mine,second]){
      const w=await read(id)
      assert.equal(w.next_at,null)
      assert.equal(w.lease,null)
      assert.equal(w.body.status,'paused')
      assert.equal(w.body.unread,true)
      assert.equal(w.body.rev,5)
      assert.equal(w.body.checked,1)
      assert.equal(w.body.output,undefined)
      assert.equal(w.body.next,undefined)
      assert.match(w.body.issue,/重新授权/)
    }
    for(const id of notMine){
      const current=await read(id)
      assert.equal(current.body.rev,4)
      assert.equal(current.body.output,'private')
      assert(current.next_at&&current.lease)
    }
  }finally{await db.stop()}
})
