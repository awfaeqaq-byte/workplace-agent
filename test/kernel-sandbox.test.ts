import {test} from 'node:test'
import assert from 'node:assert/strict'
import {executeCode,sourceData,trialCode,normalizeCode} from '../server/kernel/sandbox.ts'

const sample='班组,工时,数量\n甲,3,120\n甲,2,60\n乙,5,250'
const code='const perTeam={}; for(const r of rows){const t=perTeam[r["班组"]]??={hours:0,n:0}; t.hours+=Number(r["工时"]); t.n+=Number(r["数量"])} return Object.fromEntries(Object.entries(perTeam).map(([k,t])=>[k,t.n/t.hours]))'
const run=(body:string,input=sample)=>executeCode(body,sourceData(input),AbortSignal.timeout(8000))
test('新工具 · 任意新算法真实处理两批数据，核对独立样例和输出',async()=>{
  assert.deepEqual(await run(code),{甲:36,乙:50})
  assert.deepEqual(await run(code,'班组,工时,数量\n海,2,128'),{海:64})
  const result=await trialCode(code,sample,[{input:'班组,工时,数量\n南,4,40',expected:'{"南":10}'}],AbortSignal.timeout(8000))
  assert.deepEqual(result.output,{甲:36,乙:50})
  assert.equal(result.cases,1)
  await assert.rejects(trialCode(code,sample,[{input:sample,expected:'{"甲":0}'}],AbortSignal.timeout(8000)),/样例/)
  assert.equal(normalizeCode('~~~js\nreturn rows.length\n~~~'),'return rows.length')
  assert.equal(normalizeCode('function analyze(rows){return rows.length}').includes('return analyze('),true)
})
test('新工具 · 多行和中文表头、JSON、原始全文均可用，错误表格停止',async()=>{
  assert.deepEqual(await run('return rows[0]','名字,备注\n"南区,甲","先查\n证据"'),{名字:'南区,甲',备注:'先查\n证据'})
  assert.equal(await run('return rows[0]["零"]', '[{"零":0}]'),0)
  assert.equal(await run('return text.length','会议已确认'),5)
  assert.throws(()=>sourceData('字段,字段\n1,2'),/唯一/)
  assert.throws(()=>sourceData('名称,数量\n南区,12\nA'),/表格/)
})
test('新工具 · 隔离运行，无主机接口，无跨次全局状态，大输出或死循环中止',async()=>{
  const out=await run('globalThis.pinned=19;return [typeof require,typeof process,typeof fetch,typeof WebSocket,typeof navigator,typeof console]')
  assert.deepEqual(out,Array(6).fill('undefined'))
  assert.equal(await run('return typeof pinned'),'undefined')
  await assert.rejects(run('while(true){}'),/超时|预算/)
  await assert.rejects(run('return "a".repeat(200000)'),/输出/)
  await assert.rejects(run('return 1/0'),/有限|有效/)
  await assert.rejects(run('return Promise.resolve(1)'),/异步|有效/)
  await assert.rejects(run('return undefined'),/有效/)
  const c=new AbortController()
  c.abort()
  await assert.rejects(executeCode(code,sourceData(sample),c.signal),{name:'AbortError'})
  assert.equal(await run('return rows.length'),3)
})
