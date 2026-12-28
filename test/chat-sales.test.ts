import {before,after,test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtemp,rm} from 'node:fs/promises'
import {join,resolve,dirname,basename} from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as delay} from 'node:timers/promises'
import type {Pool} from 'pg'
import {initSchema,scoped,type Context} from '../server/store.ts'
import {execute,fresh,insertTask} from '../server/sales.ts'
import {claim,commit,runRound,workOnce} from '../server/runner.ts'
import {advanceSales,readSales,canCompose,saveProposal} from '../server/chat/sales-tools.ts'
import {readThread,saveIntoThread,salesPin,storeThread,type ThreadData} from '../server/chat/history.ts'
import type {Turn} from '../shared/chat.ts'
import type {Scenario,SalesView} from '../shared/sales.ts'

const root=resolve(tmpdir())
const dir=await mkdtemp(join(root,'nexus-chat-sales-'))
process.env.NEXUS_DATA_DIR=dir
delete process.env.NEXUS_LOCAL_REVIEW
delete process.env.NEXUS_LOCAL_EVAL
const {openCluster,localRoot}=await import('../server/postgres.ts')
let db:Awaited<ReturnType<typeof openCluster>>,pool:Pool
before(async()=>{
  assert.equal(localRoot,dir)
  const cluster=await openCluster()
  assert.equal(cluster.reused,false)
  db=cluster
  pool=db.pool
  await initSchema(pool)
})
after(async()=>{
  if(!db)return
  await db.stop()
  assert.equal(dirname(dir),root)
  assert.match(basename(dir),/^nexus-chat-sales-[a-zA-Z0-9]{6}$/)
  await rm(dir,{recursive:true,maxRetries:4,retryDelay:180})
})
async function setup(scenario:Scenario='normal') {
  const session:Context={actor:'director',tenant:randomUUID(),rev:1}
  await pool.query('INSERT INTO sessions(id) VALUES($1)',[session.tenant])
  await scoped(pool,session,'sales',c=>insertTask(c,fresh(session.tenant,scenario)))
  assert.equal(await workOnce(pool,'Monday'),true)
  return session
}
async function act(s:Context,v:SalesView,op:string,fields:object={}){
  await scoped(pool,s,'sales',c=>execute(c,s,{op,...fields,revision:v.rev,generation:v.generation}))
}
const read=(s:Context)=>readSales(pool,s)
const begin=(s:Context,v:SalesView,signal=new AbortController().signal)=>advanceSales(pool,s,v,signal)
const save=(s:Context,v:SalesView,text='您好，二号线输送机的规格有调整吗？')=>saveProposal(pool,s,v,text)
async function queued(s:Context) {
  for(let i=0;i<120;i++){
    if((await read(s)).waitingWorker)return
    await delay(15)
  }
  assert.fail('未观察到等待调查的任务')
}
// A foreground read briefly holds FOR SHARE. Production workers re-poll
// after SKIP LOCKED. Exercise the same retry instead of assuming a first hit.
async function workerTick(){
  for(let i=0;i<50;i++){
    const both=await Promise.all([workOnce(pool,'Chat A'),workOnce(pool,'Chat B')])
    if(both.some(Boolean)){
      assert.equal(both.filter(Boolean).length,1)
      return
    }
    await delay(15)
  }
  assert.fail('未领取查证任务')
}
async function check(s:Context){
  const v=await read(s)
  const p=begin(s,v)
  await queued(s)
  await workerTick()
  return p
}
const rejected=(promise:Promise<unknown>,statusCode:number)=>assert.rejects(promise,{statusCode})
async function switchRole(s:Context,actor:Context['actor']):Promise<Context>{
  const result=await pool.query('UPDATE sessions SET actor=$1,rev=rev+1 WHERE id=$2 RETURNING rev',[actor,s.tenant])
  return {tenant:s.tenant,actor,rev:result.rows[0].rev}
}

test('对话 · 查证保留真实 Worker 和引用，不写模板，确认后只保存本人私稿',async()=>{
  const s=await setup()
  const monday=await read(s)
  assert.equal(canCompose(monday),false)
  await rejected(save(s,monday),409)
  const v=await check(s)
  assert.deepEqual([v.runs,v.status,v.draft,canCompose(v)],[2,'review',null,true])
  assert.deepEqual(v.result.evidence.map(e=>e.id),['N8','C17','Q17'])
  assert.equal(v.activity.some(a=>a.extra.tools?.some(t=>t.tool==='saveDraft')),false)
  assert.equal((await pool.query('SELECT id FROM drafts WHERE generation=$1',[v.generation])).rowCount,0)
  for(const text of [' ','\u0000','文'.repeat(4001),'sk-'+('x'.repeat(21)),'密码：示例口令'])
    await rejected(save(s,v,text),400)
  const outcomes=await Promise.allSettled([save(s,v),save(s,v)])
  assert.equal(outcomes.filter(r=>r.status==='fulfilled').length,1)
  assert.equal(outcomes.find(r=>r.status==='rejected')?.reason.statusCode,409)
  const saved=await read(s)
  assert.deepEqual([saved.draft?.version,saved.draft?.reviewed],[1,false])
  assert.match(saved.activity[0].title,/本人确认保存 AI/)
  await rejected(save(s,saved),409)
  assert.deepEqual((await begin(s,saved)).draft,saved.draft)
  const lin=await switchRole(s,'lin')
  await rejected(read(s),409)
  await rejected(begin(lin,saved),403)
  const next=await save(lin,saved,'请核对二号线最新规格。')
  assert.deepEqual([next.draft?.id,next.draft?.version,next.draft?.reviewed],[saved.draft?.id,2,false])
  const zhou=await switchRole(lin,'zhou')
  await rejected(read(zhou),404)
  await rejected(save(zhou,next),404)
})
test('对话 · 普通演示维持模板，已复核私稿修改后需重新复核，拒绝过期提案',async()=>{
  const s=await setup()
  await act(s,await read(s),'due')
  await workOnce(pool,'Demo')
  const original=await read(s)
  assert.ok(original.draft)
  await act(s,original,'save',{id:original.draft.id,version:1,content:'本人修改。',reviewed:true})
  await rejected(save(s,original),409)
  const changed=await save(s,await read(s))
  assert.deepEqual([changed.draft?.version,changed.draft?.reviewed],[3,false])
  await act(s,changed,'draftRight',{enabled:false})
  await rejected(save(s,await read(s)),403)
  const v=await read(s)
  await act(s,v,'reset',{scenario:'normal'})
  await workOnce(pool,'Restart')
  await rejected(save(s,{...changed,rev:(await read(s)).rev}),409)
})
test('对话 · 同名异主体、主体缺失、品名不符、无备稿权、连接器超时均不得存稿',async()=>{
  for(const scenario of ['namesake','missing','wrong','noDraft','timeout'] as const){
    const s=await setup(scenario)
    const v=scenario==='namesake'?await begin(s,await read(s)):await check(s)
    assert.equal(canCompose(v),false)
    assert.equal(v.draft,null)
    if(scenario==='namesake'||scenario==='missing')assert.equal(v.result.evidence.some(e=>e.id==='Q17'),false)
    if(scenario==='timeout')assert.equal(v.status,'retry')
    await rejected(save(s,v),scenario==='noDraft'?403:409)
  }
  const s=await setup('revoked')
  await rejected(begin(s,await read(s)),404)
  await rejected(read(s),404)
})
test('对话 · 只查证的委托遇到超时，重试和更换工作进程均不代为存稿',async()=>{
  const s=await setup('timeout')
  let v=await check(s)
  assert.equal(v.status,'retry')
  for(const name of ['retry-A','retry-B']){
    await act(s,v,'again')
    assert.equal(await workOnce(pool,name),true)
    v=await read(s)
    assert.equal(v.draft,null)
  }
  assert.equal(v.status,'manual')
  await act(s,v,'retry')
  assert.equal(await workOnce(pool,'recovered'),true)
  v=await read(s)
  assert.equal(v.status,'review')
  assert.equal(canCompose(v),true)
  assert.equal(v.draft,null)
  assert.equal(v.activity[0].extra.tools?.some(x=>x.tool==='saveDraft'),false)
  assert.equal((await scoped(pool,s,'sales',c=>c.query('SELECT id FROM drafts WHERE generation=$1',[v.generation]))).rowCount,0)
  const approved=await save(s,v,'您好，请问上次询价的设备规格是否有调整？')
  assert.equal(approved.draft?.version,1)
  await act(s,approved,'narrow')
  assert.equal(await workOnce(pool,'narrowed'),true)
  const refreshed=await read(s)
  assert.deepEqual(refreshed.draft,approved.draft)
  await act(s,refreshed,'reset',{scenario:'normal'})
  await workOnce(pool,'new-mandate')
  await act(s,await read(s),'due')
  await workOnce(pool,'authorized')
  assert.ok((await read(s)).draft)
})

test('对话 · 产品目录中的其他设备也可凭本次原件核对和确认',async()=>{
  const s=await setup()
  await act(s,await read(s),'reset',{scenario:'custom',config:{subject:'ORG-7',project:'L2',product:'起重机',
    material:'crane',callback:true,canDraft:true,available:true}})
  await workOnce(pool,'setup')
  const v=await check(s)
  assert.equal(canCompose(v),true)
  assert.equal(v.draft,null)
  assert.match(v.result.suggestion!,/二号线起重机/)
  assert.doesNotMatch(v.result.suggestion!,/输送机/)
  const text='您好，此前询价的二号线起重机是否需要变更规格？'
  assert.equal((await save(s,v,text)).draft?.content,text)
  const stale=structuredClone(v)
  stale.result.evidence[2].product='输送机'
  assert.equal(canCompose(stale),false)
})

test('对话 · 证据表原句被替换后不保存，角色撤权后隔离旧建议',async()=>{
  const s=await setup()
  const v=await check(s)
  await scoped(pool,s,'sales',c=>c.query("UPDATE evidence SET body=body-'quote' WHERE generation=$1 AND id='Q17'",[v.generation]))
  await rejected(save(s,v),409)
  await act(s,v,'revoke')
  await rejected(save(s,v),404)
  await rejected(read(s),404)
})
test('对话 · 取消等待不代签，原委托继续取证，重复推进被版本阻止',async()=>{
  const s=await setup()
  const monday=await read(s)
  await assert.rejects(begin(s,monday,AbortSignal.abort()),{name:'AbortError'})
  assert.equal((await read(s)).rev,monday.rev)
  const ctrl=new AbortController()
  const done=assert.rejects(begin(s,monday,ctrl.signal),{name:'AbortError'})
  await queued(s)
  await rejected(begin(s,monday),409)
  ctrl.abort()
  await done
  await workOnce(pool,'After cancellation')
  assert.equal((await read(s)).draft,null)
})
test('对话 · 已领用时撤权，迟到结果无法提交',async()=>{
  const s=await setup()
  const done=rejected(begin(s,await read(s)),404)
  await queued(s)
  let pending=await claim(pool)
  for(let i=0;!pending&&i<50;i++){
    await delay(15)
    pending=await claim(pool)
  }
  assert.ok(pending)
  const out=await runRound(pool,pending,new AbortController().signal)
  assert.equal(out.draft,undefined)
  await act(s,await read(s),'revoke')
  await rejected(commit(pool,pending,out,'Stale'),409)
  await done
})

function proposal(v:SalesView):Turn{
  return {key:randomUUID(),text:'跟进客户',output:'您好，请问输送机规格有调整吗？',
    kind:'mail',desk:'sales',title:'回访',created:new Date().toISOString(),elapsed:1,
    refs:v.result.evidence.map(({id,title,quote})=>({id,title,quote})),steps:[],model:'测试桩',
    proposal:{generation:v.generation,rev:v.rev,replaces:!!v.draft}}
}
async function propose(s:Context,v:SalesView,turns=[proposal(v)],extraPins:ThreadData['pins']={}){
  const t=await readThread(pool,s)
  return storeThread(pool,s,t,{id:t.id,pins:{...extraPins,sales:salesPin(v)},turns:[...t.turns,...turns]})
}
const confirm=(s:Context,t:ThreadData,content='您好，二号线输送机的规格有调整吗？',key=t.turns.at(-1)!.key)=>
  saveIntoThread(pool,s,{id:t.id,rev:t.rev,key,content})

test('对话 · 最新邮件点确认，正文、版本、对话与销售引用原子保存，双击只写一次',async()=>{
  const s=await setup(),v=await check(s)
  const t=await propose(s,v,[proposal(v),proposal(v)])
  await rejected(confirm(s,t,undefined,t.turns[0].key),409)
  await rejected(confirm(s,{...t,id:randomUUID()}),409)
  await rejected(confirm(s,{...t,rev:t.rev-1}),409)
  await rejected(confirm(s,t,' '),400)
  const results=await Promise.allSettled([confirm(s,t),confirm(s,t)])
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1)
  assert.equal(results.find(r=>r.status==='rejected')?.reason.statusCode,409)
  const first=await read(s),thread=await readThread(pool,s)
  assert.equal(thread.rev,t.rev+1)
  assert.equal(first.rev,v.rev+1)
  assert.equal(thread.pins.sales,salesPin(first))
  assert.equal(thread.turns[0].saved,undefined)
  assert.deepEqual(thread.turns[1].saved,{version:1,content:first.draft?.content})
  assert.notEqual(thread.turns[1].output,first.draft?.content)
  await rejected(confirm(s,thread,'再次确认'),409)
  const updated=await confirm(s,await propose(s,first),'  请核对二号线的规格。  ')
  assert.deepEqual(updated.turns.at(-1)?.saved,{version:2,content:'请核对二号线的规格。'})
  assert.equal(updated.pins.sales,salesPin(await read(s)))
  assert.deepEqual(await readThread(pool,s),updated)
})

test('对话 · 对话行写入失败与证据不一致，实际私稿、活动和版本全部回滚',async()=>{
  const s=await setup(),v=await check(s)
  const edited=proposal(v)
  edited.refs[2].quote='错误引文'
  const bad=await propose(s,v,[edited])
  await rejected(confirm(s,bad),409)
  assert.deepEqual(await read(s),v)
  const t=await propose(s,v)
  // Simulate failure on the final conversation UPDATE in the disposable DB.
  await pool.query("ALTER TABLE flows ADD CONSTRAINT reject_test_save CHECK (NOT ((body -> 'turns' -> -1) ? 'saved')) NOT VALID")
  try{
    await assert.rejects(confirm(s,t),{code:'23514',constraint:'reject_test_save'})
  }finally{
    await pool.query('ALTER TABLE flows DROP CONSTRAINT reject_test_save')
  }
  assert.deepEqual(await read(s),v)
  assert.deepEqual(await readThread(pool,s),t)
  assert.equal((await pool.query('SELECT id FROM drafts WHERE generation=$1',[v.generation])).rowCount,0)
  assert.equal((await confirm(s,t)).turns.at(-1)?.saved?.version,1)
})

test('对话 · 会话切换、跨角色确认、跨工作台引用失效及撤权均禁止保存',async()=>{
  const s=await setup(),v=await check(s)
  await scoped(pool,s,'meeting',c=>c.query("INSERT INTO flows(tenant,scope,body) VALUES($1,'meeting','{}')",[s.tenant]))
  const t=await propose(s,v,undefined,{meeting:'1'})
  const lin=await switchRole(s,'lin')
  await rejected(confirm(s,t),409)
  await rejected(confirm(lin,t),409)
  const zhou=await switchRole(lin,'zhou')
  await rejected(confirm(zhou,t),404)
  const d=await switchRole(zhou,'director')
  await scoped(pool,d,'meeting',c=>c.query("UPDATE flows SET rev=rev+1 WHERE scope='meeting'"))
  await rejected(confirm(d,t),409)
  assert.equal((await readThread(pool,d)).expired,true)
  const newThread=await propose(d,v)
  await act(d,v,'draftRight',{enabled:false})
  await rejected(confirm(d,newThread),409)
  assert.equal((await read(d)).draft,null)
})
