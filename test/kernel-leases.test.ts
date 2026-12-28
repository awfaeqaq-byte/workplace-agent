import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {after,before,beforeEach,test,type TestContext} from 'node:test'
import {setTimeout as wait} from 'node:timers/promises'
import type {Pool,PoolClient} from 'pg'
import {initWorkFiles,WorkFiles} from '../server/agent/files.ts'
import {initLiveStore} from '../server/live/store.ts'
import {change,enqueue,event,initStudio,readStudio} from '../server/kernel/store.ts'
import {checkpoint,claimOne,executeClaim,startStudio} from '../server/kernel/runtime.ts'
import {catalog,publicModels,requireService} from '../server/kernel/catalog.ts'
import {listRemote} from '../server/kernel/mcp.ts'
import {launchPeer} from './studio-servers.mjs'
import {RuntimeHealth} from '../server/runtime/health.ts'
import {checkNextWatch,manageWatch} from '../server/kernel/watches.ts'
import {initSchema,type Context} from '../server/store.ts'

const dir=await mkdtemp(join(tmpdir(),'nexus-studio-leases-'))
for(const key of Object.keys(process.env))if(key.startsWith('NEXUS_'))delete process.env[key]
Object.assign(process.env,{NEXUS_DATA_DIR:dir,NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LIVE_MODEL:'0'})
const {openCluster,localRoot}=await import('../server/postgres.ts')
let db:Awaited<ReturnType<typeof openCluster>>,pool:Pool
const s:Context={tenant:randomUUID(),actor:'lin',rev:1}
const read=()=>readStudio(pool,s)
const files=()=>new WorkFiles(pool,s)
const data='部门,金额\n甲,7\n乙,2'
const signal=()=>AbortSignal.timeout(10000)
before(async()=>{
  assert.equal(localRoot,dir)
  db=await openCluster()
  pool=db.pool
  await initSchema(pool)
  await initWorkFiles(pool)
  await initStudio(pool)
  await initLiveStore(pool)
})
beforeEach(async()=>{
  await pool.query('DELETE FROM sessions WHERE id=$1',[s.tenant])
  await pool.query('INSERT INTO sessions(id,actor) VALUES($1,$2)',[s.tenant,s.actor])
})
after(async()=>{
  if(db)await db.stop()
  await rm(dir,{recursive:true,maxRetries:3})
})
async function start(){
  const [file]=await files().put('账单.csv',Buffer.from(data))
  const id=await enqueue(pool,s,{op:'create',key:randomUUID(),input:{goal:'合计金额',mode:'agent',model:'rules',
    source:{kind:'file',name:file.name,version:file.version}}})
  const job=await claimOne(pool)
  assert.ok(job)
  assert.equal(job.id,id)
  return {job,file}
}

async function waitForBlock(lock:PoolClient){
  const {rows:[{pid}]}=await lock.query('SELECT pg_backend_pid() AS pid')
  const deadline=Date.now()+4000
  while(Date.now()<deadline){
    const found=await pool.query('SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))',[pid])
    if(found.rowCount)return
    await wait(5)
  }
  assert.fail('执行器没有等到预定的数据库行锁')
}
for(const [target,mode] of [['任务','续租'],['文件','续租'],['文件','交付']] as const){
  test('执行中心 · 旧进程等待'+target+'行锁时过期，不能'+mode+'，只允许一次本机接管',async()=>{
    const {job,file}=await start()
    const lock=await pool.connect()
    let result
    try{
      await pool.query("UPDATE studio_runs SET due=clock_timestamp()+interval '600 ms' WHERE id=$1",[job.id])
      await lock.query('BEGIN')
      if(target==='任务')await lock.query('SELECT id FROM studio_runs WHERE id=$1 FOR UPDATE',[job.id])
      else await lock.query('SELECT version FROM work_files WHERE version=$1 FOR UPDATE',[file.version])
      result=assert.rejects(mode==='续租'?checkpoint(pool,job):
        checkpoint(pool,job,row=>{row.body.status='done';row.body.answer='迟到结果';row.lease=null},true),{statusCode:409})
      await waitForBlock(lock)
      const held=await lock.query(`SELECT due>clock_timestamp() AS valid,
        pg_sleep(greatest(0,extract(epoch FROM due-clock_timestamp()))+0.02)
        FROM studio_runs WHERE id=$1`,[job.id])
      assert.equal(held.rows[0].valid,true,'执行器在租约有效时就应进入等待')
    }finally{await lock.query('ROLLBACK');lock.release()}
    await result
    assert.deepEqual((await read()).runs[0],job.body)
    const winners=(await Promise.all([claimOne(pool),claimOne(pool)])).filter(v=>v!==undefined)
    assert.equal(winners.length,1)
    const current=winners[0]
    assert.notEqual(current.lease,job.lease)
    await executeClaim(pool,job,signal())
    await executeClaim(pool,current,signal())
    const done=(await read()).runs[0]
    assert.equal(done.status,'done',done.issue)
    assert.equal(JSON.parse(done.computed!)[0].合计,9)
    assert.equal(done.trace.filter(e=>e.tool==='recover').length,1)
    assert.equal(await claimOne(pool),undefined)
  })
}
test('执行中心 · 进程晚到时不能将仍可接管的本机任务误判为失败',async()=>{
  const {job}=await start()
  await pool.query("UPDATE studio_runs SET due=clock_timestamp()-interval '1 second' WHERE id=$1",[job.id])
  await executeClaim(pool,job,signal())
  assert.deepEqual((await read()).runs[0],job.body)
  const retry=await claimOne(pool)
  assert.ok(retry)
  await executeClaim(pool,retry,signal())
  assert.equal((await read()).runs[0].status,'done')
})

async function tracked(){
  const {job,file}=await start()
  await executeClaim(pool,job,signal())
  const [done]=(await read()).runs
  await change(pool,s,{op:'save',id:done.id,rev:done.rev,title:'金额核对',description:''})
  const [skill]=(await read()).skills
  const {id}=await manageWatch(pool,s,{op:'track',key:randomUUID(),name:file.name,version:file.version,skill:skill.id,
    skillRev:skill.rev,interval:60,confirmed:true})
  return {file,skill,id}
}
async function duringSkillWait(skill:string,action:()=>Promise<void>,stop=signal()){
  const lock=await pool.connect()
  let pending
  try{
    await lock.query('BEGIN')
    await lock.query('SELECT id FROM studio_skills WHERE id=$1 FOR UPDATE',[skill])
    pending=checkNextWatch(pool,stop)
    await waitForBlock(lock)
    await action()
  }finally{await lock.query('ROLLBACK');lock.release()}
  assert.ok(await pending)
}

test('自动复算 · 过期执行遇到异常时不能暂停授权，新的执行可以继续核对修正版',async()=>{
  const {file,skill,id}=await tracked()
  const [invalid]=await files().update(file.name,file.version,Buffer.from('部门,数量\n甲,7'))
  await duringSkillWait(skill.id,async()=>{
    const expired=await pool.query(`UPDATE studio_watches SET next_at=clock_timestamp()-interval '1 second'
      WHERE id=$1 AND lease IS NOT NULL`,[id])
    assert.equal(expired.rowCount,1)
  })
  const [stale]=(await read()).watches
  assert.equal(stale.status,'running')
  assert.equal(stale.unread,false)
  await files().update(file.name,invalid.version,Buffer.from(data))
  assert.equal(await checkNextWatch(pool,signal()),true)
  const [fresh]=(await read()).watches
  assert.equal(fresh.status,'waiting')
  assert.equal(fresh.checked,1)
  assert.equal(JSON.parse(fresh.output!)[0].合计,9)
})
test('自动复算 · 服务关闭释放租约后进入等候，下一轮只算一次',async()=>{
  const {skill}=await tracked()
  const stop=new AbortController()
  await duringSkillWait(skill.id,async()=>stop.abort(),stop.signal)
  const [stopped]=(await read()).watches
  assert.equal(stopped.status,'waiting')
  assert.equal(stopped.unread,false)
  assert.equal(stopped.checked,0)
  assert.equal(await checkNextWatch(pool,signal()),true)
  assert.equal(await checkNextWatch(pool,signal()),false)
  assert.equal((await read()).watches[0].checked,1)
})

test('自动复算 · 等待工具时本人已停止并清理，迟到的执行器不得再碰工作文件',async()=>{
  const {skill,id}=await tracked()
  const gate=await pool.connect(),fileLock=await pool.connect()
  let pending,finished=false,lateQuery
  try{
    await gate.query('BEGIN')
    await gate.query('SELECT id FROM studio_skills WHERE id=$1 FOR UPDATE',[skill.id])
    pending=checkNextWatch(pool,signal()).finally(()=>{finished=true})
    await waitForBlock(gate)
    const [running]=(await read()).watches
    assert.equal(running.status,'running')
    await manageWatch(pool,s,{op:'stopWatch',id,rev:running.rev})
    const [stopped]=(await read()).watches
    await manageWatch(pool,s,{op:'forgetWatch',id,rev:stopped.rev})
    // No mocks. Keep the file table locked only *after* the user has removed
    // the grant. A late read will now block on this test connection.
    await fileLock.query('BEGIN')
    await fileLock.query('LOCK TABLE work_files IN ACCESS EXCLUSIVE MODE')
    const {rows:[{pid}]}=await fileLock.query('SELECT pg_backend_pid() AS pid')
    await gate.query('ROLLBACK')
    const deadline=Date.now()+3000
    while(!finished&&Date.now()<deadline){
      const {rows:[blocked]}=await pool.query('SELECT query FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))',[pid])
      if(blocked){lateQuery=blocked.query;break}
      await wait(5)
    }
  }finally{
    await gate.query('ROLLBACK')
    await fileLock.query('ROLLBACK')
    gate.release()
    fileLock.release()
  }
  assert.ok(await pending)
  assert.equal(lateQuery,undefined)
  assert.deepEqual((await read()).watches,[])
  assert.equal(await checkNextWatch(pool,signal()),false)
})

test('自动复算 · 领取后工作文件更新，等待新版检查且不记录旧版结果',async()=>{
  const {skill,file}=await tracked()
  await duringSkillWait(skill.id,async()=>{
    await files().update(file.name,file.version,Buffer.from('部门,金额\n甲,10\n乙,4'))
  })
  const [pending]=(await read()).watches
  assert.equal(pending.status,'waiting')
  assert.equal(pending.checked,0)
  assert.equal(pending.issue,undefined)
  assert.equal(pending.unread,false)
  assert.equal(await checkNextWatch(pool,signal()),true)
  const [fresh]=(await read()).watches
  assert.equal(fresh.checked,1)
  assert.equal(JSON.parse(fresh.output!)[0].合计,14)
})

test('自动复算 · 原身份失效后停止读取，清除旧输出并由当前岗位重新授权',async()=>{
  const {file}=await tracked()
  assert.ok(await checkNextWatch(pool,signal()))
  assert.ok((await read()).watches[0].output)
  await files().update(file.name,file.version,Buffer.from('部门,金额\n甲,3'))
  await pool.query('UPDATE sessions SET rev=2 WHERE id=$1',[s.tenant])
  assert.ok(await checkNextWatch(pool,signal()))
  const [paused]=(await readStudio(pool,{...s,rev:2})).watches
  assert.equal(paused.status,'paused')
  assert.equal(paused.unread,true)
  assert.equal(paused.checked,1)
  assert.match(paused.issue!,/身份已切换/)
  assert.equal(paused.output,undefined)
  assert.equal(paused.next,undefined)
  assert.equal(await checkNextWatch(pool,signal()),false)
})

async function inventory(t:TestContext){
  const peer=await launchPeer()
  process.env.NEXUS_INTEGRATIONS=peer.path
  t.after(async()=>{delete process.env.NEXUS_INTEGRATIONS;await peer.close()})
  const [tool]=await listRemote(requireService(await catalog(s.actor),'warehouse'),signal())
  const preview=()=>enqueue(pool,s,{op:'create',key:randomUUID(),input:{
    mode:'mcp',model:'rules',goal:'核实库存',source:{kind:'note',text:''},
    remote:{service:'warehouse',tool:'inventory',schema:tool.fingerprint,arguments:'{"sku":"AB-3"}'}
  }})
  return {peer,preview}
}

const ordinary=()=>enqueue(pool,s,{op:'create',key:randomUUID(),input:{
  goal:'合计金额',model:'rules',mode:'agent',source:{kind:'note',text:data}
}})
test('执行队列 · 同次领取越过过期审批和待核实项，保留待核实记录且不重复外发',async t=>{
  const {peer,preview}=await inventory(t)
  const sent=await preview()
  await change(pool,s,{op:'approve',id:sent,rev:1})
  const inFlight=await claimOne(pool)
  assert.ok(inFlight)
  // Simulate the durable point where delivery may already have happened.
  await checkpoint(pool,inFlight,row=>{row.attempted=true})
  for(let n=0;n<4;n++)await preview()
  await pool.query(`UPDATE studio_runs SET due=clock_timestamp()-interval '1 minute',
    body=jsonb_set(body,'{approval,expires}',to_jsonb('2025-01-01T00:00:00Z'::text))`)
  const id=await ordinary()
  const next=await claimOne(pool)
  assert.equal(next?.id,id)
  assert.ok(next)
  await executeClaim(pool,next,signal())
  const {runs}=await read()
  assert.equal(runs.find(r=>r.id===sent)?.status,'unknown')
  assert.equal(runs.filter(r=>r.status==='failed'&&r.issue?.includes('已过期')).length,4)
  assert.equal(runs.find(r=>r.id===id)?.status,'done')
  assert.equal(peer.calls.length,0)
})

async function until(condition:()=>boolean|Promise<boolean>,timeout=4000){
  const deadline=Date.now()+timeout
  while(Date.now()<deadline){
    if(await condition())return
    await wait(10)
  }
  assert.fail('等待本地执行器进入预定阶段超时')
}
function pausePreflight(t:TestContext,origin:string){
  const gates:{signal:AbortSignal;release:()=>void}[]=[]
  const original=globalThis.fetch
  // Pause only the first page of each local MCP preflight. No business call
  // is authorized until the separate, durable checkpoint has passed.
  t.mock.method(globalThis,'fetch',async(input:RequestInfo|URL,init?:RequestInit)=>{
    if(String(input)===origin+'/mcp'&&typeof init?.body==='string'&&init.signal){
      const request=JSON.parse(init.body)
      if(request.method==='tools/list'&&!request.params?.cursor){
        const hold=Promise.withResolvers<void>()
        gates.push({signal:init.signal,release:hold.resolve})
        await hold.promise
      }
    }
    return original(input,init)
  })
  return gates
}
test('执行队列 · 等待目录时身份失效，心跳主动中断旧请求，业务参数没有发出',async t=>{
  const {peer,preview}=await inventory(t)
  const id=await preview()
  await change(pool,s,{op:'approve',id,rev:1})
  const job=await claimOne(pool)
  assert.ok(job)
  const gates=pausePreflight(t,peer.origin)
  const pending=executeClaim(pool,job,signal())
  try{
    await until(()=>gates.length===1)
    await pool.query('UPDATE sessions SET rev=2 WHERE id=$1',[s.tenant])
    await until(()=>gates[0].signal.aborted,7500)
  }finally{
    for(const gate of gates)gate.release()
    await pending
  }
  const [stopped]=(await readStudio(pool,{...s,rev:2})).runs
  assert.equal(stopped.status,'failed')
  assert.match(stopped.issue!,/设备、来源或程序已失效/)
  assert.equal(peer.calls.length,0)
  assert.equal(await claimOne(pool),undefined)
})
test('执行队列 · 同一委托重新领取后，旧执行器收尾不会让新执行器失去取消信号',async t=>{
  const {peer,preview}=await inventory(t)
  const id=await preview()
  await change(pool,s,{op:'approve',id,rev:1})
  const gates=pausePreflight(t,peer.origin)
  const worker=startStudio(pool)
  try{
    await until(()=>gates.length===1)
    await pool.query("UPDATE studio_runs SET due=clock_timestamp()-interval '1 second' WHERE id=$1",[id])
    worker.kick()
    await until(()=>gates.length===2)
    assert.equal(gates[0].signal.aborted,true,'被接管的旧进程应立即收到取消信号')
    const canary=await ordinary()
    gates[0].release()
    await until(async()=>(await read()).runs.some(r=>r.id===canary&&r.status==='done'))
    const current=(await read()).runs.find(r=>r.id===id)
    assert.ok(current)
    assert.ok(current.trace.some(e=>e.tool==='recover'))
    assert.equal(gates[1].signal.aborted,false)
    await change(pool,s,{op:'cancel',id,rev:current.rev})
    worker.cancel(id)
    assert.equal(gates[1].signal.aborted,true,'已接管进程应立即收到取消信号')
  }finally{
    for(const gate of gates)gate.release()
    await worker.close()
  }
  assert.equal((await read()).runs.find(r=>r.id===id)?.status,'cancelled')
  assert.equal(peer.calls.length,0)
})

test('执行队列 · 健康状态等轮询完成后才报告成功，错误时报告重试',async()=>{
  const health=new RuntimeHealth()
  const state=()=>health.snapshot().checks.find(x=>x.id==='studio')?.state
  const lock=await pool.connect()
  let worker
  try{
    await lock.query('BEGIN')
    await lock.query('LOCK TABLE studio_runs IN ACCESS EXCLUSIVE MODE')
    worker=startStudio(pool,health)
    await waitForBlock(lock)
    assert.equal(state(),'starting')
  }finally{
    await lock.query('ROLLBACK')
    lock.release()
    await worker?.close()
  }
  assert.equal(state(),'ok')
  await pool.query('ALTER TABLE studio_runs RENAME TO test_offline_runs')
  try{await startStudio(pool,health).close()}
  finally{await pool.query('ALTER TABLE test_offline_runs RENAME TO studio_runs')}
  assert.equal(state(),'retrying')
  await startStudio(pool,health).close()
  assert.equal(state(),'ok')
})

test('执行队列 · 正常停机可反复交还本机任务，意外中断的接管仍限一次',async()=>{
  let {job}=await start()
  const states:string[]=[]
  for(let i=0;i<2;i++){
    await executeClaim(pool,job,AbortSignal.abort(),()=>true)
    states.push((await read()).runs[0].status)
    const next=await claimOne(pool)
    assert.ok(next,'正常停机不应耗尽故障接管次数')
    assert.notEqual(next.lease,job.lease)
    job=next
  }
  assert.deepEqual(states,['queued','queued'])
  await executeClaim(pool,job,signal())
  assert.equal((await read()).runs[0].status,'done')
  const id=await ordinary()
  const expire=()=>pool.query("UPDATE studio_runs SET due=clock_timestamp()-interval '1 second' WHERE id=$1",[id])
  assert.ok(await claimOne(pool))
  await expire()
  const afterCrash=await claimOne(pool)
  assert.ok(afterCrash?.body.trace.some(e=>e.tool==='recover'))
  assert.ok(afterCrash)
  await checkpoint(pool,afterCrash,row=>{
    for(let i=0;i<65;i++)event(row.body,{tool:'queue',title:'已交回队列',detail:'本机服务关闭',status:'wait'})
    assert.equal(row.body.trace.length,64)
  })
  await expire()
  assert.equal(await claimOne(pool),undefined)
  const failed=(await read()).runs.find(r=>r.id===id)
  assert.equal(failed?.status,'failed')
  assert.match(failed?.issue??'',/第二次执行仍被中断/)
})

test('执行队列 · 停机不自动重放已确认外发的模型任务或缺失回执的企业工具',async t=>{
  const {peer,preview}=await inventory(t)
  const profile=publicModels(await catalog(s.actor)).find(m=>m.id==='lab')!.profile
  const model=await enqueue(pool,s,{op:'create',key:randomUUID(),input:{goal:'核查库存',mode:'summarize',
    model:'lab',source:{kind:'note',text:'库存账单'},external:{profile,confirmed:true}}})
  const modelJob=await claimOne(pool)
  assert.ok(modelJob)
  await executeClaim(pool,modelJob,AbortSignal.abort(),()=>true)
  const tool=await preview()
  await change(pool,s,{op:'approve',id:tool,rev:1})
  const attempt=await claimOne(pool)
  assert.ok(attempt)
  await checkpoint(pool,attempt,row=>{row.attempted=true})
  await executeClaim(pool,attempt,AbortSignal.abort(),()=>true)
  const {runs}=await read()
  const stopped=runs.find(r=>r.id===model)
  assert.equal(stopped?.status,'failed')
  assert.match(stopped?.issue??'',/重新授权/)
  assert.equal(runs.find(r=>r.id===tool)?.status,'unknown')
  assert.equal(await claimOne(pool),undefined)
  assert.equal(peer.calls.length,0)
  assert.equal(peer.prompts.length,0)
})
