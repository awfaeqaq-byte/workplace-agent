import assert from 'node:assert/strict'
import test from 'node:test'
import {batchSize,trialGroups,timeSample,deliveryWindow,missRate} from '../shared/trial.ts'

test('J7a · 固定分母下逐组核对按期办结、漏单和百分比',()=>{
  assert.deepEqual(trialGroups.map(row=>missRate(batchSize,row.completed)),[
    {missed:4,percent:20},{missed:2,percent:10},{missed:1,percent:5}
  ])
  assert.equal(missRate(10,6).percent-missRate(10,9).percent,30)
  assert.deepEqual(missRate(20,20),{missed:0,percent:0})
  assert.deepEqual(missRate(20,0),{missed:20,percent:100})
  for(const n of [-1,0.5,NaN,21])assert.throws(()=>missRate(20,n))
  assert.throws(()=>missRate(0,0))
})
test('J7a · 耗时中位数保留样本量，空白不算零，不能多于按期办结数',()=>{
  assert.equal(timeSample('',9),null)
  assert.deepEqual(timeSample('1, 3，4 12',4),{n:4,median:3.5})
  assert.deepEqual(timeSample('16、0、9',3),{n:3,median:9})
  assert.deepEqual(timeSample('0.1,0.2',2),{n:2,median:0.15})
  assert.deepEqual(timeSample('0.01,0.02',2),{n:2,median:0.015})
  for(const s of ['1,2,3','abc','-3','1,','1.001','1e9'])assert.equal(timeSample(s,2),'invalid')
})
test('E4 · 按时发现仍可能错过送达窗口，10:05 时机会已关闭',()=>{
  assert.deepEqual(deliveryWindow(2,6),{found:true,delivered:false,lateBy:1})
  assert.equal(deliveryWindow(2,4).delivered,true)
  assert.equal(deliveryWindow(5,5).found,false)
  assert.equal(deliveryWindow(2,5).delivered,false)
  assert.throws(()=>deliveryWindow(3,2))
})
