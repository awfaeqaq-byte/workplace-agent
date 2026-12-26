import test from 'node:test'
import assert from 'node:assert/strict'
import type {Run} from '../shared/kernel.ts'
import {grouped,compareSeries,compareRuns} from '../src/result-comparison.ts'

const raw=(...entries:[string,number][])=>JSON.stringify(entries.map(([组,合计])=>({组,合计,记录数:1})))
const now=raw(['A',6],['合并/工位',-12],['B',1],['本次新增',8])
const before=raw(['合并/工位',4],['A',6],['B',0],['前次独有',10])

test('执行对比 · 按组名而非行序，空缺不当零，负值和零都能核对',()=>{
  const result=compareSeries(grouped(now)!,grouped(before)!)!
  assert.equal(result.matched,3)
  assert.equal(result.unchanged,1)
  assert.deepEqual(result.rows.map(r=>r.delta),[0,-16,1,undefined,undefined])
  assert.deepEqual(result.rows[3],{label:'本次新增',now:8})
  assert.deepEqual(result.rows.at(-1),{label:'前次独有',before:10})
  const decimal=compareSeries(grouped(raw(['A',.3]))!,grouped(raw(['A',.1]))!)
  assert.equal(decimal?.rows[0].delta,.2)
})
test('执行对比 · 不将明细或不同口径的值当作可比组',()=>{
  for(const value of ['','[]','bad','[null]','[42]','{}','[{"合计":0}]','[{"组":"A","合计":null}]','[{"组":"","合计":42}]',
    '[{"组":"A","月":"2","合计":1}]','[{"组":"A","合计":1},{"组":"B","均值":2}]','[{"组":"A","合计":2},null]',
    '[{"组":"a","合计":2,"记录数":-1}]','[{"组":"A","合计":1e70}]',raw(['A',0],['A',1]),raw(['B',1],['B',1])])
    assert.equal(grouped(value),undefined)
  const count=grouped('[{"组":"A","记录数":4}]')!
  assert.equal(count.metric,'记录数')
  assert.equal(compareSeries(grouped(now)!,count),undefined)
})
test('执行对比 · 只读取授权的前一份不同输入，来源或程序不一致则不比较',()=>{
  const r:Run={id:'1',started:'2026-04-01T01:00:00Z',updated:'',model:'rules',status:'done',goal:'合计',source:'本次输入',
    trace:[],mode:'agent',code:'return []',dataVersion:'first',rev:3,computed:before}
  const next:Run={...r,id:'2',started:'2026-04-02T01:00:00Z',computed:now,dataVersion:'second',previousTrial:{id:'1',at:r.started}}
  assert.equal(compareRuns(next,r)?.matched,3)
  assert.equal(compareRuns({...next,skill:'后续另存'},r)?.matched,3)
  assert.equal(compareRuns(next,{...r,skill:'后续另存'})?.matched,3)
  assert.equal(compareRuns(next),undefined)
  for(const patch of [{id:'0'},{code:'return 0'},{started:'expired'},{status:'failed' as const},{columns:['xx']},
    {computed:''},{dataVersion:'second'},{mode:'skill' as const,skill:'属于工具'},{summaryOnly:true},{issue:'先确认'}])
    assert.equal(compareRuns(next,{...r,...patch}),undefined)
})
