import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {appendFile,mkdir,mkdtemp,rename,rm,symlink,unlink,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {after,before,beforeEach,test} from 'node:test'
import {setTimeout as wait} from 'node:timers/promises'
import {initSchema,type Context} from '../server/store.ts'
import {initBridge} from '../server/bridge/store.ts'
import {applyLive,claimLive,finishLive,initLiveStore,readLive} from '../server/live/store.ts'
import {investigateLive,recheckLocalSource} from '../server/live/investigate.ts'
import {initHandoffs} from '../server/live/handoff.ts'
import {reviewNextHandoff} from '../server/live/handoff-review.ts'
import {readFeed} from '../server/live/feed.ts'
import type {LiveInput,LiveJob} from '../shared/live.ts'
import {openSource,sourceRoot} from './fixtures/live-http-source.ts'

const original=process.cwd(),dir=await mkdtemp(join(tmpdir(),'nexus-feed-reads-'))
const base=join(dir,'.local'),folder=join(base,'feeds')
for(const key of Object.keys(process.env))if(key.startsWith('NEXUS_'))delete process.env[key]
Object.assign(process.env,{NEXUS_DATA_DIR:join(dir,'private-db'),NEXUS_LIVE_MODEL:'0',NEXUS_DISABLE_LOCAL_MODEL:'1'})
const {openCluster,localRoot}=await import('../server/postgres.ts')
const session:Context={tenant:randomUUID(),actor:'director',rev:1}
const input:LiveInput={goal:'监测产线良品率低于95%',feed:true,notes:'',urls:[],query:'',everyMinutes:60}
const csv=(value:number)=>'产线,良品率\nA12,'+value+'%\n'
let db:Awaited<ReturnType<typeof openCluster>>
const current=async()=> (await readLive(db.pool,session)).jobs[0]
const filename=(id:string)=>join(folder,id+'.csv')
const run=(job:LiveJob,signal=new AbortController().signal)=>investigateLive(job,signal)
async function next(){
  const claim=await claimLive(db.pool,30_000)
  assert.ok(claim)
  return claim
}
async function create(data=input){
  const {jobs:[job]}=await applyLive(db.pool,session,{op:'create',input:data})
  return job
}
async function manual(){
  const {id,rev}=await current()
  await applyLive(db.pool,session,{op:'run',id,rev})
  return next()
}

before(async()=>{
  assert.equal(localRoot,join(dir,'private-db'))
  process.chdir(dir)
  await mkdir(folder,{recursive:true})
  db=await openCluster()
  await initSchema(db.pool)
  await initLiveStore(db.pool)
  await initBridge(db.pool)
  await initHandoffs(db.pool)
})
beforeEach(async()=>{
  await db.pool.query('DELETE FROM sessions')
  await db.pool.query('INSERT INTO sessions(id) VALUES($1)',[session.tenant])
})
after(async()=>{
  await db?.stop()
  process.chdir(original)
  await rm(dir,{recursive:true,maxRetries:3})
})

test('专属 CSV · 同一编号在两个项目目录分别读取，同库另一工作区不能接管',async()=>{
  const {id}=await create()
  const another=join(dir,'other-project','.local')
  await mkdir(join(another,'feeds'),{recursive:true})
  await writeFile(filename(id),csv(91))
  await writeFile(join(another,'feeds',id+'.csv'),csv(98))
  assert.deepEqual(await Promise.all([readFeed(id,base),readFeed(id,another)]),[csv(91).trim(),csv(98).trim()])
  const other={...session,tenant:randomUUID()}
  await db.pool.query('INSERT INTO sessions(id) VALUES($1)',[other.tenant])
  await assert.rejects(db.pool.query(`INSERT INTO live_jobs(id,tenant,scope,body)
    SELECT id,$2,scope,body FROM live_jobs WHERE id=$1`,[id,other.tenant]),{code:'23505'})
  assert.deepEqual((await readLive(db.pool,other)).jobs,[])
})

for(const [name,body,reason] of [
  ['只有表头','产线,良品率\n',/数据行/],
  ['尾行列数不足',csv(98)+'A12',/列数/],
  ['尾行引号未闭合',csv(98)+'"A12,91%',/引号/],
  ['尾行缺测',csv(98)+'A12,',/缺值/],
  ['整列未写完','产线,良品率\nA12,\n',/缺少|缺值/],
  ['截断 UTF-8',Buffer.concat([Buffer.from(csv(98)),Buffer.from([0xe4,0xb8])]),/编码|UTF-8/]
] as const)test('专属 CSV · '+name+' 不能变成成功的监测报告',async()=>{
  const job=await create()
  await writeFile(filename(job.id),body)
  await assert.rejects(run(job),reason)
})

test('专属 CSV · 未换行的末行仍在追加，不把已能解析的数字前缀当成完整值',async()=>{
  const job=await create()
  const file=filename(job.id)
  await writeFile(file,'产线,良品率(%)\nA12,9')
  const read=run(job)
  const append=wait(40).then(()=>appendFile(file,'7'))
  await assert.rejects(read,/正在更新|内容变化/)
  await append
  const fresh=await run(job)
  assert.equal(fresh.metrics[0].value,97,'无末尾换行的已保存 CSV 仍然可读')
})

test('专属 CSV · 等待稳定期间可取消，未触发后续调查',async()=>{
  const job=await create()
  await writeFile(filename(job.id),csv(98).trim())
  const controller=new AbortController()
  const read=run(job,controller.signal)
  const abort=wait(25).then(()=>controller.abort())
  await assert.rejects(read,{name:'AbortError'})
  await abort
  assert.equal((await current()).runs.length,0)
})

for(const mode of ['原地覆盖','原子替换','移除','链接替代'] as const)
  test('提交前版本检查 · '+mode+' 使在途报告失效，保留旧报告和批准，随后可复查',async()=>{
    const job=await create()
    const file=filename(job.id)
    await writeFile(file,csv(91))
    const first=await next()
    assert.ok(await finishLive(db.pool,first,{result:await run(first.job)}))
    const baseline=await current()
    await applyLive(db.pool,session,{op:'approve',id:job.id,rev:baseline.rev})
    const claim=await next()
    const stale=await run(claim.job)
    assert.equal(stale.reused,true)
    if(mode==='原地覆盖')await writeFile(file,csv(97))
    else if(mode==='原子替换'){
      await writeFile(file+'.new',csv(97))
      await rename(file+'.new',file)
    }else{
      await unlink(file)
      if(mode==='链接替代'){
        await writeFile(file+'.link',csv(97))
        await symlink(file+'.link',file)
      }
    }
    assert.equal(await finishLive(db.pool,claim,{result:stale}),false)
    const failed=await current()
    assert.equal(failed.status,'failed')
    assert.match(failed.error!,/文件.*更新|文件.*变化/)
    assert.deepEqual(failed.runs,baseline.runs)
    assert.equal(failed.approved,stale.tool!.version)
    if(mode==='链接替代')await unlink(file)
    if(mode==='移除'||mode==='链接替代')await writeFile(file,csv(97))
    const retry=await manual()
    assert.ok(await finishLive(db.pool,retry,{result:await run(retry.job)}))
    const restored=await current()
    assert.equal(restored.runs.length,2)
    assert.deepEqual(restored.runs[0].metrics.map(m=>[m.previous,m.value]),[[91,97]])
    assert.match(restored.runs[0].summary,/已回到设定范围/)
  })

test('提交前版本检查 · 等待回调锁时文件被替换，回调和旧结果一起撤回，合并一次后续复查',async()=>{
  const job=await create({...input,onFileChange:true})
  const file=filename(job.id)
  await writeFile(file,csv(91))
  const claim=await next(),result=await run(claim.job)
  const {pool}=db
  await pool.query(`INSERT INTO bridge_events(tenant,scope,job,target,event,version,state,claimed_rev)
    VALUES($1,$2,$3,'line-1','event-1',1,'updated',1)`,[session.tenant,claim.scope,job.id])
  const blocker=await pool.connect()
  await blocker.query('BEGIN')
  const {rows:[{pid}]}=await blocker.query('SELECT pg_backend_pid() AS pid FROM bridge_events FOR UPDATE')
  const done=finishLive(pool,claim,{result})
  try{
    const end=Date.now()+4000
    while(!(await pool.query('SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))',[pid])).rowCount){
      assert.ok(Date.now()<end,'应先在真实回调行锁上等待')
      await wait(10)
    }
    await writeFile(file+'.new',csv(97))
    await rename(file+'.new',file)
  }finally{
    await blocker.query('COMMIT')
    blocker.release()
  }
  assert.equal(await done,false)
  const stale=await current()
  assert.equal(stale.runs.length,0)
  assert.equal(stale.fileCheckAt,stale.nextAt)
  assert.ok(stale.fileCheckAt&&Date.parse(stale.fileCheckAt)>=claim.startedAt+10_000)
  assert.deepEqual((await pool.query('SELECT processed FROM bridge_events')).rows,[{processed:false}])
  assert.equal((await pool.query('SELECT 1 FROM bridge_audit')).rowCount,0)
})

test('专属 CSV · 一条产线缺报不代入旧值，另一条线继续核对，恢复不跨缺口算趋势',async()=>{
  const job=await create()
  const file=filename(job.id)
  const snapshots=[csv(91)+'B,99%\n','产线,良品率\nB,98%\n','产线,良品率\nB,97%\n',csv(96)+'B,96%\n']
  for(const [i,data] of snapshots.entries()){
    await writeFile(file,data)
    const claim=i?await manual():await next()
    const result=await run(claim.job)
    assert.ok(await finishLive(db.pool,claim,{result}))
    if(i===1||i===2){
      assert.match(result.summary,/A12.*缺少最新数据/)
      assert.deepEqual(result.metrics.map(m=>m.label),['B · 良品率'])
      assert.doesNotMatch(result.summary,/均未触发|资料与上轮一致/)
    }
  }
  const latest=(await current()).runs[0]
  assert.match(latest.summary,/A12.*回到设定范围/)
  assert.match(latest.changes.join(''),/A12.*中断 2 轮.*91%.*96%/)
})

async function answered(mixed=false){
  const {id}=await create(mixed?{...input,urls:[sourceRoot+'/article']}:input)
  const file=filename(id)
  await writeFile(file,csv(91))
  const first=await next()
  const source=mixed?await openSource():undefined
  try{
    source?.replies.set('/article',{body:'公开的产线检测材料。',mime:'text/plain'})
    const result=await investigateLive(first.job,new AbortController().signal,source?.network)
    assert.ok(await finishLive(db.pool,first,{result}))
  }finally{await source?.close()}
  const ticket=randomUUID()
  await db.pool.query(`INSERT INTO live_handoffs(id,tenant,job,source_rev,sender,recipient,question,excerpt,reply,rev,status,expires,review)
    VALUES($1,$2,$3,$4,'director','legal','最新良品率已复核吗？','','请核对最新导出文件。',4,'answered',clock_timestamp()+interval '1 hour',$5)`,
    [ticket,session.tenant,id,(await current()).rev,{state:'pending'}])
  const review=async()=> (await db.pool.query('SELECT review FROM live_handoffs WHERE id=$1',[ticket])).rows[0].review
  return {file,review}
}

test('岗位复核 · 复算后被替换的本机文件不能给答复盖章，可在下一次按新内容复算',async()=>{
  const {file,review}=await answered()
  const job=await current()
  const signal=new AbortController().signal
  assert.ok(await reviewNextHandoff(db.pool,signal,async(j,s)=>{
    const report=await recheckLocalSource(j,s)
    await writeFile(file,csv(97))
    return report
  }))
  assert.equal((await review()).state,'pending')
  assert.deepEqual(await current(),job)
  assert.ok(await reviewNextHandoff(db.pool,signal))
  assert.equal((await review()).state,'done')
  assert.equal((await current()).runs[0].metrics[0].value,97)
})

test('岗位复核 · 常规复查后又换版，不能只看时间复用旧文件的报告',async()=>{
  const {file,review}=await answered()
  await wait(10)
  const regular=await manual()
  assert.ok(await finishLive(db.pool,regular,{result:await run(regular.job)}))
  await writeFile(file,csv(98))
  assert.ok(await reviewNextHandoff(db.pool,new AbortController().signal))
  const result=await review()
  assert.equal(result.state,'done')
  assert.equal(result.mode,'local')
  const latest=(await current()).runs[0]
  assert.equal(result.runAt,latest.at)
  assert.equal(latest.metrics[0].value,98)
})

test('岗位复核 · 混合来源文件替换后，不能用旧快照验收或额外联网复查',async()=>{
  const {file,review}=await answered(true)
  const before=await current()
  await writeFile(file,csv(99))
  let calls=0
  assert.ok(await reviewNextHandoff(db.pool,new AbortController().signal,async()=>{
    calls++
    throw Error('不应额外调查')
  }))
  assert.equal(calls,0)
  assert.equal((await review()).state,'stale')
  assert.deepEqual(await current(),before)
  assert.equal(await reviewNextHandoff(db.pool,new AbortController().signal),false)
})
