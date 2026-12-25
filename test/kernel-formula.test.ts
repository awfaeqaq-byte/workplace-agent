import {test} from 'node:test'
import assert from 'node:assert/strict'
import {recipe} from '../server/kernel/recipe.ts'
import {executeCode,sourceData} from '../server/kernel/sandbox.ts'
import {runAgent} from '../server/kernel/agent.ts'

const value='产线,数量,单价,负责人\n甲,2,0.10,张\n乙,30,150.73,李\n甲,1,0.10,刘'
const compute=async(goal:string,raw=value)=>{
  const data=sourceData(raw)
  const formula=recipe(goal,data)
  assert.ok(formula,goal)
  return executeCode(formula.code,data,AbortSignal.timeout(5000))
}
test('执行中心 · 从明确的双列任务生成可复用的程序，不用模型，金额按十进制合计',async()=>{
  const result=await runAgent({
    input:{goal:'按产线汇总 数量 × 单价',mode:'agent',model:'rules',source:{kind:'note',text:value}},
    material:{title:'当月结算',version:'1',value},step:async()=>{},signal:AbortSignal.timeout(8000),
    ask:async()=>{throw Error('不该启动模型')}
  })
  assert.equal(result.modelCalls,0)
  assert.deepEqual(result.columns,['产线','数量','单价'])
  assert.deepEqual(JSON.parse(result.computed!),[{组:'甲',合计:0.3,记录数:2},{组:'乙',合计:4521.9,记录数:1}])
  assert.deepEqual(await executeCode(result.code!,sourceData('单价,数量,产线\n2.61,3,丙'),AbortSignal.timeout(5000)),[{组:'丙',合计:7.83,记录数:1}])
  assert.deepEqual(await compute('请把每行的数量乘以单价再求和'),[{组:'全部',合计:4522.2,记录数:3}])
  assert.deepEqual(await compute('按产线计算实收-退款的合计','产线,实收,退款\n二,0.3,0.2\n二,1e-2,-0.10'),[{组:'二',合计:0.21,记录数:2}])
  assert.deepEqual(await compute('合计 物料费 + 加工费','物料费,加工费\n0.1,0.2'),[{组:'全部',合计:0.3,记录数:1}])
})
test('执行中心 · 复合口径、条件与单位不能被忽略，错误输入不按零结算',async()=>{
  for(const goal of ['合计数量*单价后打九折','数量乘以单价再求和，排除甲','合计数量×单价（元）','按产线求和数量*单价，列出前三',
    '合计数量*单价+1','先将数量增加一倍再乘单价求和','按产线计算单价乘数量和其他费用的总和','按负责人和产线汇总单价乘数量',
    '按产线合计数量与单价','合计数量/单价','对比数量乘单价的总和'])assert.equal(recipe(goal,sourceData(value)),undefined,goal)
  assert.ok(recipe('合计单价×数量',sourceData(value)))
  for(const cell of ['','0x10','NaN','9e600','-1元','--','2000000000000000000000000000']){
    await assert.rejects(compute('合计单价×数量','数量,单价\n1,'+cell))
  }
})
