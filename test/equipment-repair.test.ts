import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import type {Economics} from '../shared/discovery.ts'
import {previewInspection} from '../server/live/inspection.ts'
import {equipmentLines} from '../shared/equipment-update.ts'
import {equipmentRecap} from '../server/kernel/report-recap.ts'
import {compareRepair,repairBasis,emptyRepair,type RepairDraft} from '../src/equipment-repair.ts'

const goal='巡检设备，评估换新成本。'
const inspect=(notes:string)=>previewInspection({goal,notes},AbortSignal.timeout(3000))
const sample=await readFile('docs/examples/equipment-inspection.csv','utf8')
const report=await inspect(sample)
const review=report.discovery!.equipmentReview!
const east=review.items.find(i=>i.group.startsWith('东线 / 搬运'))!.economics
const today=new Date(Date.parse(report.at)+8*3600000).toISOString().slice(0,10)
const later='2099-01-01'
const trial:RepairDraft={fee:'22000',stop:'4000',loss:'3500',care:'1000',through:later,
  replacementThrough:later,coverage:'24',basis:'history',confirmed:true}
const run=(patch:Partial<RepairDraft>={},months:6|12|24=12,e=east,day=today)=>{
  const base=repairBasis(e,day)
  assert.ok(base.value,base.issue)
  return compareRepair(base.value,{...trial,...patch},months,day)
}

test('同一设备的维持、维修和换新基数只来自完整的本岗核算，按证据范围展示周期反转',()=>{
  assert.deepEqual(east.costBasis,{at:report.at,keepMonthly:9000,replacementMonthly:2500,replacementNet:60000})
  for(const item of review.items.filter(i=>i.economics.mode!=='estimate')){
    assert.equal(item.economics.costBasis,undefined)
    assert.equal(repairBasis(item.economics,today).value,undefined)
  }
  const before=JSON.stringify(east)
  const r=run().result!
  assert.deepEqual([r.keep,r.repair,r.replace],[108000,80000,90000])
  assert.equal(r.margin,10000)
  assert.equal(r.quoteCeiling,32000)
  assert.equal(r.monthlyCeiling,5333.33)
  assert.deepEqual(r.best,['repair'])
  assert.deepEqual(r.periods.map(p=>[p.months,p.best]),[[6,['repair']],[12,['repair']],[24,['replace']]])
  const long=run({},24).result!
  assert.deepEqual([long.keep,long.repair,long.replace,long.margin],[216000,134000,120000,-14000])
  assert.deepEqual(run({coverage:'12'}).result!.periods.map(p=>p.months),[6,12])
  assert.equal(JSON.stringify(east),before)
  assert.doesNotMatch(equipmentRecap(report.discovery),/costBasis|replacementMonthly|22,000|80,000|134,000/)
  assert.doesNotMatch(equipmentLines(review).join('\n'),/costBasis|replacementMonthly|维修效果|维修试算/)
})

test('核价与维修持续效果需要独立依据；空白、无效日期、负数和超过分的输入不给排序',()=>{
  for(const field of ['fee','stop','loss','care','through','replacementThrough','coverage','basis'] as const){
    const r=run({[field]:''})
    assert.equal(r.result,undefined,field)
    assert.ok(r.issue)
  }
  for(const value of ['1.001','-1','1.3元','1e10','0,23','--3','9007199254740991','Infinity']){
    assert.equal(run({fee:value}).result,undefined,value)
  }
  assert.equal(run({confirmed:false}).result,undefined)
  assert.equal(run({through:'2026-02-29'}).result,undefined)
  assert.equal(run({replacementThrough:'2012-02-12'}).result,undefined)
  assert.equal(run({coverage:'12'},24).result,undefined)
  assert.equal(run({coverage:'6.5'}).result,undefined)
  assert.equal(run({coverage:'-24'}).result,undefined)
  assert.equal(run({coverage:'0'}).result,undefined)
  assert.equal(run({basis:'unknown'} as never).result,undefined)
  assert.equal(run({through:today,replacementThrough:today}).result?.repair,80000)
  assert.equal(run({...emptyRepair}).result,undefined)
  assert.equal(run({fee:'0',stop:'0',loss:'0',care:'0'}).result?.repair,0)
})

test('分位临界值、持平、净回收与负上限不会错误给出采购或维修结论',()=>{
  assert.deepEqual(run({fee:'32000'}).result?.best,['repair','replace'])
  assert.equal(run({fee:'32000.01'}).result?.margin,-.01)
  assert.equal(run({fee:'31999.99'}).result?.margin,.01)
  assert.equal(run({loss:'4333.33'}).result?.margin,.04)
  assert.equal(run({loss:'4333.34'}).result?.margin,-.08)
  assert.equal(run({loss:'8000'}).result?.quoteCeiling,undefined)
  assert.equal(run({stop:'72000'}).result?.monthlyCeiling,undefined)
  const low={...east,netInvestment:-50000,annualDifference:128000,costBasis:{...east.costBasis!,replacementNet:-50000}}
  const out=run({},12,low).result!
  assert.equal(out.replace,-20000)
  assert.equal(out.margin,-100000)
  assert.equal(out.quoteCeiling,undefined)
  assert.equal(out.monthlyCeiling,undefined)
  const tie={...east,netInvestment:78000,annualDifference:0,costBasis:{...east.costBasis!,replacementNet:78000}}
  const three=run({fee:'50000'},12,tie).result!
  assert.deepEqual(three.best,['keep','repair','replace'])
})

test('旧档、报价已撤销、费用冲突、错币种、损坏或过期的原报告拒绝推断',()=>{
  const good={source:1,state:'used',currency:'元',value:72000,detail:'',validTo:today}
  for(const patch of [
    {costBasis:undefined},{mode:'partial'},{mode:'optimistic'},{missing:['安装费']},{quoteIssue:'撤销'},
    {costBasis:{...east.costBasis,at:'unknown'}},{costBasis:{...east.costBasis,keepMonthly:-1}},
    {costBasis:{...east.costBasis,replacementNet:Infinity}},{annualDifference:0},{monthlySavings:5000},{netInvestment:30000},
    {netInvestment:60000.01},{monthlySavings:6499.99},{annualDifference:18000.01},
    {quoteChecks:[]},{quoteChecks:[good,good]},{quoteChecks:[{...good,currency:'美元'}]},
    {quoteChecks:[{...good,validTo:'2002-01-01'}]},{quoteChecks:[{...good,state:'excluded'}]}
  ])assert.equal(repairBasis({...east,...patch} as Economics,today).value,undefined,JSON.stringify(patch))
  const dated={...east,quoteChecks:[good]} as Economics
  assert.equal(run({replacementThrough:''},12,dated).result?.repair,80000)
  assert.equal(repairBasis(dated,later).value,undefined)
  assert.equal(repairBasis(east,'2020-01-01').value,undefined)
})

test('单机的年费用、美元、费用已含关系均沿用原账，不把年金额当月金额',async()=>{
  const data=['设备,新机报价(美元),报价有效至,旧机残值(美元),安装调试费(美元),切换停机损失(美元),年停机损失(美元),年维护费(美元),新机年停机损失(美元),新机年维护费(美元)',
    'AX-06,72000,'+later+',24000,8000,4000,81600,26400,19200,10800'].join('\n')
  const e=(await inspect(data)).discovery!.economics!
  assert.equal(e.currency,'美元')
  assert.equal(e.costBasis?.keepMonthly,9000)
  assert.equal(e.costBasis?.replacementMonthly,2500)
  assert.equal(run({},12,e).result?.repair,80000)
  const covered=(await inspect(data.replace('年停机损失(美元)','年停机损失(美元)含维护费').replace('81600,','108000美元,'))).discovery!.economics!
  assert.equal(covered.costBasis?.keepMonthly,9000)
  assert.equal(run({},12,covered).result?.keep,108000)
  const fractional=(await inspect(data.replace(',81600,',',81601,'))).discovery!.economics!
  assert.equal(fractional.monthlySavings,6500.08)
  assert.equal(run({},12,fractional).result?.keep,108001)
  assert.equal(run({},24,fractional).result?.keep,216002)
})
