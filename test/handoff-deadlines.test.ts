import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {after,before,test} from 'node:test'
import {setTimeout as wait} from 'node:timers/promises'
import type {HandoffState,Ticket} from '../shared/handoff.ts'
import type {LiveJob} from '../shared/live.ts'
import {initSchema} from '../server/store.ts'
import {relayNext} from '../server/live/handoff-relay.ts'
import {crossDeadline} from './fixtures/live-deadline.ts'

const dir=await mkdtemp(join(tmpdir(),'nexus-handoff-deadlines-'))
for(const key of Object.keys(process.env))if(key.startsWith('NEXUS_'))delete process.env[key]
Object.assign(process.env,{NEXUS_DATA_DIR:dir,NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LIVE_MODEL:'0'})
const {openCluster,localRoot}=await import('../server/postgres.ts')
const {createApi}=await import('../server/api.ts')
let db:Awaited<ReturnType<typeof openCluster>>,app:Awaited<ReturnType<typeof createApi>>

async function start(){
  assert.equal(localRoot,dir)
  db=await openCluster()
  assert.equal(db.reused,false)
  await initSchema(db.pool)
  app=await createApi(db.pool,0)
  await app.ready()
}
before(start)
after(async()=>{
  await app?.close()
  await db?.stop()
  await rm(dir,{recursive:true,maxRetries:3})
})

// Each desk enters via the real session, invitation and device-cookie routes.
function desk(){
  const cookies:Record<string,string>={}
  let rev=1
  async function request(payload?:object,path='live/handoffs'){
    const res=await app.inject({url:'/v1/'+path,method:payload?'POST':'GET',payload,cookies,
      headers:{'x-session-revision':String(rev)}})
    for(const cookie of res.cookies)cookies[cookie.name]=cookie.value
    return res
  }
  async function call(payload?:object,path?:string){
    const res=await request(payload,path)
    assert.equal(res.statusCode,200,res.body)
    if(path==='session')rev=res.json().rev
    return res.json()
  }
  async function login(command:object):Promise<string>{
    await call(undefined,'session')
    await call(command,'team')
    return (await call(undefined,'session')).team.device
  }
  return {request,login,team:(cmd:object)=>call(cmd,'team'),
    board:(cmd?:object):Promise<HandoffState>=>call(cmd),live:(cmd?:object):Promise<{jobs:LiveJob[]}>=>call(cmd,'live')}
}
const stamp=({id,rev}:Ticket)=>({id,rev})
const send=(ticket:Ticket)=>({op:'send',...stamp(ticket),confirmed:true})
async function createJob(client:ReturnType<typeof desk>,notes:string){
  const input={goal:'核对账期',notes,query:'',urls:[],everyMinutes:60}
  await client.live({op:'create',input})
  for(let i=0;i<120;i++){
    const [job]=(await client.live()).jobs
    if(job.status==='active')return job
    await wait(40)
  }
  assert.fail('职责初查未完成')
}
async function pair(){
  const sales=desk(),legal=desk()
  const owner=await sales.login({op:'create',actor:'lin',name:'期限核验',label:'销售工位'})
  const {code}=await sales.team({op:'invite',actor:'legal'})
  const member=await legal.login({op:'join',code,label:'法务工位'})
  const job=await createJob(sales,'销售私有底稿。账期为 60 天。')
  const question='核对合同付款要求'
  const preview=async(offer?:string)=>(await sales.board({op:'preview',job:job.id,revision:job.rev,
    recipient:'legal',hours:1,question,excerpt:'',offer})).preview!
  const grant=async(source:LiveJob|string)=>{
    const data=typeof source==='string'?{reply:source}:{progress:{id:source.id,rev:source.rev}}
    const result=await legal.board({op:'offer',asker:'lin',question,...data,confirmed:true})
    const card=result.offers![0]
    return {card,ticket:await preview(card.id)}
  }
  async function reviewed(){
    for(let i=0;i<120;i++){
      const [t]=(await sales.board()).tickets
      if(t?.review?.state==='done')return t
      await wait(40)
    }
    assert.fail('后台未完成答复复核')
  }
  return {sales,legal,owner,member,job,preview,question,grant,reviewed}
}

test('交接 · 确认发送在工单锁上跨过十分钟预览期限，必须重新预览',async()=>{
  const {sales,legal,preview}=await pair()
  const old=await preview()
  const res=await crossDeadline(db.pool,['preview',old.id],['ticket',old.id],async lock=>{
    await lock()
    return sales.request(send(old))
  })
  assert.equal(res.statusCode,404)
  assert.deepEqual(res.json(),{})
  assert.deepEqual((await legal.board()).tickets,[])
  const current=await preview()
  await sales.board(send(current))
  assert.deepEqual((await legal.board()).tickets.map(t=>t.id),[current.id])
})

test('交接 · 等待生成私有草稿期间工单到期，禁止回传曾获授权的问题',async()=>{
  const {sales,legal,preview,question}=await pair()
  const [sent]=(await sales.board(send(await preview()))).tickets
  const [taken]=(await legal.board({op:'accept',...stamp(sent)})).tickets
  const draft={op:'draft',...stamp(taken)}
  assert.equal((await legal.board(draft)).draft?.goal,question)
  const res=await crossDeadline(db.pool,['ticket',taken.id],['ticket',taken.id],async lock=>{
    await lock()
    return legal.request(draft)
  })
  assert.equal(res.statusCode,404)
  assert.deepEqual(res.json(),{})
  assert.deepEqual((await legal.board()).tickets,[])
})

test('交接 · 答复等待时本机到期，同岗另一台在线设备不能替原设备发送',async()=>{
  const {sales,legal,member,preview}=await pair()
  const spare=desk()
  await spare.login({op:'join',code:(await legal.team({op:'pair'})).code,label:'法务第二工位'})
  const [sent]=(await sales.board(send(await preview()))).tickets
  const [taken]=(await legal.board({op:'accept',...stamp(sent)})).tickets
  const reply={op:'reply',...stamp(taken),confirmed:true,reply:'待签署补充协议。'}
  const res=await crossDeadline(db.pool,['device',member],['ticket',taken.id],async lock=>{
    await lock()
    return legal.request(reply)
  })
  assert.equal(res.statusCode,401)
  const [pending]=(await sales.board()).tickets
  assert.equal(pending.status,'accepted')
  assert.equal(pending.reply,'')
  assert.equal(pending.review,undefined)
  const [done]=(await spare.board({...reply,reply:'改由第二工位核实。'})).tickets
  assert.equal(done.reply,'改由第二工位核实。')
})

test('交接 · 查询答复等待原职责锁时本机到期，不返回答复和本岗复核',async()=>{
  const {sales,legal,owner,job,preview,reviewed}=await pair()
  const [sent]=(await sales.board(send(await preview()))).tickets
  const [taken]=(await legal.board({op:'accept',...stamp(sent)})).tickets
  const reply='批准条件仍需核实。'
  await legal.board({op:'reply',...stamp(taken),confirmed:true,reply})
  const load=()=>sales.request(undefined,'live/handoffs/replies?job='+job.id)
  await reviewed()
  const [active]=(await load()).json().tickets
  assert.equal(active.review.state,'done')
  assert.equal(active.reply,reply)
  const res=await crossDeadline(db.pool,['device',owner],['job',job.id],async lock=>{
    await lock()
    return load()
  })
  assert.equal(res.statusCode,401)
  assert.ok(!res.body.includes(reply))
})

test('自动交接 · 资料暂被锁定时保留进度授权，另一团队先收到答复，解锁后再交付一次',async()=>{
  const a=await pair(),b=await pair()
  const source=await createJob(a.legal,'法务私有记录 HT-88')
  const first=await a.grant(source),other=await b.grant('本合同按验收日期起算。')
  const c=await db.pool.connect()
  try{
    await c.query('BEGIN')
    await c.query('SELECT id FROM live_jobs WHERE id=$1 FOR UPDATE',[source.id])
    await a.sales.board(send(first.ticket))
    await b.sales.board(send(other.ticket))
    await relayNext(db.pool,new AbortController().signal)
    const [waiting]=(await a.sales.board()).tickets
    assert.equal(waiting.automatic,true,'暂时忙不应取消管家自动答复')
    assert.equal(waiting.status,'pending')
    assert.equal(waiting.reply,'')
    assert.equal((await b.reviewed()).reply,other.card.reply)
    assert.equal((await a.legal.board()).offers?.[0].id,first.card.id)
  }finally{await c.query('ROLLBACK');c.release()}
  const reply=await a.reviewed()
  assert.ok(reply.automatic&&reply.reply.includes(source.runs[0].at))
  assert.doesNotMatch(JSON.stringify(reply),/法务私有记录|HT-88/)
  assert.deepEqual((await a.legal.board()).offers,[])
  assert.equal((await a.sales.live()).jobs[0].book?.checks,2)
})

test('自动交接 · 投递事务失败后关机，重启只重试有效授权，保留人工受理并遵守撤回和到期',async()=>{
  const [retry,manual,expired,canceled]=await Promise.all([pair(),pair(),pair(),pair()])
  const answer='已核对付款条款，需补签。'
  const a=await retry.grant(answer),b=await manual.grant('授权将到期，不再自动回传。')
  const c=await expired.grant('工单将到期。'),d=await canceled.grant('本单将撤回。')

  // Fail between writing the answer and consuming the one-shot permission.
  // Sequence advances survive rollback, so we can prove the worker got there.
  await db.pool.query(`
    CREATE SEQUENCE delivery_attempt;
    GRANT USAGE ON SEQUENCE delivery_attempt TO nexus_desk;
    CREATE FUNCTION interrupt_delivery() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        PERFORM nextval('delivery_attempt');
        RAISE EXCEPTION 'delivery interrupted';
      END $$;
    CREATE TRIGGER interrupt_delivery BEFORE DELETE ON live_handoff_offers
      FOR EACH ROW EXECUTE FUNCTION interrupt_delivery();
  `)
  try{
    await retry.sales.board(send(a.ticket))
    for(let i=0;i<120;i++){
      if((await db.pool.query('SELECT is_called FROM delivery_attempt')).rows[0].is_called)break
      await wait(40)
    }
    assert.ok((await db.pool.query('SELECT is_called FROM delivery_attempt')).rows[0].is_called)
    const [held]=(await retry.sales.board()).tickets
    assert.ok(held.automatic&&held.status==='pending'&&!held.reply&&!held.review)
    assert.equal((await retry.legal.board()).offers?.[0].reply,answer)
    assert.equal((await retry.sales.live()).jobs[0].rev,retry.job.rev)

    await manual.sales.board(send(b.ticket))
    await expired.sales.board(send(c.ticket))
    const [last]=(await canceled.sales.board(send(d.ticket))).tickets
    await canceled.sales.board({op:'withdraw',...stamp(last)})
    await app.close()
  }finally{
    await db.pool.query('DROP TRIGGER interrupt_delivery ON live_handoff_offers; DROP FUNCTION interrupt_delivery(); DROP SEQUENCE delivery_attempt')
  }
  const {rows:[{expires}]}=await db.pool.query<{expires:Date}>(`
    UPDATE live_handoff_offers SET expires=clock_timestamp()+interval '1500 milliseconds' WHERE id=$1 RETURNING expires`,[b.card.id])
  await db.pool.query('UPDATE live_handoffs SET expires=$1 WHERE id=$2',[expires,c.ticket.id])
  await db.stop()
  assert.ok(expires.getTime()>Date.now(),'应在授权仍有效时停止数据库')
  await wait(expires.getTime()-Date.now()+30)
  await start()

  const done=await retry.reviewed()
  assert.equal(done.id,a.ticket.id)
  assert.ok(done.automatic&&done.reply===answer)
  assert.deepEqual((await retry.legal.board()).offers,[])
  const [recovered]=(await retry.sales.live()).jobs
  assert.equal(recovered.book?.checks,2)
  assert.ok(!JSON.stringify(recovered).includes(answer))
  assert.deepEqual((await expired.legal.board()).tickets,[])
  assert.deepEqual((await expired.sales.board()).tickets,[])
  assert.equal((await expired.sales.live()).jobs[0].rev,expired.job.rev)
  assert.deepEqual((await canceled.legal.board()).tickets,[])
  const [withdrawn]=(await canceled.sales.board()).tickets
  assert.ok(withdrawn.status==='withdrawn'&&!withdrawn.reply&&!withdrawn.question&&!withdrawn.review)
  const {rows:[raw]}=await db.pool.query('SELECT status,reply,review_token FROM live_handoffs WHERE id=$1',[c.ticket.id])
  assert.deepEqual(raw,{status:'pending',reply:'',review_token:null})

  // On startup a valid ticket with an expired auto-answer is still actionable.
  for(let i=0;i<120&&(await manual.legal.board()).tickets[0].automatic;i++)await wait(40)
  const [open]=(await manual.legal.board()).tickets
  assert.ok(!open.automatic&&open.status==='pending'&&!open.reply)
  const accept=()=>manual.legal.request({op:'accept',...stamp(open)})
  const attempts=await Promise.all([accept(),accept()])
  assert.deepEqual(attempts.map(r=>r.statusCode).sort(),[200,409])
  const [taken]=(await manual.legal.board()).tickets
  assert.equal(taken.status,'accepted')
  await manual.legal.board({op:'reply',...stamp(taken),confirmed:true,reply:'本次改由法务人工核实。'})
  const receipt=await manual.reviewed()
  assert.ok(!receipt.automatic&&receipt.reply==='本次改由法务人工核实。')
  assert.equal((await retry.sales.live()).jobs[0].rev,recovered.rev)
})
