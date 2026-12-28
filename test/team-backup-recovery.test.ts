// A stopped, synthetic source and a new process per CLI command. Never use a
// configured installation, browser identity, external service or real backup.
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {randomBytes,randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {existsSync} from 'node:fs'
import {mkdir,mkdtempDisposable,readFile,readdir,rename,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {initWorkFiles,WorkFiles} from '../server/agent/files.ts'
import {initBridge} from '../server/bridge/store.ts'
import {initStudio} from '../server/kernel/store.ts'
import {initHandoffs} from '../server/live/handoff.ts'
import {initLiveStore,applyLive} from '../server/live/store.ts'
import {initSchema,type Context} from '../server/store.ts'
import {readSealed,seal,writeSealed} from '../server/team/archive.ts'
import {initTeams} from '../server/team/session.ts'
import {validateSnapshot} from '../server/team/snapshot.ts'

const cli='scripts/team-backup.mjs'
const restore='test/fixtures/team-backup-restore.mjs'
const pass=randomBytes(24).toString('hex')
async function command(args:string[],input=pass+'\n'){
  const child=spawn(process.execPath,args,{stdio:'pipe',windowsHide:true,env:{
    PATH:process.env.PATH,HOME:process.env.HOME,TMPDIR:process.env.TMPDIR,
    SystemRoot:process.env.SystemRoot,NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LIVE_MODEL:'0'
  }})
  const log:Buffer[]=[]
  child.stdout.on('data',chunk=>log.push(chunk))
  child.stderr.on('data',chunk=>log.push(chunk))
  child.stdin.on('error',()=>{})
  child.stdin.end(input)
  const [code,signal]=await once(child,'close')
  const output=Buffer.concat(log).toString()
  assert.ok(!output.includes(pass)&&!/NR-[A-F0-9]{5}/.test(output),'不得打印恢复码或密码')
  return {code,signal,output}
}

async function seed(source:string){
  for(const k of Object.keys(process.env))if(k.startsWith('NEXUS_'))delete process.env[k]
  Object.assign(process.env,{NEXUS_DATA_DIR:source,NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LIVE_MODEL:'0'})
  const {openCluster,localRoot}=await import('../server/postgres.ts')
  assert.equal(localRoot,source)
  const db=await openCluster()
  try{
    const {pool}=db
    for(const init of [initSchema,initTeams,initLiveStore,initHandoffs,initBridge,initWorkFiles,initStudio])await init(pool)
    const owner:Context={tenant:'team-'+randomUUID(),actor:'lin',device:randomUUID(),rev:1}
    const second='team-'+randomUUID()
    await pool.query("INSERT INTO sessions(id,actor) VALUES($1,'team'),($2,'team'),('demo','lin')",[owner.tenant,second])
    await pool.query(`INSERT INTO team_spaces(tenant,name,owner_actor,recovery_hash) VALUES
      ($1,'演练甲','lin','retired-hash'),($2,'演练乙','boss','retired-hash-two')`,[owner.tenant,second])
    owner.rev=(await pool.query(`INSERT INTO team_devices(id,tenant,actor,label,secure,token_hash)
      VALUES($1,$2,'lin','暂用设备',false,'retired-device') RETURNING rev`,[owner.device,owner.tenant])).rows[0].rev
    await pool.query(`INSERT INTO team_invites(id,tenant,actor,kind,issuer,code_hash)
      VALUES($1,$2,'boss','invite',$3,'retired-invite')`,[randomUUID(),owner.tenant,owner.device])
    const [file]=await new WorkFiles(pool,owner).put('出库.csv',Buffer.from('批次,数量\nA,10'))
    const cmd={op:'create' as const,key:randomUUID(),input:{
      goal:'跟进出库',workFile:{name:file.name,version:file.version,confirmed:true as const},
      notes:'',urls:[],query:'',everyMinutes:60,onFileChange:true
    }}
    const id=(await applyLive(pool,owner,cmd)).createdId!
    const deleted={...cmd,key:randomUUID()}
    const retired=(await applyLive(pool,owner,deleted)).createdId!
    await applyLive(pool,owner,{op:'delete',id:retired,rev:1})
    await pool.query("UPDATE live_jobs SET body=body||jsonb_build_object('approved','retired-approval') WHERE id=$1",[id])
    await pool.query(`INSERT INTO bridge_out(id,tenant,scope,job,source_rev,kind,target,message,digest,endpoint,
      status,claimed_by,check_device,check_rev,next_at) VALUES($1,$2,'live-lin',$3,1,'task','演练','记录','sample',
      'disabled','sending',$4,$5,$6,clock_timestamp())`,[randomUUID(),owner.tenant,id,randomUUID(),owner.device,owner.rev])
    const demo=randomUUID()
    await pool.query(`INSERT INTO live_creates(tenant,scope,request_id,job)
      VALUES('demo','live-lin',$1,$2)`,[demo,randomUUID()])
    await assert.rejects(applyLive(pool,owner,deleted),{statusCode:409})
    assert.equal((await applyLive(pool,owner,cmd)).replayed,true)
    return {pass,cmd,deleted,id,owner,demo}
  }finally{await db.stop()}
}

// Halt at a deterministic byte boundary, with the source PG already stopped.
const cutWrite='data:text/javascript,'+encodeURIComponent(`
  import fs from 'node:fs/promises'
  import {syncBuiltinESMExports} from 'node:module'
  const open=fs.open
  fs.open=async (...args)=>{
    const h=await open(...args)
    const write=h.writeFile.bind(h)
    h.writeFile=async (payload,...opts)=>{
      if(Buffer.isBuffer(payload)&&payload.subarray(0,13).toString()==='NEXUS-TEAM-01'){
        await write(payload.subarray(0,32))
        await h.sync()
        process.kill(process.pid,'SIGKILL')
      }
      return write(payload,...opts)
    }
    return h
  }
  syncBuiltinESMExports()
`)

test('团队迁机 · 合成小组离线备份和故障演练',{timeout:150_000},async t=>{
  await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-team-disaster-'))
  const path=(name:string)=>join(dir.path,name)
  const source=path('source'),archive=path('valid.nxs')
  const fixture=await seed(source)
  const args=(file:string)=>[cli,'backup','--data',source,'--out',file,'--password-stdin']
  const recover=(name:string,mode:string,input=archive)=>command([restore,input,path(name),mode],JSON.stringify(fixture))
  assert.equal((await command(args(archive))).code,0)
  const original=await readFile(archive)
  const snapshot=validateSnapshot(await readSealed(archive,Buffer.from(pass)))
  for(const hidden of [fixture.demo,fixture.owner.device!,'retired-device','retired-hash','retired-invite']){
    assert.ok(!JSON.stringify(snapshot).includes(hidden))
  }
  await t.test('创建记录只保留本团队请求摘要，拒绝越岗、重复和无对应职责的记录，旧版仍可读',()=>{
    const ledger=snapshot.data.live_creates
    assert.equal(ledger?.length,2)
    const active=ledger.find(r=>r.request_id===fixture.cmd.key)!
    assert.equal(active.job,fixture.id)
    assert.match(String(active.fingerprint),/^\\x[a-f0-9]{64}$/)
    assert.equal(ledger.find(r=>r.request_id===fixture.deleted.key)?.fingerprint,null)
    assert.deepEqual(Object.keys(active).sort(),['fingerprint','job','request_id','scope','tenant'])
    for(const change of [{scope:'live-boss'},{job:randomUUID()},{request_id:'x'},{tenant:'demo'},{fingerprint:'正文'},
      {fingerprint:null},{device:randomUUID()},{request_id:fixture.deleted.key.toUpperCase()}]){
      const candidate=structuredClone(snapshot)
      Object.assign(candidate.data.live_creates.find(r=>r.request_id===fixture.cmd.key)!,change)
      assert.throws(()=>validateSnapshot(candidate),/不完整/)
    }
    const {live_creates:_old,...data}=snapshot.data
    assert.deepEqual(validateSnapshot({...snapshot,data}).data.live_creates,[])
  })
  await t.test('源文件缺失时不初始化数据库，不生成备份，不覆盖已存在包',async()=>{
    for(const name of ['connection.json','pgdata/PG_VERSION','pgdata/global/pg_control']){
      const file=join(source,name)
      await rename(file,file+'.held')
      try{
        assert.notEqual((await command(args(path('incomplete.nxs')))).code,0)
        assert.ok(!existsSync(file)&&!existsSync(path('incomplete.nxs')))
      }finally{await rename(file+'.held',file)}
    }
    assert.notEqual((await command(args(archive))).code,0)
    assert.ok((await readFile(archive)).equals(original))
  })
  await t.test('密封文件写到一半断电，目标名不可见，原包仍可校验',async()=>{
    const file=path('cut.nxs')
    const result=await command(['--import',cutWrite,...args(file)])
    assert.equal(result.signal,'SIGKILL')
    assert.ok(!existsSync(file),'半包不能占用正式文件名')
    assert.equal((await command([cli,'verify','--in',archive,'--password-stdin'])).code,0)
  })
  await t.test('现有目录和并发创建的目标必须原样保留，包括空目录',async()=>{
    await mkdir(path('existing'))
    await writeFile(join(path('existing'),'keep'),'existing')
    assert.equal((await recover('existing','exists')).code,29)
    assert.equal(await readFile(join(path('existing'),'keep'),'utf8'),'existing')
    assert.equal((await recover('other','competing')).code,29)
    assert.equal(await readFile(join(path('other'),'keep'),'utf8'),'created during handoff')
    assert.equal((await recover('empty','empty')).code,29)
    assert.deepEqual(await readdir(path('empty')),[])
  })
  await t.test('结构有效但数据库拒绝的重复工作文件不留下半个目录',async()=>{
    const copy=structuredClone(snapshot)
    copy.data.work_files.push(copy.data.work_files[0])
    await writeSealed(path('duplicate.nxs'),seal(copy,Buffer.from(pass)))
    const out=await recover('duplicate','duplicate',path('duplicate.nxs'))
    assert.equal(out.code,28,out.output)
    assert.ok(!existsSync(path('duplicate')),'回滚事务后不得留下已初始化的空库')
  })
  await t.test('交接恢复码取消后同名目录仍可重试，原授权和设备不恢复',async()=>{
    assert.equal((await recover('handoff','decline')).code,27)
    assert.ok(!existsSync(path('handoff')),'恢复码尚未交接不能发布目录')
    const out=await recover('handoff','check')
    assert.equal(out.code,0,out.output)
  })
  await t.test('旧包仍可恢复，校验和恢复说明缺少请求号的限制',async()=>{
    const {live_creates:_old,...data}=snapshot.data
    const file=path('legacy.nxs')
    await writeSealed(file,seal({...snapshot,data},Buffer.from(pass)))
    const verified=await command([cli,'verify','--in',file,'--password-stdin'])
    assert.equal(verified.code,0)
    assert.match(verified.output,/旧备份缺少职责创建记录/)
    assert.equal((await recover('legacy','check',file)).code,0)
  })
  await t.test('交接期间文件丢失或变更，不能发布不完整的库',async()=>{
    for(const mode of ['missing','changed']){
      assert.equal((await recover(mode,mode)).code,31,mode)
      assert.ok(!existsSync(path(mode)))
    }
    assert.ok(!(await readdir(dir.path)).some(file=>file.startsWith('.nexus-restore-')))
  })
  await t.test('恢复码交接时进程退出，不发布未交接的库',async()=>{
    const out=await recover('halt','interrupt')
    assert.equal(out.signal,'SIGKILL')
    assert.ok(!existsSync(path('halt')),'突然退出后正式路径不应包含数据库')
  })
  await t.test('原设备失效，已创建或删除的操作号不因迁机重新授权文件',async()=>{
    const result=await recover('migrated','retry')
    assert.equal(result.code,0,result.output)
  })
  assert.ok((await readFile(archive)).equals(original))
})
