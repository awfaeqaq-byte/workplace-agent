import assert from 'node:assert/strict'
import {createHash,randomUUID} from 'node:crypto'
import {mkdtempDisposable} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {setTimeout as delay} from 'node:timers/promises'
import type {CompanionAction,CompanionView} from '../shared/companion.ts'
import type {CompanionRecall} from '../shared/companion-recall.ts'
import type {LiveJob} from '../shared/live.ts'
import type {TeamAction} from '../shared/team.ts'
import {workspaceStamp} from '../shared/workspace-stamp.ts'
import {initSchema} from '../server/store.ts'

const iso=(after:number)=>new Date(Date.now()+after).toISOString()
const goal='良品率低于95%时复核'
async function until(predicate:()=>Promise<boolean>){
  for(let i=0;i<300;i++){
    if(await predicate())return
    await delay(20)
  }
  assert.fail('等待本机证据状态变化超时')
}

test('独立时钟、HTTP 与 PostgreSQL · 从用户确认的实际调查追踪建议',{timeout:60_000},async t=>{
  await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-companion-evidence-'))
  for(const key of Object.keys(process.env))if(key.startsWith('NEXUS_'))delete process.env[key]
  Object.assign(process.env,{NEXUS_DATA_DIR:dir.path,NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LIVE_MODEL:'0'})
  const {openCluster,localRoot}=await import('../server/postgres.ts')
  const {createApi}=await import('../server/api.ts')
  const {companionContext}=await import('../server/companion/chat.ts')
  const {tickCompanion}=await import('../server/companion/store.ts')
  assert.equal(localRoot,dir.path)
  const db=await openCluster()
  const {pool}=db
  assert.equal(db.reused,false)
  try{
    await initSchema(pool)
    const app=await createApi(pool,0)
    try{
      const root=await app.listen({host:'127.0.0.1',port:0})
      async function device(team?:TeamAction){
        const signed=await fetch(root+'/v1/session')
        let session=await signed.json()
        let cookie=signed.headers.getSetCookie()[0].split(';')[0]
        const tenant=createHash('sha256').update(cookie.split('=')[1]).digest('hex')
        if(team){
          const joined=await fetch(root+'/v1/team',{method:'POST',body:JSON.stringify(team),headers:{
            cookie,origin:root,'content-type':'application/json','x-session-revision':String(session.rev)}})
          assert.equal(joined.status,200)
          await joined.arrayBuffer()
          cookie+='; '+joined.headers.getSetCookie().find(c=>c.startsWith('nexus_team_'))!.split(';')[0]
          session=await (await fetch(root+'/v1/session',{headers:{cookie}})).json()
          assert.ok(session.team?.device)
        }
        async function call(path:string,data?:object,code=200){
          const response=await fetch(root+'/v1/'+path,{method:data?'POST':'GET',body:JSON.stringify(data),headers:{
            cookie,origin:root,'content-type':'application/json','x-workspace-scope':workspaceStamp({...session,device:session.team?.device}),
            'x-session-revision':String(session.rev)},signal:AbortSignal.timeout(6500),redirect:'error'})
          const value=await response.json()
          assert.equal(response.status,code,path+' '+(value.message??''))
          return value
        }
        const inbox=():Promise<CompanionView>=>call('companion')
        const action=(v:CompanionView,cmd:CompanionAction,code=200):Promise<CompanionView>=>call('companion',{...cmd,rev:v.rev},code)
        const recall=():Promise<CompanionRecall>=>call('companion/recall')
        const context=()=>companionContext(pool,{tenant,actor:session.actor,rev:session.rev},'我的任务')
        const jobs=async():Promise<LiveJob[]> =>(await call('live')).jobs
        const status=async(id:string)=>(await jobs()).find(j=>j.id===id)!
        const follow=async(id:string,action:'accept'|'close'|'reopen'|'reschedule',followAt?:string)=>{
          const j=await status(id)
          await call('live',{op:'case',id,rev:j.rev,key:j.book!.cases[0].key,action,followAt,
            receipt:action==='close'?'私有凭证 CODE-123':undefined})
        }
        const create=async(n:number,followAt:string,description=goal)=>{
          const notes='日期,良品率,维护费\n1,98%,10美元\n2,'+(90-n)+'%,100元'
          const before=new Set((await jobs()).map(j=>j.id))
          const input={goal:description,notes,query:'',urls:[],everyMinutes:1440}
          const created:LiveJob[]=(await call('live',{op:'create',input})).jobs
          const id=created.find(j=>!before.has(j.id))!.id
          await until(async()=>(await status(id)).status==='active')
          const row=await status(id)
          assert.equal(row.book?.cases[0]?.state,'suggested')
          await follow(id,'accept',followAt)
          return id
        }
        const empty=await inbox()
        await action(empty,{op:'configure',settings:{...empty.settings,decisions:true,recall:true}})
        const review=async()=>action(await inbox(),{op:'review'})
        const save=(v:CompanionView,id:string,code=200)=>action(v,{op:'save',id,text:goal,expiresAt:iso(86_400_000)},code)
        return {tenant,device:session.team?.device,call,inbox,action,recall,jobs,status,follow,create,review,save,context}
      }
      await t.test('同一关注方向下两项已确认职责分别可追踪，改期、办结、重开互不遮蔽',async()=>{
        const user=await device()
        const early=iso(3600_000),later=iso(7200_000),last=iso(10800_000)
        const a=await user.create(1,early)
        const b=await user.create(2,later)
        const v=await user.review()
        assert.equal(v.items.length,1)
        assert.equal(v.items[0].citations.length,2)
        assert.equal((await user.recall()).items.length,0)
        await user.save(v,v.items[0].id)
        const rows=async()=> (await user.recall()).items.map(r=>[r.href,r.nextAt])
        const href=(id:string)=>'#/live?job='+id
        assert.deepEqual(await rows(),[[href(a),early],[href(b),later]])
        await user.follow(a,'reschedule',last)
        assert.deepEqual(await rows(),[[href(b),later],[href(a),last]])
        await user.follow(b,'close')
        assert.deepEqual(await rows(),[[href(a),last]])
        await user.follow(b,'reopen',early)
        assert.deepEqual(await rows(),[[href(b),early],[href(a),last]])
        assert.doesNotMatch(JSON.stringify([await user.inbox(),await user.recall()]),/美元|维护费|CODE-123|100元/)
      })

      await t.test('已记住的目标不自动接管新职责，也不能吞掉后来的确认机会',async()=>{
        const user=await device()
        const first=await user.create(1,iso(3600_000))
        const view=await user.review()
        const saved=await user.save(view,view.items[0].id)
        const second=await user.create(2,iso(7200_000))
        const updated=await user.review()
        assert.deepEqual(updated.items.find(i=>i.id===saved.items[0].id),saved.items[0])
        assert.deepEqual((await user.recall()).items.map(i=>i.href),['#/live?job='+first])
        const pending=updated.items.find(i=>i.status==='pending')
        assert.ok(pending)
        assert.ok(pending.citations[0].ref.startsWith(second+':'))
        await user.save(updated,pending.id)
        assert.equal((await user.recall()).items.length,2)
        assert.equal((await user.review()).items.length,2)
        const memory=await user.context()
        assert.deepEqual(memory.refs.map(r=>r.quote),[goal])
        assert.equal(memory.prompt.split(goal).length,2)
        assert.doesNotMatch(JSON.stringify(memory),/维护费|美元|100元|live\?job/)
      })

      await t.test('已经安排稍后提醒的记录只保留原来核对过的来源',async()=>{
        const user=await device()
        await user.create(1,iso(3600_000))
        const v=await user.review()
        const item=v.items[0]
        const scheduled=await user.action(v,{op:'remind',id:item.id,remindAt:iso(3600_000),expiresAt:item.expiresAt})
        const second=await user.create(2,iso(7200_000))
        const updated=await user.review()
        assert.equal(updated.items.length,2)
        assert.deepEqual(updated.items.find(i=>i.id===item.id),scheduled.items[0])
        assert.ok(updated.items.find(i=>!i.remindAt)?.citations[0].ref.startsWith(second+':'))
        assert.deepEqual((await user.recall()).items,[])
      })

      await t.test('本人改写过的摘要与新职责同名时可分别确认，不能任意改成已有内容',async()=>{
        const user=await device()
        const text='良品率低于95%时核对'
        const a=await user.create(1,iso(3600_000))
        const v=await user.review()
        const item=v.items[0]
        await user.action(v,{op:'edit',id:item.id,text,expiresAt:item.expiresAt})
        const b=await user.create(2,iso(7200_000),text)
        const before=await user.review()
        assert.equal(before.items.length,2)
        assert.ok(before.items.find(i=>i.id===item.id)?.citations[0].ref.startsWith(a+':'))
        const second=before.items.find(i=>i.id!==item.id)!
        assert.ok(second.citations[0].ref.startsWith(b+':'))
        const expiresAt=iso(86_400_000)
        const left=await user.action(before,{op:'save',id:item.id,text,expiresAt})
        const both=await user.action(left,{op:'save',id:second.id,text,expiresAt})
        assert.deepEqual((await user.recall()).items.map(i=>i.href),[a,b].map(id=>'#/live?job='+id))
        const edited=await user.action(both,{op:'save',id:item.id,text:goal,expiresAt})
        await user.action(edited,{op:'edit',id:second.id,text:goal,expiresAt},422)
      })

      await t.test('两个后台整理同时到点，首次和追加的跟进都只进入一次',async()=>{
        const user=await device()
        const first=await user.create(1,iso(3600_000))
        const sweep=async()=>{
          const at=Date.parse((await user.inbox()).nextAt!)+1
          await Promise.all([tickCompanion(pool,at),tickCompanion(pool,at)])
          return user.inbox()
        }
        const v=await sweep()
        assert.equal(v.items.length,1)
        assert.equal(v.items[0].citations.length,1)
        await user.save(v,v.items[0].id)
        const second=await user.create(2,iso(7200_000))
        const next=await sweep()
        assert.equal(next.items.length,2)
        assert.ok(next.items.find(item=>item.status==='pending')?.citations[0].ref.startsWith(second+':'))
        assert.deepEqual((await sweep()).items,next.items)
        assert.deepEqual((await user.recall()).items.map(i=>i.href),['#/live?job='+first])
      })

      await t.test('原调查复查发现读数恢复，待核对状态及时更新但不代替本人办结',async()=>{
        const user=await device()
        const followAt=iso(3600_000)
        const id=await user.create(1,followAt)
        const v=await user.review()
        await user.save(v,v.items[0].id)
        const before=await user.recall()
        assert.equal(before.items[0].state,'tracking')
        const notes='日期,良品率,维护费\n1,98%,10美元\n2,99%,100元'
        await user.call('live',{op:'update',id,rev:(await user.status(id)).rev,
          input:{goal,notes,urls:[],query:'',everyMinutes:1440}})
        await until(async()=>(await user.status(id)).status==='active')
        const fresh=await user.status(id)
        assert.match(fresh.runs[0].attention?.text??'',/回到设定范围/)
        assert.equal(fresh.book?.cases[0].state,'tracking')
        const recall=await user.recall()
        assert.deepEqual(recall.items,[{...before.items[0],state:'review'}])
        assert.doesNotMatch(JSON.stringify(recall),/回到设定范围|维护费|99%/)
        await user.follow(id,'close')
        assert.deepEqual((await user.recall()).items,[])
      })

      await t.test('会议自动核查属于会议，其他人的发言不进入本人建议与跨对话记忆',async()=>{
        const user=await device()
        const {room}=await user.call('meetings',{op:'invite',grant:{auto:true,minutes:true,consent:true}})
        const {room:updated}=await user.call('meetings',{op:'caption',id:room.id,rev:room.rev,
          eventId:randomUUID(),text:'李工：我明天下午三点前核对库存。'})
        assert.equal(updated.created,1)
        const id=updated.notes[0].jobId
        await until(async()=>(await user.status(id)).status==='active')
        assert.match((await user.status(id)).book!.cases[0].origin,/^meeting:/)
        const reviewed=await user.review()
        assert.deepEqual(reviewed.items,[])
        const imported=await user.action(reviewed,{op:'recent'})
        assert.deepEqual(imported.items,[])
        assert.deepEqual((await user.recall()).items,[])
        assert.deepEqual((await user.context()).refs,[])
        assert.equal((await user.status(id)).book!.cases[0].state,'tracking')
      })

      await t.test('整理四份有效来源不会挤掉第一份，重复扫描不会重复生成',async()=>{
        const user=await device()
        const jobs=new Set<string>()
        for(let n=1;n<=4;n++)jobs.add(await user.create(n,iso(n*3600_000)))
        const v=await user.review()
        assert.deepEqual(new Set(v.items.flatMap(i=>i.citations.map(c=>c.ref.split(':')[0]))),jobs)
        assert.ok(v.items.every(i=>i.citations.length<=3))
        assert.deepEqual((await user.review()).items,v.items)
      })

      await t.test('用户核对后其中一项来源撤权，旧确认不能静默套用到剩余来源',async()=>{
        const user=await device()
        const first=await user.create(1,iso(3600_000))
        await user.create(2,iso(7200_000))
        const v=await user.review()
        await user.call('live',{op:'revoke',id:first,rev:(await user.status(first)).rev})
        await user.save(v,v.items[0].id,409)
        const fresh=await user.inbox()
        assert.equal(fresh.items[0].status,'pending')
        assert.equal(fresh.items[0].citations.length,1)
        await user.save(fresh,fresh.items[0].id)
        assert.equal((await user.recall()).items.length,1)
      })

      await t.test('同岗两台设备核对同一份证据，撤权、跨岗和过时操作不泄露记录',async()=>{
        const desk=await device({op:'create',actor:'buyer',name:'测试采购组',label:'工作电脑'})
        const mobile=await device({op:'join',code:(await desk.call('team',{op:'pair'})).code,label:'复核手机'})
        const peer=await device({op:'join',code:(await desk.call('team',{op:'invite',actor:'legal'})).code,label:'法务电脑'})
        const a=await desk.create(1,iso(3600_000)),b=await desk.create(2,iso(7200_000))
        const before=await mobile.review()
        assert.deepEqual((await desk.inbox()).items,before.items)
        const id=before.items[0].id
        const saved=await desk.save(before,id)
        await mobile.save(before,id,409)
        assert.deepEqual((await mobile.recall()).items.map(i=>i.href),[a,b].map(j=>'#/live?job='+j))
        assert.deepEqual((await peer.review()).items,[])
        assert.deepEqual((await peer.recall()).items,[])
        await desk.call('team',{op:'revoke',id:mobile.device})
        const denied=[await mobile.call('companion/recall',undefined,401),
          await mobile.call('companion',{op:'withdraw',id,rev:saved.rev},401)]
        assert.doesNotMatch(JSON.stringify(denied),new RegExp([goal,a,b,id].join('|')))
        assert.equal((await desk.recall()).items.length,2)
        await desk.action(saved,{op:'withdraw',id})
        assert.deepEqual((await desk.recall()).items,[])
      })

      await t.test('等待原职责锁时到期的摘要不能留在问答或回顾中',async t=>{
        const user=await device()
        const job=await user.create(1,iso(3600_000))
        const v=await user.review()
        await user.action(v,{op:'save',text:goal,id:v.items[0].id,expiresAt:iso(60_000)})
        assert.equal((await user.context()).refs.length,1)
        t.mock.timers.enable({apis:['Date'],now:Date.now()})
        const lock=await pool.connect()
        let check:Promise<unknown>|undefined
        try{
          await lock.query('BEGIN')
          const held=await lock.query('SELECT pg_backend_pid() AS pid FROM live_jobs WHERE id=$1 FOR UPDATE',[job])
          assert.equal(held.rowCount,1)
          check=Promise.all([user.context(),user.recall()]).then(([memory,recall])=>{
            assert.deepEqual(memory,{prompt:'',pin:'',refs:[]})
            assert.deepEqual(recall.items,[])
          })
          await until(async()=>(await pool.query('SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))',
            [held.rows[0].pid])).rowCount===2)
          t.mock.timers.setTime(Date.now()+120_000)
        }finally{
          await lock.query('ROLLBACK')
          lock.release()
          await check
        }
      })

      for(const operation of ['save','draft'] as const)await t.test('等候收件箱锁跨过有效期，不能沿用旧时刻 '+operation,async t=>{
        const user=await device()
        const text='我会核对返工记录'
        const added=await user.action(await user.inbox(),{op:'add',text})
        const id=added.addedId!
        const prepared=await user.action(added,{op:'draft',id})
        const before=await user.action(prepared,{op:'edit',id,text,expiresAt:iso(60_000)})
        t.mock.timers.enable({apis:['Date'],now:Date.now()})
        const lock=await pool.connect()
        let check:Promise<unknown>|undefined
        try{
          await lock.query('BEGIN')
          const held=await lock.query("SELECT rev FROM flows WHERE scope='companion-director' AND tenant=$1 FOR UPDATE",[user.tenant])
          assert.equal(held.rowCount,1)
          check=operation==='save'?user.action(before,{op:'save',text,id,expiresAt:iso(86_400_000)},409):
            user.call('companion/draft',{...prepared.draft,goal:text},409)
          await until(async()=>!!(await pool.query(`SELECT 1 FROM pg_stat_activity
            WHERE wait_event_type='Lock' AND query LIKE 'SELECT rev,body FROM flows%'`)).rowCount)
          t.mock.timers.setTime(Date.now()+120_000)
        }finally{
          await lock.query('ROLLBACK')
          lock.release()
          await check
        }
        assert.equal((await user.inbox()).items.length,0)
      })
    }finally{await app.close()}
  }finally{await db.stop()}
})
