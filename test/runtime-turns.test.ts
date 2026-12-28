import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {after,before,test} from 'node:test'
import {initSchema,type Context} from '../server/store.ts'
import {RuntimeTurns} from '../server/runtime/turns.ts'

const dir=await mkdtemp(join(resolve(tmpdir()),'nx-turns-'))
process.env.NEXUS_DATA_DIR=dir
const {openCluster,localRoot}=await import('../server/postgres.ts')
let db:Awaited<ReturnType<typeof openCluster>>
const user:Context={tenant:randomUUID(),actor:'director',rev:1}
const other={...user,tenant:randomUUID()}
before(async()=>{
  assert.equal(localRoot,dir)
  db=await openCluster()
  assert.equal(db.reused,false)
  await initSchema(db.pool)
  await db.pool.query('INSERT INTO sessions(id) VALUES ($1),($2)',[user.tenant,other.tenant])
})
after(async()=>{
  await db?.stop()
  await rm(dir,{recursive:true,maxRetries:4,retryDelay:180})
})

test('并发同号只执行一次，改参数拒绝。查询和持久化不包含网页或问题',async()=>{
  const turns=new RuntimeTurns(db.pool,'desktop')
  const id=randomUUID()
  const task={id,kind:'read' as const,input:['page handle','sensitive goal']}
  const receipts=await Promise.all(Array.from({length:6},()=>turns.accept(user,task)))
  assert.equal(receipts.filter(r=>!r.replayed).length,1)
  assert.equal(await turns.get(other,id),undefined)
  assert.equal(await new RuntimeTurns(db.pool,'different').get(user,id),undefined)
  await assert.rejects(turns.accept(user,{...task,input:['changed']}),{statusCode:409})
  await turns.step(user,id,'reading')
  const receipt=await turns.finish(user,id,'done','seen')
  assert.equal(receipt.step,'seen')
  assert.deepEqual((await turns.accept(user,task)).task,receipt)
  assert.deepEqual(await turns.get(user),receipt)
  await assert.rejects(turns.step(user,id,'opening'),{statusCode:409})
  await assert.rejects(turns.finish(user,id,'stopped'),{statusCode:409})
  assert.doesNotMatch(JSON.stringify((await db.pool.query('SELECT * FROM runtime_turns')).rows),/sensitive goal|page handle/)
})

test('最近任务按受理顺序返回有限条目，隔离身份和通道，重启后只读中断状态',async()=>{
  const turns=new RuntimeTurns(db.pool,'history')
  const submit=()=>({id:randomUUID(),kind:'read',input:['user input','page address']})
  const tasks=[submit(),submit(),submit()]
  for(const data of tasks)await turns.accept(user,data)
  await turns.finish(user,tasks[0].id,'done')
  await turns.accept(other,submit())
  await new RuntimeTurns(db.pool,'another').accept(user,submit())
  const recent=await turns.recent(user,2)
  assert.deepEqual(recent.map(t=>t.id),[tasks[2].id,tasks[1].id])
  assert.deepEqual(Object.keys(recent[0]).sort(),['id','kind','state','step','updatedAt'])
  assert.equal((await turns.recent(user)).length,3)
  assert.deepEqual((await new RuntimeTurns(db.pool,'history').recent(user)).map(t=>t.state),['interrupted','interrupted','done'])
  assert.equal((await turns.recent(user))[0].state,'running')
  await assert.rejects(turns.recent({...user,actor:'lin'}),{statusCode:409})
})

test('进程丢失后保留上一次动作进度，不重放未确认的导航',async()=>{
  const turns=new RuntimeTurns(db.pool,'desktop')
  const task={id:randomUUID(),kind:'choose' as const,input:['v']}
  await turns.accept(user,task)
  await turns.step(user,task.id,'opening')
  const reboot=new RuntimeTurns(db.pool,'desktop')
  const interrupted=await reboot.get(user,task.id)
  assert.equal(interrupted?.state,'interrupted')
  assert.equal(interrupted?.step,'opening')
  assert.deepEqual(await reboot.accept(user,task),{task:interrupted,replayed:true})
  await assert.rejects(reboot.finish(user,task.id,'done','opened'),{statusCode:409})
  const id=randomUUID()
  await reboot.accept(user,{...task,id})
  await reboot.step(user,id,'opened')
  const stopped=await reboot.finish(user,id,'stopped')
  assert.equal(stopped.step,'opened')
  assert.equal(stopped.state,'stopped')
  await db.pool.query('UPDATE sessions SET rev=2 WHERE id=$1',[user.tenant])
  await assert.rejects(reboot.get(user,id),{statusCode:409})
  await assert.rejects(reboot.recent(user),{statusCode:409})
  assert.deepEqual(await reboot.recent({...user,rev:2}),[])
  assert.equal(await reboot.get({...user,rev:2},id),undefined)
})

test('已过时限的运行记录不允许恢复写入',async()=>{
  const turns=new RuntimeTurns(db.pool,'desktop')
  const id=randomUUID()
  await turns.accept(other,{id,kind:'read',input:['v']})
  await db.pool.query("UPDATE runtime_turns SET updated_at=clock_timestamp()-interval '181 seconds' WHERE id=$1",[id])
  assert.equal((await turns.get(other,id))?.state,'interrupted')
  await assert.rejects(turns.step(other,id,'reading'),{statusCode:409})
  await assert.rejects(turns.finish(other,id,'done','seen'),{statusCode:409})
})
