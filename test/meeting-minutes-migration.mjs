// Rehearse both schema directions in a brand-new local cluster. Never use
// an existing data directory, even if the shell has one configured.
import assert from 'node:assert/strict'
import {mkdtempDisposable} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {randomUUID} from 'node:crypto'

await using temporary=await mkdtempDisposable(join(tmpdir(),'nexus-minutes-migration-'))
process.env.NEXUS_DATA_DIR=temporary.path
const {localRoot,openCluster}=await import('../server/postgres.ts')
assert.equal(localRoot,temporary.path)
const {initSchema,scoped}=await import('../server/store.ts')
const db=await openCluster()
try{
  const {pool}=db
  const owner={tenant:randomUUID(),actor:'director',rev:1}
  const scope='meeting-archive-director'
  const id=randomUUID()
  await initSchema(pool)
  await pool.query('ALTER TABLE meeting_archive DROP COLUMN source')
  await pool.query('INSERT INTO sessions(id) VALUES($1)',[owner.tenant])
  await pool.query('INSERT INTO meeting_archive(tenant,scope,id,title,day,content) VALUES($1,$2,$3,$4,$5,$6)',
    [owner.tenant,scope,id,'旧纪要','2026-12-01','原先的文字'])
  await initSchema(pool)
  await initSchema(pool)
  const read=()=>scoped(pool,owner,scope,async c=>(await c.query('SELECT content,source FROM meeting_archive')).rows)
  assert.deepEqual(await read(),[{content:'原先的文字',source:null}])
  const source={id:randomUUID(),audio:false,autoCount:0}
  await pool.query('UPDATE meeting_archive SET source=$1 WHERE id=$2',[source,id])
  await initSchema(pool)
  assert.deepEqual(await read(),[{content:'原先的文字',source}])
  // A code rollback can simply leave the nullable column in place.
  // Even dropping it must preserve the original minutes and ownership.
  await pool.query('ALTER TABLE meeting_archive DROP COLUMN source')
  const old=await scoped(pool,owner,scope,async c=>(await c.query('SELECT content FROM meeting_archive')).rows)
  assert.deepEqual(old,[{content:'原先的文字'}])
  console.log('PASS 旧存档升级 · 重复启动保留关联 · 回退保留纪要')
}finally{
  await db.stop()
}
