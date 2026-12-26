import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {previewInspection} from '../server/live/inspection.ts'

const goal='巡检装配线设备运行情况，核对每台的换新成本。'
const text=await readFile(new URL('../docs/examples/equipment-inspection.csv',import.meta.url),'utf8')
const inspect=(data:unknown)=>previewInspection(data,new AbortController().signal)
test('试查一次 · 与定时调查使用相同本地规则，响应没有执行、任务、原文或工具声明',async()=>{
  const out=await inspect({goal,notes:text})
  const review=out.discovery?.equipmentReview
  assert.ok(review)
  assert.equal(review.total,5)
  assert.equal(review.firstIds.length,1)
  const focus=review.items.find(i=>i.id===review.focusId)
  assert.match(focus!.group,/东线.*AX-06/)
  assert.equal(focus?.quoteState,'conditional')
  assert.equal(focus?.economics.annualDifference,18000)
  assert.equal(out.kind,'table')
  assert.deepEqual(Object.keys(out).sort(),['at','discovery','findings','kind','metrics','summary','warnings'])
  assert.ok(!JSON.stringify(out).includes('2026-12-01,99%,8'))
})
test('试查一次 · 严格限制在目标和本次文字，禁止任务、文件授权、后续行动及联网参数',async()=>{
  for(const extra of [{op:'create'},{feed:true},{urls:['https://example.org']},{query:'公开词'},{policy:{}},
    {research:{}},{crm:{}},{actor:'director'},{workFile:{}},{everyMinutes:5},{notes:''},{notes:'x'.repeat(30001)},{notes:'x\0y'},
    {notes:'token=sk-test_something_long_to_be_private_1234567890'},{goal:'x'},{goal:'x'.repeat(301)}])
    await assert.rejects(inspect({goal,notes:'检查库存',...extra}),{statusCode:422})
  await assert.rejects(previewInspection({goal,notes:text},AbortSignal.abort()),{name:'AbortError'})
})
test('试查一次 · 未识别出表格时说明是文字分析，阈值计算保留异常和缺失说明',async()=>{
  const out=await inspect({goal:'确认发货条件',notes:'目前只知道供应商在等采购答复。'})
  assert.equal(out.kind,'text')
  assert.equal(out.metrics.length,0)
  const data=await inspect({goal:'核对良品率低于95%的记录',notes:'日期,良品率\n2026-11-15,98%\n2026-11-16,92%'})
  assert.equal(data.kind,'table')
  assert.ok(data.metrics.some(v=>v.value===92))
})
