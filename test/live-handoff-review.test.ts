import assert from 'node:assert/strict'
import {mkdtempDisposable} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {setTimeout as wait} from 'node:timers/promises'
import {initSchema} from '../server/store.ts'
import type {LiveJob} from '../shared/live.ts'
import type {Ticket} from '../shared/handoff.ts'

const stamp=(t:Pick<Ticket,'id'|'rev'>)=>({id:t.id,rev:t.rev})

test('答复复核 · 两个独立岗位提交一次，原岗关页也自动复算，答复不会进入调查历史或第三方工作区',async()=>{
  await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-reply-api-'))
  for(const key of Object.keys(process.env))if(key.startsWith('NEXUS_'))delete process.env[key]
  Object.assign(process.env,{NEXUS_DATA_DIR:dir.path,NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LIVE_MODEL:'0'})
  const {openCluster,localRoot}=await import('../server/postgres.ts')
  const {createApi}=await import('../server/api.ts')
  assert.equal(localRoot,dir.path)
  const db=await openCluster()
  assert.equal(db.reused,false)
  const {pool}=db
  await initSchema(pool)
  const app=await createApi(pool,0)
  try{
    const user=async()=>{
      const cookies:Record<string,string>={}
      let rev=1
      const api=async(path:string,data?:object,expected=200)=>{
        const r=await app.inject({url:'/v1/'+path,method:data?'POST':'GET',cookies,payload:data,
          headers:{'x-session-revision':String(rev),host:'127.0.0.1:17777'}})
        assert.equal(r.statusCode,expected,path)
        for(const cookie of r.cookies)cookies[cookie.name]=cookie.value
        if(path==='session')rev=r.json().rev
        return r.json()
      }
      await api('session')
      const login=async(data:object)=>{await api('team',data);return api('session')}
      return {api,login,handoff:(data?:object,status=200)=>api('live/handoffs',data,status)}
    }
    const owner=await user(),legal=await user(),outsider=await user()
    await owner.login({op:'create',actor:'lin',name:'销售跟进',label:'销售设备'})
    await outsider.login({op:'create',actor:'lin',name:'另一团队',label:'外部销售'})
    const {code}=await owner.api('team',{op:'invite',actor:'legal'})
    await legal.login({op:'join',label:'法务设备',code})
    const input={goal:'核实分批交付与当前交期',notes:'合同约定周五前交付。销售底稿不外传。',query:'',urls:[],everyMinutes:60}
    const current=async():Promise<LiveJob>=>(await owner.api('live')).jobs[0]
    await owner.api('live',{op:'create',input})
    for(let i=0;i<120&&(await current()).status!=='active';i++)await wait(50)
    const job=await current()
    assert.equal(job.book?.checks,1)
    const p=(await owner.handoff({op:'preview',job:job.id,revision:job.rev,recipient:'legal',hours:24,
      question:'允许分批交货，是否能延到周一？',excerpt:'合同约定周五前交付。'})).preview
    const sent=(await owner.handoff({op:'send',...stamp(p),confirmed:true})).tickets[0]
    const accepted=(await legal.handoff({op:'accept',...stamp(sent)})).tickets[0]
    const reply='允许分批交付，延期需书面批准。仅供销售核对。'
    const submit={op:'reply',...stamp(accepted),reply,confirmed:true}
    const responded=(await legal.handoff(submit)).tickets[0]
    await legal.handoff(submit,409)
    assert.equal(responded.review,undefined)
    assert.equal(responded.job,undefined)
    for(let i=0;i<100;i++){
      const {rows}=await pool.query("SELECT jsonb_array_length(body->'runs') AS n FROM live_jobs WHERE id=$1",[job.id])
      if(rows[0].n>1)break
      await wait(40)
    }
    const checked=await current()
    assert.equal(checked.book?.checks,2,'岗位答复应唤醒原职责，无需手动执行')
    assert.equal(checked.nextAt,job.nextAt,'不得推迟原复查时间')
    assert.equal(checked.runs.length,2)
    assert.match(checked.runs[0].trace.join(' '),/岗位答复/)
    assert.ok(!JSON.stringify(checked).includes(reply))
    const replies='live/handoffs/replies?job='+job.id
    const result=(await owner.api(replies)).tickets[0]
    assert.equal(result.review.state,'done')
    assert.equal(result.review.mode,'local')
    assert.equal(result.review.check,'delivery')
    assert.equal(result.review.runAt,checked.runs[0].at)
    assert.equal(result.rev,responded.rev)
    assert.equal((await owner.handoff()).tickets[0].review.check,'delivery')
    assert.deepEqual((await outsider.handoff()).tickets,[])
    await outsider.api(replies,undefined,404)
    assert.ok(!JSON.stringify(await legal.handoff()).includes('销售底稿'))
    assert.equal((await legal.handoff()).tickets[0].review,undefined)
    await legal.handoff({op:'retract',...stamp(responded)})
    const retracted=(await owner.api(replies)).tickets[0]
    assert.equal(retracted.status,'sealed')
    assert.equal(retracted.review,undefined)
    assert.equal(retracted.reply,'')
    assert.equal((await current()).book?.checks,2)
    // A colleague can be preparing a reply while the owner changes the
    // underlying customer. Do not import the old opinion into the new scope.
    const offer=async()=>{
      const before=await current()
      const {preview}=await owner.handoff({op:'preview',job:before.id,revision:before.rev,recipient:'legal',
        question:'请确认原合同交期。',hours:24,excerpt:''})
      const outgoing=await owner.handoff({op:'send',...stamp(preview),confirmed:true})
      const sent=outgoing.tickets.find((t:Ticket)=>t.id===preview.id)
      const incoming=await legal.handoff({op:'accept',...stamp(sent)})
      return incoming.tickets.find((t:Ticket)=>t.id===preview.id) as Ticket
    }
    const older=await offer()
    await owner.api('live',{op:'update',...stamp(checked),input:{...input,notes:'乙方新合同，周二交付。'}})
    await legal.handoff({op:'reply',...stamp(older),confirmed:true,reply:'原顾客同意按原合同履行。'})
    const reviewOf=async(id:string)=>(await owner.api(replies)).tickets.find((t:Ticket)=>t.id===id)?.review
    assert.deepEqual(await reviewOf(older.id),{state:'stale'})
    for(let i=0;i<100&&(await current()).status!=='active';i++)await wait(40)
    const fresh=await current()
    assert.equal(fresh.book?.checks,3)
    const paused=await offer()
    await owner.api('live',{op:'pause',...stamp(fresh)})
    await legal.handoff({op:'reply',...stamp(paused),confirmed:true,reply:'已核对乙方合同，未变更交付期限。'})
    assert.deepEqual(await reviewOf(paused.id),{state:'paused'})
    assert.equal((await current()).book?.checks,3)
    await owner.api('live',{op:'resume',...stamp(await current())})
    for(let i=0;i<100&&(await reviewOf(paused.id))?.state!=='done';i++)await wait(40)
    assert.equal((await reviewOf(paused.id)).mode,'merged')
    assert.equal((await reviewOf(paused.id)).runAt,(await current()).runs[0].at)
    assert.equal((await current()).book?.checks,4)
    assert.deepEqual(await reviewOf(older.id),{state:'stale'})
    assert.equal((await pool.query('SELECT 1 FROM bridge_out')).rowCount,0)
  }finally{await app.close();await db.stop()}
})
