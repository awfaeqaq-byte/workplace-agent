import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempDisposable} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {initSchema,type Context} from '../server/store.ts'
import {initStudio} from '../server/kernel/store.ts'
import {initLiveStore} from '../server/live/store.ts'
import {rememberRun} from '../server/live/notebook.ts'
import {reviewFeed} from '../server/review-feed.ts'
import type {LiveJob,LiveRun} from '../shared/live.ts'

const stamp=(i:number)=>new Date(Date.UTC(2026,11,24,10,i)).toISOString()
function result(i:number):LiveRun{
  return {at:stamp(i),summary:'内部摘录',findings:[],next:[],changes:[],evidence:[],metrics:[],trace:[],warnings:[],reused:false}
}

test('后台记录 · 已处理的提醒仍按产生时的事实记账，不把上一轮延续的提醒当成新通知',()=>{
  const job:LiveJob={id:randomUUID(),rev:1,goal:'检查报价',notes:'',urls:[],query:'',everyMinutes:60,
    createdAt:stamp(0),runs:[],status:'active',nextAt:stamp(9)}
  const record=(run:LiveRun)=>{
    rememberRun(job,run)
    job.runs.unshift(run)
    return run
  }
  assert.equal(record(result(0)).receipt,'initial')
  const alarm=record({...result(1),signal:'price',attention:{at:stamp(1),text:'私有提醒'}})
  assert.equal(alarm.receipt,'notice')
  const repeated=record({...result(2),signal:'price'})
  assert.equal(repeated.attention?.at,alarm.at)
  assert.equal(repeated.receipt,'quiet')
  delete alarm.attention
  assert.equal(alarm.receipt,'notice')
  assert.equal(job.book?.silent,1)
})

test('后台记录 · 两种来源按核对时间排列，只发本岗必要元数据，排除撤销、过期身份和其他设备',async()=>{
  await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-review-feed-'))
  Object.assign(process.env,{NEXUS_DATA_DIR:dir.path,NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LIVE_MODEL:'0'})
  const {openCluster,localRoot}=await import('../server/postgres.ts')
  assert.equal(localRoot,dir.path)
  const db=await openCluster()
  try{
    const pool=db.pool
    await initSchema(pool);await initStudio(pool);await initLiveStore(pool)
    const user:Context={tenant:randomUUID(),actor:'lin',rev:1}
    const other:Context={...user,tenant:randomUUID()}
    await pool.query("INSERT INTO sessions (id,actor,rev) VALUES($1,'lin',1),($2,'lin',1)",[user.tenant,other.tenant])
    async function addLive(goal:string,runs:object[],status='active',s=user){
      const id=randomUUID()
      await pool.query('INSERT INTO live_jobs (id,tenant,scope,body) VALUES ($1,$2,$3,$4)',
        [id,s.tenant,'live-'+s.actor,{id,goal,status,runs,notes:'未授权私密笔记'}])
      return id
    }
    async function addWatch(title:string,status='waiting',s=user){
      const id=randomUUID(),history=[
        {at:stamp(6),trigger:'due',changed:false},
        {at:stamp(4),trigger:'file',changed:true},
        {at:stamp(2),trigger:'interval',changed:false},
        {at:stamp(0),trigger:'initial',changed:false}]
      await pool.query('INSERT INTO studio_watches (id,tenant,scope,identity,body,request,digest,version) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
        [id,s.tenant,'studio-'+s.actor,s,{id,skillName:title,name:'私密文件.csv',output:'私密结果',status,
          history:history.map(v=>({...v,digest:'私密内容',version:randomUUID()}))},randomUUID(),'fixture',randomUUID()])
      return id
    }
    const live=await addLive('采购询价',[
      {...result(7),receipt:'quiet',warnings:['私密网址失效']},
      {...result(5),receipt:'notice',changes:['私有变更']},
      {...result(3),attention:{at:stamp(3),text:'负责人电话'}},result(1)])
    const watch=await addWatch('产线汇总')
    await addWatch('已停用工具','stopped')
    await addWatch('团队信息','waiting',other)
    await addLive('已撤销',[result(9)],'revoked')
    await addLive('已暂停',[result(11)],'paused')
    await addLive('其他岗位',[result(20)],'active',{...user,actor:'legal'})
    await addLive('其他工作区',[result(21)],'active',other)
    const data=await reviewFeed(pool,user)
    assert.equal(data.actor,'lin')
    assert.equal(data.more,false)
    assert.deepEqual(data.entries.map(v=>v.at),[7,6,5,4,3,2,1,0].map(stamp))
    assert.deepEqual(data.entries.map(v=>v.decision),['quiet','due','notice','notice','notice','quiet','record','initial'])
    assert.deepEqual(data.entries.map(v=>v.changed),[false,false,true,true,false,false,false,false])
    assert.ok(data.entries[0].limited)
    assert.equal(data.entries[0].id,live)
    assert.equal(data.entries[1].id,watch)
    assert.doesNotMatch(JSON.stringify(data),/私密|私有|内部摘录|已撤销|其他工作区|其他岗位|已停用|已暂停|团队信息|负责人电话|digest|version/)
    await assert.rejects(reviewFeed(pool,{...user,rev:2}),/身份已切换/)
    await assert.rejects(reviewFeed(pool,{...user,actor:'guest'}),/不能读取/)
    for(let i=0;i<4;i++)await addLive('保留的近期记录',Array.from({length:10},(_,j)=>result(100+j+i*10)))
    const recent=await reviewFeed(pool,user)
    assert.equal(recent.more,true)
    assert.equal(recent.entries.length,30)
    assert.equal(recent.entries.at(-1)?.at,stamp(110))
  }finally{await db.stop()}
})
