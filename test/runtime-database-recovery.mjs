// A second restart must preserve a committed job, roll back an unfinished
// transaction and leave a paused job alone. Only a fresh disposable DB is used.
import {mkdtempDisposable,realpath} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {randomUUID} from 'node:crypto'
import {setTimeout as wait} from 'node:timers/promises'
import assert from 'node:assert/strict'
import {restartWithBusyPort} from './fixtures/runtime-port-recovery.mjs'

await using tmp=await mkdtempDisposable(join(tmpdir(),'nx-db-recovery-'))
for(const key of Object.keys(process.env))if(/^(?:NEXUS_|PG[A-Z]|DATABASE_URL|OPENAI_|OLLAMA_)/.test(key))delete process.env[key]
Object.assign(process.env,{NEXUS_DATA_DIR:tmp.path,NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LIVE_MODEL:'0'})
const {openCluster,localRoot}=await import('../server/postgres.ts')
const {initSchema}=await import('../server/store.ts')
const {initLiveStore,applyLive,readLive}=await import('../server/live/store.ts')
const {initWorkFiles,WorkFiles}=await import('../server/agent/files.ts')
const {investigateLive}=await import('../server/live/investigate.ts')
const {startLiveRuntime}=await import('../server/live/runtime.ts')
const platform=process.platform==='win32'?'windows':process.platform
const {pg_ctl}=await import('@embedded-postgres/'+platform+'-'+process.arch)
assert.equal(localRoot,tmp.path)
const data=join(tmp.path,'pgdata')
const session={tenant:randomUUID(),actor:'director',rev:1}
let db=await openCluster()
const workers=[]
async function stop(){
  await Promise.all(workers.splice(0).map(w=>w.close()))
  await db.stop()
}
async function interruptDatabase(){
  // Check both the on-disk and connected database paths before using pg_ctl.
  const root=await realpath(tmp.path)
  assert.equal(await realpath(data),join(root,'pgdata'))
  const actual=(await db.pool.query('SHOW data_directory')).rows[0].data_directory
  assert.equal(await realpath(actual),join(root,'pgdata'))
  const client=await db.pool.connect()
  client.on('error',()=>{})
  try{
    await client.query('BEGIN')
    await client.query('UPDATE committed_state SET n=2')
    assert.equal((await client.query('SELECT n FROM committed_state')).rows[0].n,2)
    assert.equal((await db.pool.query('SELECT n FROM committed_state')).rows[0].n,1)
    await promisify(execFile)(pg_ctl,['stop','-m','immediate','-w','-t','20','-D',data],{windowsHide:true,timeout:30000})
    for(let i=0;i<100&&!db.lost.aborted;i++)await wait(50)
    assert.equal(db.lost.aborted,true)
  }finally{client.release(true)}
  await db.stop()
}
try{
  await initSchema(db.pool)
  await initLiveStore(db.pool)
  await initWorkFiles(db.pool)
  await db.pool.query('INSERT INTO sessions(id) VALUES($1)',[session.tenant])
  const files=new WorkFiles(db.pool,session)
  const sample='产线,分钟\n练习线甲,55'
  const [file]=await files.put('检修.csv',Buffer.from(sample))
  const input={goal:'核对设备停机分钟',notes:'',urls:[],query:'',everyMinutes:60,
    workFile:{name:file.name,version:file.version,confirmed:true}}
  const key=randomUUID()
  const submit=async k=>(await applyLive(db.pool,session,{op:'create',input,key:k})).createdId
  const id=await submit(key),paused=await submit(randomUUID())
  const jobs=()=>readLive(db.pool,session)
  const job=async id=>(await jobs()).jobs.find(j=>j.id===id)
  await applyLive(db.pool,session,{op:'pause',id:paused,rev:(await job(paused)).rev})
  assert.equal((await job(paused)).status,'paused')
  await db.pool.query('CREATE TABLE committed_state AS SELECT 1 AS n')
  await restartWithBusyPort(tmp.path,db.config.port,interruptDatabase,async()=>{
    db=await openCluster()
    assert.equal((await db.pool.query('SELECT n FROM committed_state')).rows[0].n,1)
    return db.config.port
  })
  console.log('PASS 临时数据库立即停机后更换端口，保留已提交数据，未提交变更回滚。')
  await initLiveStore(db.pool)
  assert.equal(await submit(key),id)
  assert.equal((await jobs()).jobs.length,2)
  const began=[]
  const investigate=(j,s)=>{began.push(j.id);return investigateLive(j,s)}
  workers.push(startLiveRuntime(db.pool,investigate),startLiveRuntime(db.pool,investigate))
  for(let i=0;i<200&&(await job(id)).runs.length<1;i++)await wait(50)
  await wait(2800) // Allow another complete scan with both claimers running.
  const result=await job(id)
  assert.equal(result.runs.length,1)
  assert.equal(result.runs[0].workVersion,file.version)
  assert.equal(result.runs[0].evidence[0].excerpt,sample)
  assert.deepEqual(began,[id])
  assert.equal((await job(paused)).status,'paused')
  assert.equal((await job(paused)).runs.length,0)
  await stop()
  db=await openCluster()
  assert.equal((await job(id)).runs.length,1)
  assert.equal((await job(paused)).status,'paused')
  console.log('PASS 原操作号仍对应同一任务，两个调度实例只交付一次，暂停项未执行，再次重启后结果保留。')
}finally{await stop()}
