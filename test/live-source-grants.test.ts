import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {after,before,beforeEach,test} from 'node:test'
import type {LiveInput} from '../shared/live.ts'
import {initSchema,type Context} from '../server/store.ts'
import {applyLive,claimLive,finishLive,initLiveStore,readLive} from '../server/live/store.ts'
import {investigateLive} from '../server/live/investigate.ts'
import {openSource,sourceRoot} from './fixtures/live-http-source.ts'

const dir=await mkdtemp(join(tmpdir(),'nexus-source-grant-'))
for(const key of Object.keys(process.env))if(key.startsWith('NEXUS_'))delete process.env[key]
Object.assign(process.env,{NEXUS_DATA_DIR:dir,NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LIVE_MODEL:'0'})
const {localRoot,openCluster}=await import('../server/postgres.ts')
const session:Context={tenant:randomUUID(),actor:'director',rev:1}
let db:Awaited<ReturnType<typeof openCluster>>,http:Awaited<ReturnType<typeof openSource>>
const current=async()=> (await readLive(db.pool,session)).jobs[0]
const source=(...paths:string[]):LiveInput=>({goal:'持续核对良品率低于95%',notes:'',query:'',
  urls:paths.map(p=>sourceRoot+p),everyMinutes:60})
async function update(input:LiveInput){
  const {id,rev}=await current()
  await applyLive(db.pool,session,{op:'update',id,rev,input})
}
async function check(value:number){
  http.replies.set('/real',{body:'产线,良品率\nA12,'+value+'%'})
  const claim=await claimLive(db.pool,30_000)
  assert.ok(claim)
  const result=await investigateLive(claim.job,new AbortController().signal,http.network)
  assert.ok(await finishLive(db.pool,claim,{result}))
  return current()
}

before(async()=>{
  assert.equal(localRoot,dir)
  db=await openCluster()
  await initSchema(db.pool)
  await initLiveStore(db.pool)
  http=await openSource()
  for(const alias of ['/a','/b','/c'])
    http.replies.set(alias,{status:302,body:'',location:sourceRoot+'/real'})
  http.replies.set('/notice',{body:'<main>产线季度例行检修公告，恢复时间另行公布。</main>',mime:'text/html'})
})
beforeEach(async()=>{
  await db.pool.query('DELETE FROM sessions')
  await db.pool.query('INSERT INTO sessions(id) VALUES($1)',[session.tenant])
  await applyLive(db.pool,session,{op:'create',input:source('/a','/b')})
})
after(async()=>{
  await http?.close()
  await db?.stop()
  await rm(dir,{recursive:true,maxRetries:3})
})

test('同一授权 · 重复保存、改周期、追踪参数及页内定位不重置基线和已批准工具',async()=>{
  const {id,rev}=await check(91)
  await applyLive(db.pool,session,{op:'approve',id,rev})
  const approved=await check(91)
  for(const path of ['/a','/a#part','/a?utm_campaign=demo']){
    await update({...source(path,'/b'),everyMinutes:15})
    const job=await check(91)
    assert.equal(job.sourceEpoch,approved.sourceEpoch)
    assert.equal(job.approved,approved.approved)
    assert.equal(job.runs[0].reused,true)
    assert.equal(job.runs[0].metrics[0].previous,91)
    assert.deepEqual(job.runs[0].changes,[])
  }
})

for(const [name,paths] of [
  ['交换主次顺序',['/b','/a']],
  ['更换同终点入口',['/c','/b']],
  ['更换查询范围',['/a?line=B','/b']]
] as const)test('变更授权 · '+name+'，重定向终点相同也不能继承旧指标或撤销上次异常',async()=>{
  http.replies.set('/a?line=B',{status:307,body:'',location:sourceRoot+'/real'})
  const before=await check(91)
  await update(source(...paths))
  const after=await check(98)
  assert.equal(after.runs[0].metrics[0].previous,undefined)
  assert.doesNotMatch(after.runs[0].summary,/已回到/)
  assert.ok(after.sourceEpoch)
  assert.equal(after.runs[0].sourceEpoch,after.sourceEpoch)
  assert.deepEqual(after.runs[1],before.runs[0])
  await update(source(...paths))
  const repeated=await check(97)
  assert.equal(repeated.sourceEpoch,after.sourceEpoch)
  assert.equal(repeated.runs[0].metrics[0].previous,98)
})

test('撤下全部网址后重新授权 · 即使新来源未运行也不借用旧数据',async()=>{
  const first=await check(91)
  await update({...source(),notes:'仅保留本地记录，不再读取公开来源。'})
  const removed=await current()
  await update(source('/a','/b'))
  const restored=await check(97)
  assert.notEqual(removed.sourceEpoch,first.sourceEpoch)
  assert.notEqual(removed.sourceEpoch,restored.sourceEpoch)
  assert.equal(restored.runs[0].metrics[0].previous,undefined)
  assert.deepEqual(restored.runs[1],first.runs[0])
})

test('用户明确改为公告页 · 不误报主表缺测',async()=>{
  await check(91)
  await update(source('/notice'))
  const after=await check(98)
  assert.equal(after.runs[0].tool?.kind,'watch')
  assert.match(after.runs[0].evidence[0].excerpt,/例行检修/)
  assert.equal(after.runs[1].metrics[0].value,91)
})
