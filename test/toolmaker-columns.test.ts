import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempDisposable} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import type {Intent} from '../shared/kernel.ts'
import {WorkFiles,initWorkFiles} from '../server/agent/files.ts'
import {runAgent} from '../server/kernel/agent.ts'
import {claimOne,executeClaim} from '../server/kernel/runtime.ts'
import {missingColumns,observedColumns,sourceData} from '../server/kernel/sandbox.ts'
import {change,enqueue,initStudio,readStudio} from '../server/kernel/store.ts'
import {checkNextWatch,manageWatch,watchDetail} from '../server/kernel/watches.ts'
import {initLiveStore} from '../server/live/store.ts'
import {initSchema} from '../server/store.ts'

const program='return rows.reduce((sum,r)=>sum+(r.类型==="退款"?-Number(r.退款额??0):Number(r.销售额)),0)'
const initial='类型,销售额,退款额,备注\n销售,30,,本期'
const examples=[
  {input:'类型,销售额,备注\n销售,12,核对',expected:'12'},
  {input:'[{"类型":"退款","退款额":3,"样例批注":"仅在测试里出现"}]',expected:'-3'}
]
const base={goal:'按业务类型汇总收支',source:{kind:'note' as const,text:initial},examples}
const signal=()=>AbortSignal.timeout(15000)

test('生成工具 · 独立样例触发的分支参与字段核对，未使用的备注不必保留',async()=>{
  let calls=0
  const run=await runAgent({input:{...base,mode:'author',model:'local'},material:{title:'收支',value:initial,version:'1'},
    signal:signal(),step:async()=>{},ask:async()=>{calls++;return program}})
  assert.equal(calls,1)
  assert.equal(run.computed,'30')
  assert.equal(run.checks,2)
  assert.deepEqual(run.columns,['类型','销售额','退款额'])
})

test('生成工具 · 对照表列数有误时标明样例编号，停止在调用模型之前',async()=>{
  let calls=0
  const invalid={input:'类型,金额\n退款',expected:'0'}
  await assert.rejects(runAgent({input:{...base,examples:[examples[0],invalid],mode:'author',model:'local'},
    material:{title:'收支',value:initial,version:'1'},signal:signal(),step:async()=>{},
    ask:async()=>{calls++;return program}}),/第 2 个独立样例.*列数/)
  assert.equal(calls,0)
})

test('字段探测 · 样例提前返回不会增加无关列，取消时中止探测',async()=>{
  const code='return rows.length<2?0:Number(rows[0].销售额)'
  const data=sourceData(initial+'\n销售,20,,上期')
  const sample=[{input:initial,expected:'0'}]
  assert.deepEqual(await observedColumns(code,data,signal(),sample),['销售额'])
  await assert.rejects(observedColumns(code,data,AbortSignal.abort(),sample),{name:'AbortError'})
})

test('缺列提醒 · 只显示前三个简短字段名，特殊内容按字段次序指明',()=>{
  const columns=['类型','退款额','特殊\n备注','https://invalid.example','不显示']
  assert.equal(missingColumns(columns,columns),'')
  const issue=missingColumns(columns,['类型'])
  assert.match(issue,/退款额.*第 3 项.*第 4 项.*等 4 项/)
  assert.doesNotMatch(issue,/特殊|备注|invalid|不显示/)
})

test('保存工具 · 调换列顺序仍可复算，缺少退款列时手动和后台都不把退款当作零',async()=>{
  await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-toolmaker-'))
  for(const key of Object.keys(process.env))if(key.startsWith('NEXUS_'))delete process.env[key]
  Object.assign(process.env,{NEXUS_DATA_DIR:dir.path,NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LIVE_MODEL:'0'})
  const {openCluster,localRoot}=await import('../server/postgres.ts')
  assert.equal(localRoot,dir.path)
  const db=await openCluster()
  const {pool}=db
  const s={tenant:randomUUID(),actor:'lin' as const,rev:1}
  try{
    await initSchema(pool)
    await initLiveStore(pool)
    await initStudio(pool)
    await initWorkFiles(pool)
    await pool.query('INSERT INTO sessions(id,actor,rev) VALUES($1,$2,1)',[s.tenant,s.actor])
    const execute=async(input:Intent)=>{
      const id=await enqueue(pool,s,{op:'create',key:randomUUID(),input})
      const job=await claimOne(pool)
      assert.ok(job)
      assert.equal(job.id,id)
      await executeClaim(pool,job,signal())
      return (await readStudio(pool,s)).runs.find(r=>r.id===id)!
    }
    const generated=await execute({...base,mode:'custom',model:'rules',code:program})
    assert.equal(generated.status,'done',generated.issue)
    await change(pool,s,{op:'save',id:generated.id,rev:generated.rev,title:'分类收支',description:''})
    const [skill]=(await readStudio(pool,s)).skills
    const files=new WorkFiles(pool,s)
    const [file]=await files.put('本月.csv',Buffer.from('退款额,销售额,类型\n5,,退款\n,30,销售'))
    const {id}=await manageWatch(pool,s,{op:'track',key:randomUUID(),name:file.name,version:file.version,
      skill:skill.id,skillRev:skill.rev,interval:60,confirmed:true})
    const detail=()=>watchDetail(pool,s,id)
    assert.equal(await checkNextWatch(pool,signal()),true)
    assert.equal((await detail()).output,'25')
    const [newer]=await files.update(file.name,file.version,Buffer.from('类型,销售额\n销售,30\n退款,'))
    const run=await execute({goal:'核对本月收支',mode:'skill',model:'rules',skill:{id:skill.id,rev:skill.rev},
      source:{kind:'file',name:newer.name,version:newer.version}})
    assert.equal(run.status,'failed')
    assert.equal(run.computed,undefined)
    assert.match(run.issue!,/缺少.*退款额/)
    assert.equal(await checkNextWatch(pool,signal()),true)
    const paused=await detail()
    assert.equal(paused.status,'paused')
    assert.equal(paused.unread,true)
    assert.equal(paused.output,undefined)
    assert.equal(paused.checked,1)
    assert.equal(paused.changed,0)
    assert.match(paused.issue!,/缺少.*退款额/)
    assert.equal(await checkNextWatch(pool,signal()),false)
  }finally{await db.stop()}
})
