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
import {reviewFeed,reviewBriefing} from '../server/review-feed.ts'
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
      {...result(5),receipt:'notice',changes:['私有变更'],discovery:{equipmentReview:{items:[{quoteState:'conflict',group:'私密机组'}]}}},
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
    const report=async()=>reviewBriefing(pool,user,Date.parse(stamp(140)))
    const brief=await report()
    assert.equal(brief.actor,'lin')
    assert.equal(brief.at,stamp(140))
    assert.equal(brief.start,stamp(140-1440))
    assert.equal(brief.more,false)
    assert.equal(brief.subjects.length,6)
    assert.equal(brief.subjects.filter(x=>x.capped).length,4)
    assert.equal(brief.subjects.reduce((n,x)=>n+x.rounds.length,0),48)
    const bid=brief.subjects.find(x=>x.id===live)!
    assert.equal(bid.rounds[0].limited,true)
    assert.equal(bid.rounds[1].at,stamp(5))
    assert.equal(bid.rounds[1].decision,'notice')
    assert.equal(bid.rounds[1].topic,'quoteConflict')
    assert.equal(brief.subjects.find(x=>x.id===watch)?.rounds[0].decision,'due')
    assert.doesNotMatch(JSON.stringify(brief),/私密|私有|内部摘录|已撤销|其他工作区|其他岗位|已停用|已暂停|团队信息|负责人电话|digest|version/)
    const stale=await addLive('更新后报价',[
      {...result(1),goal:'旧版内容不能被重新归类',receipt:'notice'},
      {...result(0),goal:'更新后报价',sourceEpoch:'旧文件版本',receipt:'notice'}])
    const invalid=await addLive('本次未能完成',[],'failed')
    const pending=await addLive('等待首次核查',[],'queued')
    const edge=await addLive('边界核对',[
      {...result(141),receipt:'notice'},{...result(140),receipt:'initial'},
      {...result(141-1440),receipt:'quiet'},{...result(140-1440),receipt:'notice'}])
    const {subjects}=await report()
    assert.equal(subjects.find(x=>x.id===stale)?.prior,2)
    assert.equal(subjects.find(x=>x.id===stale)?.rounds.length,0)
    assert.doesNotMatch(JSON.stringify(subjects),/旧版内容|旧文件版本/)
    assert.equal(subjects.find(x=>x.id===invalid)?.state,'failed')
    assert.equal(subjects.find(x=>x.id===pending)?.state,'busy')
    assert.deepEqual(subjects.find(x=>x.id===edge)?.rounds.map(r=>r.at),[stamp(140),stamp(141-1440)])
    const later=await reviewBriefing(pool,user,Date.parse(stamp(2000)))
    assert.ok(later.subjects.every(x=>!x.capped&&!x.rounds.length))
    const yesterday=await reviewBriefing(pool,user,Date.parse(stamp(1440)),'yesterday','UTC')
    assert.equal(yesterday.start,'2026-12-24T00:00:00.000Z')
    assert.equal(yesterday.at,'2026-12-24T23:59:59.999Z')
    assert.deepEqual(yesterday.subjects.find(x=>x.id===edge)?.rounds.map(r=>r.at),[stamp(141),stamp(140)])
    const boundary=await addLive('跨日复查',[-601,-600,600,601,1319,1320].map(i=>result(i)))
    const night=await reviewBriefing(pool,user,Date.parse(stamp(1440)),'night','UTC')
    assert.deepEqual(night.subjects.find(x=>x.id===boundary)?.rounds.map(v=>v.at),[stamp(1319),stamp(601),stamp(600)])
    const current=await reviewBriefing(pool,user,Date.parse(stamp(1440)),'today','UTC')
    assert.deepEqual(current.subjects.find(x=>x.id===boundary)?.rounds.map(v=>v.at),[stamp(1320),stamp(1319)])
    const previous=await reviewBriefing(pool,user,Date.parse(stamp(140)),'yesterday','UTC')
    assert.equal(previous.subjects.filter(x=>x.capped&&!x.rounds.length).length,4)
    assert.deepEqual(previous.subjects.find(x=>x.id===boundary)?.rounds.map(v=>v.at),[stamp(-601)])
    const topics={
      due:{reviewAt:stamp(13)},bidResult:{bid:{state:'result'}},bidCandidate:{bid:{state:'candidate'}},
      bidHold:{bid:{state:'withdrawn'}},policyDraft:{policy:{stage:'draft'}},policyHold:{policy:{stage:'expired'}},
      policy:{policy:{stage:'dated'}},crm:{discovery:{crm:{contact:'私密客户名字'}}},
      equipment:{discovery:{equipmentReview:{items:[{quoteState:'missing'}]}}},
      estimate:{discovery:{economics:{mode:'estimate',monthlySavings:864312}}},
      gap:{discovery:{economics:{mode:'partial'}}},recheck:{reassessment:'私密补充信息'},
      signal:{discovery:{signals:[{state:'unusual'}]}},recovered:{discovery:{signals:[{state:'recovered'}]}},
      web:{research:{steps:['私密查询词']}}
    }
    for(const [label,flags] of Object.entries(topics))await addLive('subject-'+label,[{...result(32),...flags}])
    const activity=(await report()).subjects.filter(r=>r.title.startsWith('subject-'))
    assert.equal(activity.length,Object.keys(topics).length)
    for(const v of activity)assert.equal(v.rounds[0].topic,v.title.slice(8))
    assert.doesNotMatch(JSON.stringify(activity),/私密|864312|monthlySavings|steps/)
    await assert.rejects(reviewBriefing(pool,{...user,rev:2}),/身份已切换/)
    await assert.rejects(reviewBriefing(pool,{...user,actor:'status'}),/不能读取/)
  }finally{await db.stop()}
})
