import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempDisposable} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import Fastify from 'fastify'
import type {Pool} from 'pg'
import type {CompanionView} from '../shared/companion.ts'
import type {CompanionRecall} from '../shared/companion-recall.ts'
import {initSchema,scoped,type Context} from '../server/store.ts'
import {applyLive,initLiveStore} from '../server/live/store.ts'
import {registerCompanion} from '../server/companion/index.ts'
import {day,iso} from '../server/companion/derive.ts'
import {checkCompanionDraft,command} from '../server/companion/store.ts'
import {companionContext} from '../server/companion/chat.ts'
import {recall} from '../server/companion/recall.ts'

async function owner(pool:Pool):Promise<Context>{
  const s:Context={tenant:randomUUID(),actor:'director',rev:1}
  await pool.query('INSERT INTO sessions(id) VALUES($1)',[s.tenant])
  return s
}
async function remember(pool:Pool,s:Context,view:CompanionView,text:string){
  const next=await command(pool,s,{op:'add',text,rev:view.rev})
  return command(pool,s,{op:'save',text,id:next.addedId!,rev:next.rev,expiresAt:iso(Date.now()+day)})
}
async function enable(pool:Pool,s:Context,view:CompanionView){
  return command(pool,s,{op:'configure',rev:view.rev,settings:{...view.settings,recall:true}})
}

test('跨会话回顾只按本岗当次授权投影，不写入收件箱或模型',async t=>{
  await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-recall-test-'))
  process.env.NEXUS_DATA_DIR=dir.path
  const {openCluster,localRoot}=await import('../server/postgres.ts')
  assert.equal(localRoot,dir.path)
  const db=await openCluster()
  assert.equal(db.reused,false)
  const {pool}=db
  try{
    await initSchema(pool)
    await initLiveStore(pool)
    await t.test('接口拒绝过时身份、禁用缓存；只展示已保存内容，撤回、过期、遗忘即时生效',async()=>{
      const s=await owner(pool),other=await owner(pool)
      const text='我喜欢回答先给结论'
      let v=await remember(pool,s,await command(pool,s),text)
      const saved=v.items[0]
      assert.equal((await recall(pool,s)).enabled,true)
      v=await command(pool,s,{op:'configure',rev:v.rev,settings:{...v.settings,recall:false}})
      assert.equal((await recall(pool,s)).enabled,false)
      assert.deepEqual((await recall(pool,s)).items,[])
      v=await enable(pool,s,v)
      v=await command(pool,s,{op:'add',text:'我想了解机械臂报价',rev:v.rev})
      v=await command(pool,s,{op:'add',text:'我要复核供应商交期',rev:v.rev})
      const app=Fastify()
      try{
        await registerCompanion(app,pool,async()=>s)
        const url='/v1/companion/recall'
        assert.equal((await app.inject({url})).statusCode,409)
        const result=await app.inject({url,headers:{'x-session-revision':'1'}})
        assert.equal(result.statusCode,200)
        assert.match(result.headers['cache-control'] as string,/no-store/)
        const body=result.json<CompanionRecall>()
        assert.equal(body.enabled,true)
        assert.deepEqual(body.items,[{id:saved.id,kind:'preference',state:'preference',text,
          expiresAt:saved.expiresAt,href:'#/companion?tab=saved'}])
        assert.doesNotMatch(result.body,/机械臂|供应商|citations|registration|fingerprint/)
      }finally{await app.close()}
      assert.deepEqual((await recall(pool,other)).items,[])
      assert.deepEqual((await recall(pool,s,Date.parse(saved.expiresAt))).items,[])
      v=await command(pool,s,{op:'withdraw',rev:v.rev,id:saved.id})
      assert.deepEqual((await recall(pool,s)).items,[])
      v=await command(pool,s,{op:'save',rev:v.rev,id:saved.id,text,expiresAt:saved.expiresAt})
      v=await command(pool,s,{op:'configure',rev:v.rev,settings:{...v.settings,recall:false}})
      assert.deepEqual((await recall(pool,s)).items,[])
      v=await enable(pool,s,v)
      assert.equal((await recall(pool,s)).items.length,1)
      await pool.query("UPDATE sessions SET actor='lin',rev=2 WHERE id=$1",[s.tenant])
      await assert.rejects(recall(pool,s),/身份/)
      assert.deepEqual((await recall(pool,{...s,actor:'lin',rev:2})).items,[])
      await pool.query("UPDATE sessions SET actor='director',rev=3 WHERE id=$1",[s.tenant])
      const original={...s,rev:3}
      assert.equal((await recall(pool,original)).items[0].text,text)
      await command(pool,original,{op:'forget',rev:v.rev,id:saved.id})
      assert.deepEqual((await recall(pool,original)).items,[])
    })
    await t.test('保留原话，按回执核对复查时间；未建、暂停、改题与删除均不能伪造执行进度',async()=>{
      const s=await owner(pool)
      const text='我要核对机械臂报价'
      let v=await remember(pool,s,await enable(pool,s,await command(pool,s)),text)
      const {id}=v.items[0]
      v=await command(pool,s,{op:'draft',id,rev:v.rev})
      const {key}=await checkCompanionDraft(pool,s,v.draft!,text)
      const before=await companionContext(pool,s,'我的待办')
      assert.equal((await recall(pool,s)).items[0].state,'open')
      const reviewAt=iso(Date.now()+3600_000)
      const input={goal:text,urls:[],query:'',notes:'受限笔记内容',everyMinutes:60,reviewAt}
      const job=(await applyLive(pool,s,{op:'create',key,input})).jobs[0]
      const [active]=(await recall(pool,s)).items
      assert.equal(active.href,'#/live?job='+job.id)
      assert.equal(active.state,'tracking')
      assert.equal(active.nextAt,reviewAt)
      assert.equal((await recall(pool,s,Date.parse(reviewAt))).items[0].state,'due')
      assert.doesNotMatch(JSON.stringify(active),/受限笔记|registration|fingerprint/)
      await scoped(pool,s,'live-director',async c=>{
        await c.query('UPDATE live_jobs SET body=$1 WHERE id=$2',[{...job,status:'failed',error:'保密错误'},job.id])
      })
      const review=await recall(pool,s)
      assert.equal(review.items[0].state,'review')
      assert.doesNotMatch(JSON.stringify(review),/保密错误/)
      const paused=(await applyLive(pool,s,{op:'pause',id:job.id,rev:job.rev})).jobs[0]
      assert.deepEqual((await recall(pool,s)).items,[])
      assert.deepEqual(await companionContext(pool,s,'我的待办'),before)
      const update=(await applyLive(pool,s,{op:'update',input:{...input,goal:'核对其他事项'},id:job.id,rev:paused.rev})).jobs[0]
      const resumed=(await applyLive(pool,s,{op:'resume',id:job.id,rev:update.rev})).jobs[0]
      assert.deepEqual((await recall(pool,s)).items,[])
      await applyLive(pool,s,{op:'delete',id:job.id,rev:resumed.rev})
      assert.deepEqual((await recall(pool,s)).items,[])
      assert.deepEqual(await companionContext(pool,s,'我的待办'),before)
    })
    await t.test('已接受事项只延续尚未办结的引用，改期、办结、重开及撤权按原职责生效',async()=>{
      const s=await owner(pool)
      let v=await enable(pool,s,await command(pool,s))
      const goal='核对配送计划',key=randomUUID(),stamp=iso(Date.now())
      const input={goal,urls:[],query:'',notes:'受限笔记',everyMinutes:60}
      let job=(await applyLive(pool,s,{op:'create',input})).jobs[0]
      const followAt=iso(Date.now()+60_000)
      const mission={goal,key,origin:'audit',proposedAt:stamp,expiresAt:iso(Date.now()+day),state:'tracking',changedAt:stamp,followAt,title:'敏感标题',basis:['内部依据']}
      await scoped(pool,s,'live-director',async c=>{
        await c.query('UPDATE live_jobs SET body=$1 WHERE id=$2',[{...job,status:'active',
          book:{checks:1,silent:0,pinned:'',entries:[],cases:[mission]}},job.id])
      })
      v=await command(pool,s,{op:'recent',rev:v.rev},{id:'',rev:0,turns:[]})
      assert.deepEqual((await recall(pool,s)).items,[])
      v=await command(pool,s,{op:'save',id:v.items[0].id,rev:v.rev,text:goal,expiresAt:iso(Date.now()+day)})
      const [item]=(await recall(pool,s)).items
      assert.equal(item.state,'tracking')
      assert.equal(item.nextAt,followAt)
      assert.equal(item.kind,'decision')
      assert.equal(item.href,'#/live?job='+job.id)
      assert.doesNotMatch(JSON.stringify(item),/敏感标题|受限笔记|内部依据|citations/)
      assert.equal((await recall(pool,s,Date.parse(followAt))).items[0].state,'due')
      const later=iso(Date.now()+120_000)
      job=(await applyLive(pool,s,{op:'case',id:job.id,rev:job.rev,key,action:'reschedule',followAt:later})).jobs[0]
      assert.equal((await recall(pool,s)).items[0].nextAt,later)
      job=(await applyLive(pool,s,{op:'case',id:job.id,rev:job.rev,key,action:'close',receipt:'凭证不外发'})).jobs[0]
      assert.deepEqual((await recall(pool,s)).items,[])
      assert.equal((await command(pool,s)).items[0].status,'saved')
      job=(await applyLive(pool,s,{op:'case',id:job.id,rev:job.rev,key,action:'reopen',followAt:later})).jobs[0]
      assert.equal((await recall(pool,s)).items[0].nextAt,later)
      await applyLive(pool,s,{op:'revoke',id:job.id,rev:job.rev})
      assert.deepEqual((await recall(pool,s)).items,[])
    })
    await t.test('同一职责只出现一次，复查优先于无时限条目，办结不误报为未完成',async()=>{
      const s=await owner(pool)
      const goal='我要确认本周仓储成本'
      let v=await remember(pool,s,await enable(pool,s,await command(pool,s)),goal)
      const draft=(await command(pool,s,{op:'draft',id:v.items[0].id,rev:v.rev})).draft!
      const {key}=await checkCompanionDraft(pool,s,draft,goal)
      const input={goal,urls:[],query:'',notes:'仅供本岗查看',everyMinutes:60}
      const job=(await applyLive(pool,s,{op:'create',key,input})).jobs[0]
      const stamp=iso(Date.now()),followAt=iso(Date.now()+60_000)
      const mission={goal,key:randomUUID(),origin:'audit',proposedAt:stamp,expiresAt:iso(Date.now()+day),
        state:'tracking',changedAt:stamp,followAt,title:'内部标题',basis:[]}
      await scoped(pool,s,'live-director',async c=>{
        await c.query('UPDATE live_jobs SET body=$1 WHERE id=$2',[{...job,status:'active',
          book:{checks:1,silent:0,pinned:'',entries:[],cases:[mission]}},job.id])
      })
      v=await command(pool,s,{op:'recent',rev:v.rev},{id:'',rev:0,turns:[]})
      assert.equal(v.items[0].kind,'decision')
      v=await command(pool,s,{op:'save',id:v.items[0].id,rev:v.rev,text:goal,expiresAt:iso(Date.now()+day)})
      assert.equal((await recall(pool,s)).items.length,1)
      for(let i=1;i<=12;i++)v=await remember(pool,s,v,'我喜欢报告采用格式'+i)
      const data=await recall(pool,s,Date.parse(followAt))
      assert.equal(data.truncated,true)
      assert.equal(data.items.length,12)
      assert.equal(data.items[0].state,'due')
      assert.equal(data.items[0].text,goal)
      assert.equal(data.items.filter(i=>i.text===goal).length,1)
      await applyLive(pool,s,{op:'case',id:job.id,rev:job.rev,key:mission.key,action:'close',receipt:'已按清单复核'})
      const done=await recall(pool,s)
      assert.equal(done.truncated,false)
      assert.equal(done.items.every(i=>i.kind==='preference'),true)
      assert.equal((await command(pool,s)).rev,v.rev)
    })
  }finally{await db.stop()}
})
