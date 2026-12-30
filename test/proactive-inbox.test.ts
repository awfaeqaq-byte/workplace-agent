import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempDisposable} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import Fastify from 'fastify'
import {initWorkFiles} from '../server/agent/files.ts'
import {blank,collect,day,derive,digest,forget,fromDecision,iso,suggestedReminder} from '../server/companion/derive.ts'
import {badge,command,tickCompanion} from '../server/companion/store.ts'
import {initStudio} from '../server/kernel/store.ts'
import {registerHandoff} from '../server/live/handoff.ts'
import {initLiveStore} from '../server/live/store.ts'
import {initSchema,type Context} from '../server/store.ts'
import {today} from '../server/today.ts'

const first=new Date(2027,0,3,14).getTime()
const second=new Date(2027,0,4,14).getTime()
const text='明天上午九点提醒我核对库存'
const note=(at:number,quote=text)=>derive({source:'note',ref:randomUUID(),at:iso(at),quote})!

test('同一句相对时间按各自发言日解析，重扫和同一时点的补充不复制提醒',()=>{
  const book=blank()
  const a=note(first),b=note(second)
  const old=collect(book,a,first)!
  old.remindAt=iso(new Date(2027,0,4,9).getTime())
  const current=collect(book,b,second)!
  assert.notEqual(old.id,current.id)
  assert.equal(suggestedReminder(current,second),iso(new Date(2027,0,5,9).getTime()))
  assert.equal(collect(book,a,second)?.id,old.id)
  assert.equal(collect(book,b,second)?.id,current.id)
  assert.equal(collect(book,note(second+60_000),second+60_000)?.id,current.id)
  assert.equal(old.citations.length,1)
  assert.equal(current.citations.length,2)
  assert.equal(book.entries.length,2)
  const weekly=blank(),quote='我会在下周一上午九点核对材料'
  const early=collect(weekly,note(second,quote),second)!
  assert.equal(collect(weekly,note(second+day,quote),second+day)?.id,early.id)
})

test('保留旧版忽略期，原文无明确时刻时仍按主题归并',()=>{
  const book=blank()
  book.ignored=[{key:digest('task|'+text),until:iso(second)}]
  assert.equal(collect(book,note(first),first),undefined)
  assert.ok(collect(book,note(second),second))
  const vague='我会明天核对合同'
  const item=collect(book,note(first,vague),first)!
  assert.equal(collect(book,note(second,vague),second)?.id,item.id)
  assert.equal(suggestedReminder(item,second),undefined)
})

test('忽略仅作用于本次明确时点或本批跟进来源，不误伤后来的同名事项',()=>{
  const book=blank()
  const a=note(first)
  forget(book,collect(book,a,first)!,first)
  assert.equal(collect(book,a,second),undefined)
  assert.ok(collect(book,note(second),second))
  const goal='跟进产线良品率'
  const decision=()=>fromDecision({id:randomUUID(),key:randomUUID(),goal,changedAt:iso(second)})!
  const left=decision(),right=decision()
  const merged=collect(book,left,second)!
  assert.equal(collect(book,right,second)?.id,merged.id)
  forget(book,merged,second)
  assert.equal(collect(book,left,second),undefined)
  assert.equal(collect(book,right,second),undefined)
  assert.ok(collect(book,decision(),second))
  assert.doesNotMatch(JSON.stringify(book.ignored),new RegExp([goal,text,left.citation.ref,right.citation.ref].join('|')))
})

test('独立 PG · 空整理、同名提醒和工作台时间',{timeout:45_000},async t=>{
  await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-proactive-inbox-'))
  process.env.NEXUS_DATA_DIR=dir.path
  const {openCluster,localRoot}=await import('../server/postgres.ts')
  assert.equal(localRoot,dir.path)
  const db=await openCluster()
  const {pool}=db
  const owner=async()=>{
    const s:Context={actor:'director',tenant:randomUUID(),rev:1}
    await pool.query('INSERT INTO sessions(id) VALUES ($1)',[s.tenant])
    return s
  }
  const app=Fastify()
  try{
    await initSchema(pool)
    await initLiveStore(pool)
    await initStudio(pool)
    await initWorkFiles(pool)
    await registerHandoff(app,pool,owner)
    await t.test('同文不同日期可以分别确认，旧的排期不吞掉新问题',async()=>{
      const s=await owner()
      let v=await command(pool,s,{op:'add',rev:0,text},undefined,first)
      const old=v.items[0]
      v=await command(pool,s,{op:'remind',rev:v.rev,id:old.id,remindAt:old.suggestedAt!,expiresAt:old.expiresAt},undefined,first)
      v=await command(pool,s,{op:'add',rev:v.rev,text},undefined,second)
      assert.equal(v.items.length,2)
      const fresh=v.items.find(i=>i.id!==old.id)!
      assert.ok(fresh.suggestedAt)
      for(const id of [fresh.id,old.id]){
        v=await command(pool,s,{op:'save',rev:v.rev,text,id,expiresAt:iso(second+day)},undefined,second)
      }
      assert.deepEqual(v.items.map(i=>i.status),['saved','saved'])
    })
    const configure=async(s:Context,now:number,from='20:00')=>command(pool,s,{op:'configure',rev:0,
      settings:{...blank().settings,from,quiet:false,decisions:true}},undefined,now)
    await t.test('并发空整理只推进检查时间，保留编辑中的版本。新增依据仍触发冲突保护',async()=>{
      const s=await owner()
      const at=Date.now()-day
      const v=await configure(s,at)
      const due=Date.parse(v.nextAt!)
      await Promise.all([tickCompanion(pool,due),tickCompanion(pool,due)])
      const quiet=await command(pool,s,undefined,undefined,due)
      assert.equal(quiet.lastAt,iso(due))
      assert.ok(Date.parse(quiet.nextAt!)>due)
      assert.equal(quiet.rev,v.rev)
      const edit=await command(pool,s,{op:'add',rev:v.rev,text:'我会核对报价'},undefined,due)
      const goal='核实设备交期'
      const mission={key:randomUUID(),goal,state:'tracking',changedAt:iso(due+1)}
      await pool.query("INSERT INTO live_jobs(id,scope,tenant,body) VALUES ($1,'live-director',$2,$3)",
        [randomUUID(),s.tenant,{goal,status:'active',book:{cases:[mission]}}])
      const next=Date.parse(quiet.nextAt!)
      await tickCompanion(pool,next)
      const changed=await command(pool,s,undefined,undefined,next)
      assert.equal(changed.rev,edit.rev+1)
      assert.equal(changed.items[0].text,goal)
      await assert.rejects(command(pool,s,{op:'clear',rev:edit.rev}),{statusCode:409})
    })
    await t.test('工作台使用建议或约定到期时间，后台检查不会把旧提醒置顶或暴露内容',async()=>{
      const s=await owner()
      const at=Date.now()-3_600_000
      const v=await configure(s,at)
      const added=await command(pool,s,{op:'add',rev:v.rev,text},undefined,at)
      const read=async()=>(await today(pool,s,undefined,async()=>[])).focus.find(i=>i.area==='companion')
      assert.equal((await read())?.at,iso(at))
      const item=added.items[0]
      const remindAt=iso(at+180_000)
      await command(pool,s,{op:'remind',rev:added.rev,id:item.id,remindAt,expiresAt:item.expiresAt},undefined,at)
      await tickCompanion(pool,Date.parse(v.nextAt!))
      const active=await read()
      assert.equal(active?.at,remindAt)
      assert.doesNotMatch(JSON.stringify(active),/核对库存/)
      assert.equal((await badge(pool,s)).count,1)
    })
    await t.test('已过期的调查建议不再转成新通知。改题后的首轮检查也不沿用旧结果',async()=>{
      const s=await owner()
      const now=Date.now(),proposedAt=iso(now-4*day),checked=iso(now-10_000)
      const job=randomUUID(),goal='跟进本月辅料'
      const old={key:'private',state:'suggested',goal,proposedAt,expiresAt:iso(now-day)}
      const run={goal,at:checked,attention:{at:proposedAt}}
      const row={goal,status:'active',createdAt:proposedAt,book:{cases:[old],checks:2},runs:[run]}
      await pool.query("INSERT INTO live_jobs(id,scope,tenant,body) VALUES ($1,'live-director',$2,$3)",[job,s.tenant,row])
      const read=()=>today(pool,s,undefined,async()=>[])
      const expired=await read()
      assert.deepEqual(expired.focus,[])
      assert.equal(expired.history.length,1)
      const update=()=>pool.query('UPDATE live_jobs SET body=$1 WHERE id=$2',[row,job])
      run.attention.at=checked
      await update()
      assert.equal((await read()).focus[0].readStamp,checked,'新的独立提醒仍然保留')
      row.status='queued'
      row.goal='核对新项目'
      old.expiresAt=iso(now+day)
      await update()
      const queued=await read()
      assert.equal(queued.running[0].title,row.goal)
      assert.deepEqual(queued.focus,[])
      assert.deepEqual(queued.history,[])
      const followAt=iso(now-30_000)
      const tracking={...old,state:'tracking',followAt}
      const rebound={...row,goal,sourceEpoch:'replacement',book:{cases:[tracking],checks:2}}
      await pool.query('UPDATE live_jobs SET body=$1 WHERE id=$2',[rebound,job])
      const due=await read()
      assert.deepEqual(due.history,[])
      assert.equal(due.focus[0].level,'verify')
      assert.equal(due.focus[0].at,followAt,'仍按本人约定的时间展示到期事项')
    })
    await t.test('关闭时停止领取，单个收件箱异常不阻断同轮的其他岗位，失败项下轮可恢复',async()=>{
      // Keep this due batch earlier than the other test owners' first scan.
      const a=await owner(),b=await owner(),at=Math.min(first,Date.now())-10*day
      const v=await configure(a,at,'20:01')
      await configure(b,at)
      const now=Date.parse(v.nextAt!)
      const last=async(s:Context)=>(await command(pool,s,undefined,undefined,now)).lastAt
      await tickCompanion(pool,now,AbortSignal.abort())
      assert.equal(await last(a),undefined)
      assert.equal(await last(b),undefined)
      await pool.query(`
        CREATE FUNCTION test_unavailable() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'synthetic failure'; END $$;
        CREATE TRIGGER test_unavailable BEFORE UPDATE ON flows FOR EACH ROW
        WHEN (OLD.body#>>'{settings,from}'='20:01') EXECUTE FUNCTION test_unavailable()`)
      try{
        await assert.rejects(tickCompanion(pool,now))
        assert.equal(await last(a),undefined)
        assert.equal(await last(b),iso(now))
      }finally{await pool.query('DROP TRIGGER test_unavailable ON flows')}
      await tickCompanion(pool,now+1)
      assert.equal(await last(a),iso(now+1))
      assert.equal(await last(b),iso(now))
      const stop=new AbortController()
      const later=now+600_000
      await tickCompanion(pool,later,stop.signal,()=>stop.abort())
      assert.equal((await Promise.all([last(a),last(b)])).filter(v=>v===iso(later)).length,1)
      await tickCompanion(pool,later)
      assert.equal(await last(a),iso(later))
      assert.equal(await last(b),iso(later))
    })
  }finally{
    await app.close()
    await db.stop()
  }
})
