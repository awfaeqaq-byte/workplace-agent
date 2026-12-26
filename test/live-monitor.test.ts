import test from 'node:test'
import assert from 'node:assert/strict'
import {measure,compileRules,runRules} from '../shared/monitor.mjs'

function check(input:string,goal:string){
  const data=measure(input)
  const fields=compileRules(goal,data.fields)
  return {data,fields,...runRules(input,{fields,terms:[]})}
}

test('规则 · 约定时间、时区和钟点不是数值指标，混排时只算明确数值',()=>{
  for(const line of ['核查时间 2026-12-28 15:00','明天上午9：30','计划于17:05','15:30','预计交付 2026-12-31T22:45','UTC+08:00','7:06','提醒 09:30:45']){
    const report=measure(line)
    assert.equal(report.kind,'text',line)
    assert.deepEqual(report.fields,[],line)
    assert.deepEqual(report.metrics,[],line)
  }
  const mixed=measure('采购核查 2026-12-28 15:00\n停机时长：30分钟\n旧机残值：20000元')
  assert.deepEqual(mixed.fields.map(f=>f.name),['停机时长','旧机残值'])
  assert.equal(measure('设备A01: 12').metrics[0]?.value,12)
  assert.equal(measure('产线2: 20台').metrics[0]?.value,20)
  assert.equal(measure('停机时间(分钟)\n23').metrics[0]?.value,23)
})

test('规则 · 单价按表头单位比较，职责重复提到列名时定位有阈值的一处',()=>{
  for(const name of ['单价(元)','单价（元）','单价 / 元','单价 [元]']){
    const r=check('型号,'+name+'\nA-2,97000\nB-1,120000','关注单价走势，单价低于 100,000 元时复核')
    assert.deepEqual(r.fields,[{name,unit:'元',op:'<',limit:100000}])
    assert.equal(r.hits.length,1)
    assert.match(r.hits[0],/A-2/)
    assert.deepEqual(r.warnings,[])
  }
})

test('规则 · 停机分钟和运行小时识别时长单位，边界条件不取整',()=>{
  const input='设备,停机分钟,运行小时\nA,30,16.5\nB,31,18'
  for(const term of ['停机分钟','停机时长','停机时间']){
    const r=check(input,term+'超过30分钟，运行小时不超过16.5小时')
    assert.deepEqual(r.fields,[
      {name:'停机分钟',unit:'分钟',op:'>',limit:30},
      {name:'运行小时',unit:'小时',op:'≤',limit:16.5}
    ])
    assert.equal(r.hits.length,2)
    assert.match(r.hits[0],/B · 停机分钟/)
    assert.match(r.hits[1],/A · 运行小时/)
  }
})

test('规则 · 不把不良品率的条件分配给良品率，优先匹配较长字段',()=>{
  const goal='若不良品率超过2%，通知质检员'
  const r=check('设备,良品率,不良品率（％）\nA,96%,4',goal)
  assert.equal(r.fields[0].op,'delta')
  assert.equal(r.hits.length,1)
  assert.match(r.hits[0],/不良品率/)
  assert.equal(check('设备,良品率\nA,96%',goal).hits.length,0)
  assert.equal(check('设备,rate\nA,96','error_rate > 3').hits.length,0)
  const price=check('设备,单价,折后单价\nA,100,95','折后单价高于90')
  assert.equal(price.fields[0].op,'delta')
  assert.equal(price.hits.length,1)
})

test('规则 · 单位缺失或冲突时不给出伪命中，允许同口径表头补齐单元格单位',()=>{
  const noUnit=check('产品,单价\nA,900','单价低于1000元')
  assert.equal(noUnit.hits.length,0)
  assert.match(noUnit.warnings.join(''),/单价.*单位/)
  assert.equal(check('产品,单价\nA,900','单价低于1000').hits.length,1)
  for(const [input,goal] of [
    ['型号,单价(元)\nA,80','单价低于100美元'],
    ['型号,单价(元)\nA,80美元','单价低于100美元'],
    ['型号,单价\nA,80美元\nA,95','单价低于100美元'],
    ['型号,单价\nA,80元','单价（美元）低于100'],
    ['设备,停机分钟\nA,1','停机分钟低于2小时']
  ]){
    const r=check(input,goal)
    assert.equal(r.hits.length,0)
    assert.match(r.warnings.join(''),/单位/)
  }
  const ok=check('型号,单价（元）\nA,80元\nA,95','单价（元）低于100')
  assert.equal(ok.hits.length,1)
  assert.deepEqual(ok.warnings,[])
})

test('规则 · 多重条件有冲突时标明歧义，单位可区分相同列名',()=>{
  const r=check('产品,单价\nA,5元','单价超过3元或单价低于2元')
  assert.equal(r.hits.length,0)
  assert.match(r.warnings.join(''),/多个|不同|冲突/)
  const rates='产品,单价(美元),单价(元)\nA,2,15'
  const which=check(rates,'单价超过1元')
  assert.equal(which.hits.length,1)
  assert.match(which.hits[0],/单价\(元\)/)
  assert.equal(check(rates,'单价超过1').hits.length,0)
})

test('规则 · 单列报价可复算，单位缩写和复合单位不能被截成裸数字',()=>{
  const data='单价(元)\n90\n120'
  assert.equal(check(data,'单价超过100元').hits.length,1)
  for(const threshold of ['10万','10 亿','10美元','10元/件','10 USD']){
    const r=check(data,'单价超过'+threshold)
    assert.equal(r.hits.length,0,threshold)
    assert.match(r.warnings.join(''),/单位/)
  }
})

test('规则 · 序列化后的离线规则复算 JSON、文本和 CSV，单位变化时停止比较',()=>{
  const first=check('{"单价": "90元"}','单价至少90元')
  const program=JSON.parse(JSON.stringify({fields:first.fields,terms:['停运']}))
  assert.equal(runRules('单价：90元',program).hits.length,1)
  assert.equal(runRules('品名,单价\nA,89元',program).hits.length,0)
  assert.match(runRules('单价：92美元',program).warnings.join(''),/单位/)
  assert.deepEqual(runRules('停运。',program).matched,['停运'])
})

test('分组 · 机台、设备号与产线别名不能把不同设备用作历史读数',()=>{
  for(const key of ['机台','机台编号','机台号','设备号','设备名称','设备型号','机器编号','机器','设备ID','machine_id','Machine ID','deviceId','生产线']){
    const input=key+',良品率,停机分钟\n刀座5,99%,3\n刀座6,99%,2\n刀座7,99%,4\n钢管9,92%,65'
    const {data}=check(input,'检查产线')
    assert.equal(data.groupBy,key)
    assert.equal(data.metrics.length,8)
    assert.ok(data.metrics.every(m=>m.n===0&&!m.previous))
  }
  const result=measure('生产线,机台,良品率\n一,甲,99%\n二,甲,95%\n一,甲,98%')
  assert.equal(result.groupBy,'生产线 / 机台')
  assert.deepEqual(result.metrics.map(m=>m.n),[1,0])
  assert.ok(!measure('设备数量,停机分钟\n3台,10\n4台,12').groupBy)
})
