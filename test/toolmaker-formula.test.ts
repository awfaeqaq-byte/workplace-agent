import assert from 'node:assert/strict'
import test from 'node:test'
import {recipe} from '../server/kernel/recipe.ts'
import {executeCode,sourceData,trialCode} from '../server/kernel/sandbox.ts'

const signal=()=>AbortSignal.timeout(10000)
const run=async(goal:string,text:string)=>{
  const data=sourceData(text)
  const formula=recipe(goal,data)
  assert.ok(formula)
  return executeCode(formula.code,data,signal())
}

test('本地工具 · “合计数量”不误识别为计数，不猜测未指定口径或丢掉复合条件',async()=>{
  const text='产线,数量\n甲,7\n甲,3'
  assert.deepEqual(await run('按产线合计数量',text),[{组:'甲',合计:10,记录数:2}])
  assert.deepEqual(await run('统计数量平均值',text),[{组:'全部',平均值:5,记录数:2}])
  assert.deepEqual(await run('按产线计数',text),[{组:'甲',记录数:2}])
  for(const goal of ['统计数量','按产线合计数量并计数','合计数量后扣除退款','只看甲合计数量']){
    assert.equal(recipe(goal,sourceData(text)),undefined,goal)
  }
})

test('本地工具 · 平均值按十进制先除再转成数值，独立样例和换表复算遵守相同口径',async()=>{
  const initial='产线,金额\n甲,0.1\n甲,0.2\n甲,0.3\n乙,-0.1\n乙,-0.2\n乙,-0.3'
  const formula=recipe('按产线计算金额平均值',sourceData(initial))
  assert.ok(formula)
  const sample='金额,产线\n0.1,丙\n0.2,丙\n0.3,丙'
  const result=await trialCode(formula.code,initial,[{input:sample,expected:'[{"组":"丙","平均值":0.2,"记录数":3}]'}],signal())
  assert.deepEqual(result.output,[{组:'甲',平均值:0.2,记录数:3},{组:'乙',平均值:-0.2,记录数:3}])
  assert.deepEqual(await executeCode(formula.code,sourceData('产线,金额\n丁,1e-30\n丁,0\n戊,1\n戊,0\n戊,0'),signal()),
    [{组:'丁',平均值:5e-31,记录数:2},{组:'戊',平均值:1/3,记录数:3}])
})

test('本地工具 · 错误定位到数据记录和当前列序，单元格内容不会出现在提示里',async()=>{
  const bad='产线,单价,数量\n甲,3,5\n乙,内部单据,2'
  await assert.rejects(run('按产线汇总数量×单价',bad),e=>{
    assert.ok(e instanceof Error)
    assert.match(e.message,/第 2 条记录.*第 2 列.*数值/)
    assert.doesNotMatch(e.message,/内部单据/)
    return true
  })
  await assert.rejects(run('按产线汇总数量','产线,数量\n甲,1\n,2'),/第 2 条记录.*第 1 列.*分组/)
  await assert.rejects(run('按产线计算数量最大值','数量,产线\n,甲'),/第 1 条记录.*第 1 列.*数值/)
  await assert.rejects(run('合计数量','产线,数量\n甲,1e99'),/第 1 条记录.*第 2 列.*精度/)
  await assert.rejects(run('合计数量','产线,数量\n甲,9007199254740991\n甲,1'),/合计.*精度/)
})

test('本地工具 · 样例运行异常标明是哪一组，脚本抛出的任意内容不能进入诊断',async()=>{
  const text='产线,金额\n甲,1'
  const formula=recipe('合计金额',sourceData(text))
  assert.ok(formula)
  const examples=[{input:text,expected:'[{"组":"全部","合计":1,"记录数":1}]'},{input:'产线,金额\n乙,',expected:'[]'}]
  await assert.rejects(trialCode(formula.code,text,examples,signal()),/第 2 个独立样例.*第 1 条记录.*第 2 列/)
  await assert.rejects(executeCode('throw Error("CELL_NUMBER:1:2 内部单据")',sourceData(text),signal()),e=>{
    assert.ok(e instanceof Error)
    assert.doesNotMatch(e.message,/内部单据|第 1 条记录/)
    return true
  })
})
