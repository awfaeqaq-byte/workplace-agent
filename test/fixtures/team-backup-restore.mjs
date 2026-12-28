// Exercise the production CLI with a disposable database. Administration codes
// are checked and discarded here, never written to a pipe or test log.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {existsSync} from 'node:fs'
import {mkdir,rename,writeFile} from 'node:fs/promises'
import {dirname,basename,join} from 'node:path'
import {runTeamBackup} from '../../scripts/team-backup.mjs'
import {codeHash} from '../../server/team/session.ts'
import {applyLive,readLive} from '../../server/live/store.ts'

const [archive,destination,operation]=process.argv.slice(2)
assert.match(basename(dirname(destination)),/^nexus-team-disaster-/)
const chunks=[]
for await(const chunk of process.stdin)chunks.push(chunk)
const {pass,owner,cmd,deleted,id}=JSON.parse(Buffer.concat(chunks).toString())
let issued
try{
  await runTeamBackup(['restore','--in',archive,'--data',destination],{
    password:async()=>Buffer.from(pass),
    deliver:async codes=>{
      if(codes.length!==2)throw Error('unexpected number of organizations')
      if(operation==='interrupt')process.kill(process.pid,'SIGKILL')
      if(operation==='decline')throw Error('handoff cancelled')
      if(operation==='competing'){
        await mkdir(destination)
        await writeFile(join(destination,'keep'),'created during handoff')
      }
      if(operation==='empty')await mkdir(destination)
      if(operation==='missing'||operation==='changed'){
        const stage=process.env.NEXUS_DATA_DIR
        assert.equal(dirname(stage),dirname(destination))
        assert.match(basename(stage),/^\.nexus-restore-/)
        if(operation==='missing'){
          const file=join(stage,'pgdata','global','pg_control')
          await rename(file,file+'.held')
        }else await writeFile(join(stage,'connection.json'),'{}')
      }
      if(operation==='check'&&existsSync(destination))throw Error('published before handoff')
      issued=new Set(codes.map(c=>codeHash(c.code)))
    }
  })
}catch(e){
  if(operation==='decline'&&e.message==='handoff cancelled')process.exit(27)
  if(operation==='duplicate'&&e.code==='23505')process.exit(28)
  if(['competing','empty','exists'].includes(operation)&&/目录已存在|占用/.test(e.message))process.exit(29)
  if(['missing','changed'].includes(operation)&&/必要文件|已变化/.test(e.message))process.exit(31)
  process.exit(30)
}
if(operation==='check'||operation==='retry'){
  const {openCluster,localRoot}=await import('../../server/postgres.ts')
  assert.equal(localRoot,destination)
  const db=await openCluster()
  try{
    const {pool}=db
    const rows=async sql=>(await pool.query(sql)).rows
    const spaces=await rows('SELECT recovery_hash FROM team_spaces')
    assert.equal(spaces.length,2)
    assert.ok(spaces.every(s=>issued.has(s.recovery_hash))&&issued.size===2)
    assert.equal((await rows('SELECT 1 FROM team_devices WHERE ended_at IS NULL OR token_hash IS NOT NULL')).length,0)
    assert.equal((await rows('SELECT 1 FROM team_invites')).length,0)
    assert.equal((await rows('SELECT 1 FROM bridge_keys')).length,0)
    assert.deepEqual(await rows('SELECT status,claimed_by,check_device,check_rev,next_at FROM bridge_out'),[
      {status:'unknown',claimed_by:null,check_device:null,check_rev:null,next_at:null}
    ])
    assert.equal((await rows('SELECT 1 FROM live_jobs WHERE work_binding IS NOT NULL OR ready_at IS NOT NULL')).length,0)
    await assert.rejects(readLive(pool,owner),{statusCode:401})
    const current=(await pool.query(`INSERT INTO team_devices(id,tenant,actor,label,secure)
      VALUES($1,$2,'lin','新设备',false) RETURNING id AS device,tenant,actor,rev`,[randomUUID(),owner.tenant])).rows[0]
    const original=(await readLive(pool,current)).jobs
    assert.equal(original.length,1)
    assert.equal(original[0].id,id)
    assert.equal(original[0].status,'paused')
    assert.equal(original[0].bindingLost,true)
    assert.equal(original[0].onFileChange,undefined)
    assert.equal(original[0].approved,undefined)
    await assert.rejects(applyLive(pool,current,{op:'resume',id,rev:original[0].rev}),{statusCode:409})
    if(operation==='retry'){
      const old=await applyLive(pool,current,cmd)
      const renewed=await rows('SELECT 1 FROM live_jobs WHERE work_binding IS NOT NULL OR ready_at IS NOT NULL')
      if(renewed.length||old.jobs.length!==1)throw Error('spent key silently reauthorized the file')
      assert.equal(old.replayed,true)
      assert.equal(old.createdId,id)
      assert.equal((await readLive(pool,current,cmd.key)).createdId,id)
      await assert.rejects(applyLive(pool,current,{...cmd,input:{...cmd.input,goal:'另一件事'}}),{statusCode:409})
      await assert.rejects(applyLive(pool,current,deleted),{statusCode:409})
      assert.equal((await readLive(pool,current)).jobs.length,1)
    }
  }finally{await db.stop()}
}
