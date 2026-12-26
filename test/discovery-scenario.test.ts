import test from 'node:test'
import assert from 'node:assert/strict'
import type {Economics} from '../shared/discovery.ts'
import {asEstimate,simulate,parseMoney,plotRange,sliderBounds} from '../src/discovery-scenario.ts'

const report:Economics={
  mode:'estimate',currency:'元',group:'机械臂 A01',missing:[],workings:[],conclusion:'原报告',
  netInvestment:76000,monthlySavings:7800,annualDifference:17600,paybackMonths:9.74
}

test('设备换新 · 以维持现状为零线，原始投入和月省金额得到 6、12、24 个月累计差额',()=>{
  const source=asEstimate(report)
  assert.ok(source)
  for(const [months,delta] of [[6,-29200],[12,17600],[24,111200]] as const){
    const result=simulate(source,months)
    assert.equal(result.start,-76000)
    assert.equal(result.end,delta)
    assert.equal(result.kind,'payback')
    assert.equal(result.crossing?.toFixed(2),'9.74')
  }
  const changed=simulate({...source,monthlySavings:4000},12)
  assert.equal(changed.end,-28000)
  assert.equal(changed.crossing,19)
  assert.equal(report.monthlySavings,7800)
  assert.equal(report.annualDifference,17600)
})

test('设备换新 · 缺项、部分、乐观、有争议或不可靠数据均不提供交互推算，美元保持原币种',()=>{
  assert.equal(asEstimate(undefined),undefined)
  for(const patch of [
    {mode:'partial'},{mode:'optimistic'},{missing:['安装费']},{quoteIssue:'原报价撤回'},
    {monthlySavings:undefined},{netInvestment:NaN},{monthlySavings:Infinity},
    {netInvestment:Number.MAX_SAFE_INTEGER},{currency:'其他'}
  ]){
    assert.equal(asEstimate({...report,...patch} as Economics),undefined)
  }
  const dollars=asEstimate({...report,currency:'美元',paybackMonths:undefined})
  assert.equal(dollars?.currency,'美元')
  assert.equal(dollars?.netInvestment,76000)
  assert.equal(dollars?.monthlySavings,7800)
})

test('设备换新 · 负数和零不产生虚假的回本月数，负投入叠加负节省代表初期优势随后耗尽',()=>{
  const scenario=(netInvestment:number,monthlySavings:number)=>simulate({netInvestment,monthlySavings},12)
  assert.equal(scenario(76000,-500).kind,'no-payback')
  assert.equal(scenario(76000,0).crossing,undefined)
  assert.equal(scenario(0,0).kind,'equal')
  assert.equal(scenario(0,0).start,0)
  assert.equal(scenario(0,300).kind,'immediate')
  assert.equal(scenario(0,-10).kind,'no-payback')
  assert.equal(scenario(-600,0).kind,'immediate')
  assert.equal(scenario(-600,50).end,1200)
  assert.equal(scenario(-600,-100).kind,'erosion')
  assert.equal(scenario(-600,-100).crossing,6)
  assert.equal(scenario(-600,-100).end,-600)
  assert.equal(scenario(1.2,0.1).end,0)
  assert.equal(scenario(0.36,0.03).crossing,12)
})

test('设备换新 · 仅解析完整金额，未输入、非数字、越界与超过两位小数时暂停图形',()=>{
  for(const [text,n] of [['76,000',76000],['−12.30',-12.3],['0',0],['.5',0.5],['-0.01',-0.01]] as const)
    assert.equal(parseMoney(text),n)
  for(const text of ['',' ','-','NaN','1e20','1,23','1.001','100万元','9007199254740991','1.2.3'])
    assert.equal(parseMoney(text),undefined)
})

test('设备换新 · 坐标轴始终容纳原报告、个人试算与零线，零值横线不会塌陷',()=>{
  for(const [netInvestment,monthlySavings] of [[76000,7800],[0,0],[-50,5],[300,-25],[-100,-20],[1.26,0.01]]){
    const a=simulate({netInvestment,monthlySavings},12)
    const b=simulate({netInvestment:0,monthlySavings:0},12)
    const scale=plotRange(a,b)
    for(const v of [a.start,a.end,b.start,b.end,0])assert.ok(scale.y(v)>0&&scale.y(v)<100)
    assert.ok(scale.y(-1)>scale.y(0))
    const {min,max,step}=sliderBounds(netInvestment,monthlySavings*12)
    assert.ok(min<=netInvestment&&max>=netInvestment&&min<max&&step>=0.01)
  }
})
