// No scheduled timestamps are rewritten. Keep every source and database
// inside a fresh private working directory, including across both restarts.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdir,mkdtemp,open,rename,rm,stat,unlink,utimes,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'

const root=process.cwd(),dir=await mkdtemp(join(tmpdir(),'nexus-feed-clock-'))
const folder=join(dir,'.local','feeds')
for(const key of Object.keys(process.env))if(key.startsWith('NEXUS_'))delete process.env[key]
Object.assign(process.env,{NEXUS_DATA_DIR:join(dir,'data'),NEXUS_LIVE_MODEL:'0',NEXUS_DISABLE_LOCAL_MODEL:'1',
  NEXUS_LOCAL_EVAL:'0',NEXUS_LOCAL_REVIEW:'0'})
process.chdir(dir)
const {openCluster,localRoot}=await import('../server/postgres.ts')
const {createApi}=await import('../server/api.ts')
const {initSchema}=await import('../server/store.ts')
const {applyLive,initLiveStore,monitoredFeeds,readLive}=await import('../server/live/store.ts')
const session={tenant:randomUUID(),actor:'director',rev:1}
let db,app,file
const csv=n=>'产线,良品率\nA12,'+n+'%\n'
const pathname=id=>join(folder,id+'.csv')
async function database(){
  assert.equal(localRoot,join(dir,'data'))
  db=await openCluster()
  await initSchema(db.pool)
  await initLiveStore(db.pool)
}
async function start(){
  app=await createApi(db.pool,0)
  await app.ready()
}
async function stop(){
  await app?.close()
  app=undefined
  await db?.stop()
  db=undefined
}
async function create(label,watch=true){
  const input={goal:label+' · 良品率低于95%',notes:'',feed:true,onFileChange:watch,everyMinutes:60,urls:[],query:''}
  const {jobs}=await applyLive(db.pool,session,{op:'create',input})
  const {id}=jobs.find(j=>j.goal===input.goal)
  await writeFile(pathname(id),csv(91),{flag:'wx'})
  return id
}
const state=async()=>Object.fromEntries((await readLive(db.pool,session)).jobs.map(j=>[j.id,j]))
async function until(predicate){
  const end=Date.now()+18_000
  while(Date.now()<end){
    const jobs=await state()
    if(predicate(jobs))return jobs
    await wait(100)
  }
  const detail=Object.values(await state()).map(j=>[j.goal,j.status,j.runs.length,j.error])
  assert.fail('未等到文件变更触发的后台结果 '+JSON.stringify(detail))
}
try{
  await mkdir(folder,{recursive:true})
  await database()
  await db.pool.query('INSERT INTO sessions(id) VALUES($1)',[session.tenant])
  const steady=await create('保持不变'),changed=await create('离线替换'),missing=await create('离线移除')
  const manual=await create('只按周期',false)
  await start()
  const first=await until(jobs=>Object.values(jobs).every(j=>j.status==='active'&&j.runs.length===1))
  assert.equal(Object.keys(first).length,4)
  for(const job of Object.values(first)){
    assert.equal(job.runs[0].metrics[0].value,91)
    assert.match(job.runs[0].feedVersion,/^[a-f0-9]{64}$/)
    assert.ok(Date.parse(job.nextAt)>Date.now()+3_000_000)
  }
  assert.deepEqual((await monitoredFeeds(db.pool)).map(r=>r.id).sort(),[steady,changed,missing].sort())
  await stop()
  const previous=await stat(pathname(changed))
  await writeFile(pathname(changed)+'.next',csv(97))
  await utimes(pathname(changed)+'.next',previous.atime,previous.mtime)
  await rename(pathname(changed)+'.next',pathname(changed))
  await unlink(pathname(missing))
  await unlink(pathname(manual))

  const restart=Date.now()
  await database()
  await start()
  const after=await until(jobs=>jobs[changed].status==='active'&&jobs[changed].runs.length===2&&jobs[missing].status==='failed')
  assert.deepEqual(after[steady],first[steady])
  assert.deepEqual(after[manual],first[manual])
  assert.match(after[missing].error,/等待本机数据/)
  assert.deepEqual(after[missing].runs,first[missing].runs)
  assert.deepEqual(after[changed].runs[0].metrics.map(m=>[m.previous,m.value]),[[91,97]])
  assert.match(after[changed].runs[0].summary,/已回到设定范围/)
  console.log('PASS 重启后',Date.now()-restart,'ms，未改动和未勾选的职责均未重跑，同大小替换更新一次，移除的 CSV 明确报缺。')

  file=await open(pathname(missing),'wx',0o600)
  await file.writeFile(csv(91)+'A12,')
  await file.sync()
  const partial=await until(jobs=>jobs[missing].status==='failed'&&/缺值/.test(jobs[missing].error))
  assert.deepEqual(partial[missing].runs,first[missing].runs)
  await file.appendFile('98%\n')
  await file.sync()
  const complete=await until(jobs=>jobs[missing].status==='active'&&jobs[missing].runs.length===2)
  assert.equal(complete[missing].error,undefined)
  assert.deepEqual(complete[missing].runs[0].metrics.map(m=>[m.previous,m.value]),[[91,98]])
  assert.match(complete[missing].runs[0].summary,/已回到设定范围/)
  assert.deepEqual(complete[steady],first[steady])
  assert.deepEqual(complete[manual],first[manual])
  assert.deepEqual(complete[changed],after[changed])
  console.log('PASS 同一描述符先写半行再追加，缺值未覆盖 91%，完整写入后自动复查为 98%。')
  await file.close()
  file=undefined
  await stop()
  await database()
  await start()
  await wait(3800)
  assert.deepEqual(await state(),complete)
  console.log('PASS 再次重启并跨过采样周期，没有重复复查、漏单或额外提醒。')
}finally{
  await file?.close()
  await stop()
  process.chdir(root)
  await rm(dir,{recursive:true,maxRetries:3})
}
