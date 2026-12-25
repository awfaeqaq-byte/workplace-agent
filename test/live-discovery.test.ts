import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {discover} from '../server/live/discovery.ts'
import type {LiveRun,LiveJob} from '../shared/live.ts'

const goal='保障产线效率，降低成本。客户名称为内部机密，不得外发。'
const at='2026-08-21T02:00:00Z'
const job=(runs:LiveRun[]=[],description=goal):LiveJob=>({
  id:'private-job',status:'active',createdAt:at,rev:1,nextAt:null,
  query:'',urls:[],goal:description,everyMinutes:30,notes:'',runs
})
function review(text:string,runs:LiveRun[]=[],description=goal,external=''){
  const evidence=[text,...(external?[external]:[])].map((excerpt,i)=>({
    title:i?'厂商报价':'本机资料',url:i?'https://vendor.example/':'',at,
    digest:createHash('sha256').update(excerpt).digest('hex'),excerpt
  }))
  const run:LiveRun={at,goal:description,evidence,summary:'',metrics:[],changes:[],
    trace:[],warnings:[],findings:[],next:[],reused:false}
  const data=discover(job(runs,description),run)
  assert.ok(data)
  run.discovery=data
  return {run,data}
}
const feed='设备,良品率,停机分钟\nX-19,99%,8\nX-19,99.1%,8\nX-19,99.2%,9\nX-19,99%,7\nX-19,93%,38'
test('主动发现 · 仅有职责时定位同一设备两个方向的不利变化，外查建议不携带内部内容',()=>{
  const {run,data}=review(feed)
  assert.equal(data.priority,'urgent')
  assert.match(data.summary,/X-19.*停机分钟.*良品率/)
  assert.match(data.evidence.join(''),/38分钟/)
  assert.match(data.evidence.join(''),/个百分点/)
  assert.match(data.counter.join(''),/检修/)
  assert.ok(data.search&&data.next.length&&data.economics?.missing.includes('旧机可变现残值'))
  assert.doesNotMatch(data.search,/X-19|内部|客户|38|93|https/)
  assert.equal(review(feed,[run]).data.key,data.key)
  assert.equal(review(feed+'\nX-19,92%,40',[run]).data.key,data.key)
})

test('主动发现 · 换批后用原参考带解除建议，缺值、换单位不算恢复，不重复产生新事件',()=>{
  const {run}=review(feed)
  const missing=review('设备,良品率,停机时间(小时)\nX-19,99%,0.2',[run])
  assert.match(missing.data.summary,/缺少/)
  assert.equal(missing.data.signals.find(s=>s.field==='停机分钟')?.state,'missing')
  const fresh=review('设备,良品率,停机分钟\nX-19,99.1%,8',[run])
  assert.equal(fresh.data.priority,'review')
  assert.match(fresh.data.summary,/回到/)
  assert.notEqual(fresh.data.key,run.discovery?.key)
  assert.ok(fresh.data.signals.every(s=>s.state==='recovered'))
  const repeat=review(fresh.run.evidence[0].excerpt,[fresh.run,run])
  assert.equal(repeat.data.key,fresh.data.key)
})

test('主动发现 · 多批单行数据去重后建基线，来源变更时不沿用',()=>{
  const text=(x:number)=>JSON.stringify([{地区:'西部',退货率:x+'%'}])
  const previous=[1,1.2,1.1].map(v=>review(text(v),[],'管理售后服务').run)
  const d=review(text(8),previous,'管理售后服务').data
  assert.equal(d.priority,'review')
  assert.equal(d.signals[0].basis,'runs')
  assert.equal(d.signals[0].count,3)
  const poll=review(text(8),[previous[0],previous[0],previous[0]],'管理售后服务')
  assert.equal(poll.data.priority,'quiet')
  previous[0].evidence[0].url='https://other.example/'
  assert.equal(review(text(8),previous,'管理售后服务').data.priority,'quiet')
})
test('主动发现 · 多设备的单次读数也能跨批比较，重设来源后不借用旧历史',()=>{
  const text=(x:number)=>'设备,停机分钟\n甲,'+x+'\n乙,90'
  const old=[9,10,8].map(v=>review(text(v)).run)
  const result=review(text(40),old).data
  assert.equal(result.signals.length,1)
  assert.equal(result.signals[0].group,'甲')
  assert.equal(result.signals[0].basis,'runs')
  const changed=review(text(11)).run
  changed.evidence[0].url='https://new.example/'
  assert.equal(review(text(45),[changed,...old]).data.priority,'quiet')
})

test('主动发现 · 不混算不同部门、同义指标或相反走势，也不把高噪声当异常',()=>{
  const base='设备,合格率,停机分钟\n'+['甲','乙'].flatMap(name=>[0,1,2].map(()=>name+',99%,5')).join('\n')
  const mixed=review(base+'\n甲,85%,5\n乙,99%,60')
  assert.equal(mixed.data.priority,'review')
  const dupe=review('部门,成本(元),费用(元)\n销售,100,100\n销售,102,102\n销售,101,101\n销售,132,132')
  assert.equal(dupe.data.priority,'review')
  const opposed=review('设备,合格率,停机分钟\nA,90%,10\nA,90%,10\nA,89%,11\nA,98%,25')
  assert.equal(opposed.data.priority,'review')
  assert.match(opposed.data.counter.join(''),/同期改善/)
  assert.equal(review('设备,停机分钟\nA,5\nA,40\nA,10\nA,30\nA,27').data.priority,'quiet')
  const trend=review('设备,产量(件)\nA,100\nA,95\nA,90\nA,85')
  assert.ok(trend.data.signals[0].trend)
})

test('主动发现 · 同一笔成本推导的毛利和毛利率不能重复升级优先级',()=>{
  const text='部门,营业收入(元),营业成本(元)\n销售,100,50\n销售,100,51\n销售,100,49\n销售,100,83'
  const {data}=review(text,[],'管理经营成本')
  assert.equal(data.priority,'review')
  assert.match(data.counter.join(''),/独立证据/)
  assert.ok(data.signals.some(s=>s.field==='毛利率'))
})

const header='设备,新机报价(元),旧机残值(元),安装调试费(元),切换停机损失(元),月停机损失(元),月维护费(元),新机月停机损失(元),新机月维护费(元)'
test('经营试算 · 同一组按月同口径，显式比较维持和换新，能算出反转价格',()=>{
  const {data}=review(header+'\nA,89000,20000,5000,2000,7500,2100,1200,600')
  const e=data.economics!
  assert.equal(e.mode,'estimate')
  assert.equal(e.netInvestment,76000)
  assert.equal(e.monthlySavings,7800)
  assert.equal(e.paybackMonths,9.74)
  assert.equal(e.annualDifference,17600)
  assert.equal(e.breakEvenPrice,106600)
  assert.match(e.workings.join(''),/115,200元.*97,600元/)
  assert.match(e.workings.join(''),/延后 1 个月.*105,400元.*7,800元/)
  const costlier=review(header+'\nA,115000,20000,5000,2000,7500,2100,1200,600').data
  assert.equal(costlier.economics?.annualDifference,-8400)
  assert.notEqual(costlier.key,data.key)
  const loss=review(header+'\nA,89000,20000,5000,2000,7500,2100,9500,2100').data.economics!
  assert.equal(loss.paybackMonths,undefined)
  assert.match(loss.conclusion,/无法靠节省回本/)
})
test('经营试算 · 按年折月，万元换元，未知成本仅显示乐观下限，混币拒绝套算',()=>{
  const data='设备,新设备价格(万元),旧机残值(元),年停机损失(元),年维护费(元)\n甲,12,20000,96000,24000'
  const e=review(data).data.economics!
  assert.equal(e.mode,'optimistic')
  assert.equal(e.paybackMonths,undefined)
  assert.match(e.conclusion,/最快约 10 个月/)
  assert.ok(e.missing.includes('安装调试费'))
  const bad=review(data.replace('残值(元)','残值(美元)')).data.economics!
  assert.equal(bad.mode,'partial')
  assert.match(bad.workings.join(''),/币种/)
})
test('经营试算 · 同组的公开报价可补入，异组不拼接，不覆盖已有报价',()=>{
  const text='设备,旧机残值(元),月维护费(元),月停机损失(元)\n甲,10000,600,4200'
  const quote='设备,新机报价(元)\n甲,68000'
  const matched=review(text,[],goal,quote).data.economics!
  assert.equal(matched.mode,'optimistic')
  assert.match(matched.workings.join(''),/\[2\] 新机报价/)
  assert.equal(review(text,[],goal,quote.replace('甲','乙')).data.economics?.mode,'partial')
  assert.equal(review(text,[],goal,quote.replace('设备','地区')).data.economics?.mode,'partial')
  const inside=review(header+'\n甲,95000,10000,5000,0,5000,1000,0,0',[],goal,quote).data.economics!
  assert.equal(inside.netInvestment,90000)
  assert.match(inside.workings.join(''),/\[2\].*68,000元.*少支出 9,000元/)
})
test('经营试算 · 月停机时长与小时损失可相乘，不将一班停机数外推到月',()=>{
  const rows='设备,新机报价(元),旧机残值(元),安装调试费(元),切换停机损失(元),月停机分钟,每小时停机损失(元),月维护费(元),新机月停机损失(元),新机月维护费(元)\n甲,70000,10000,0,0,150,2000,500,0,500'
  const {economics:e}=review(rows).data
  assert.equal(e?.monthlySavings,5000)
  assert.equal(e?.paybackMonths,12)
  assert.match(e!.workings.join(''),/2.5 小时/)
  assert.equal(review(rows.replace('月停机分钟','本班停机分钟')).data.economics?.mode,'partial')
})
test('主动发现 · 同名设备按产线分开统计，外部报价需分组维度和值完全一致',()=>{
  const records='产线,设备,停机分钟,旧机残值(元),月停机损失(元),月维护费(元)\n'+
    [10,9,11,45].map(n=>'一线,甲,'+n+',30000,8000,1000\n二线,甲,56,26000,8000,1000').join('\n')
  const quote='产线,设备,新机报价(元)\n一线,甲,90000'
  const inside=review(records,[],goal,quote).data
  assert.equal(inside.signals.length,1)
  assert.equal(inside.signals[0].group,'一线 / 甲')
  assert.equal(inside.signals[0].groupBy,'产线 / 设备')
  assert.equal(inside.economics?.mode,'optimistic')
  assert.equal(review(records,[],goal,quote.replace('产线','班组')).data.economics?.mode,'partial')
  assert.equal(review(records,[],goal,quote.replace('一线','二线')).data.economics?.mode,'partial')
})
test('主动发现 · 只有正文没有可比数值时不虚构结论',()=>{
  const {run}=review(feed)
  run.evidence[0].excerpt='车间暂无新记录。'
  assert.equal(discover(job(),run),undefined)
})

test('费用口径 · 总额已含费用时不再叠加明细，“不含”仍按明细加回',()=>{
  const incl=review(header.replace('月停机损失','月停机损失含维护费')+'\n甲,12500,0,0,0,1000,100,0,0').data.economics!
  assert.equal(incl.monthlySavings,1000)
  assert.equal(incl.annualDifference,-500)
  assert.match(incl.workings.join(''),/不重复/)
  for(const [suffix,net] of [['含安装费',12000],['（含安装）',12000],['不含安装费',15000]] as const){
    const e=review(header.replace('新机报价','新机报价'+suffix)+'\n甲,12000,0,3000,0,1000,100,0,0').data.economics!
    assert.equal(e.netInvestment,net,suffix)
    assert.equal(e.annualDifference,13200-net)
  }
})
test('费用口径 · 月均小时费率需乘以当月时长，缺时长时不当月总额',()=>{
  const raw=header.replace('月停机损失(元)','月均停机损失(元/小时),月停机小时')+'\n甲,12000,0,0,0,500,3,0,0,0'
  const e=review(raw).data.economics!
  assert.equal(e.monthlySavings,1500)
  assert.equal(e.annualDifference,6000)
  assert.equal(review(raw.replace('月停机小时','单班停机小时')).data.economics?.mode,'partial')
  const recurring=review(header.replace('新机报价(元)','新机报价(元/月)')+'\n甲,100,0,0,0,500,30,0,0').data.economics!
  assert.equal(recurring.mode,'partial')
})
const quoteCase='设备,旧机残值(元),安装调试费(元),切换停机损失(元),月停机损失(元),月维护费(元),新机月停机损失(元),新机月维护费(元)\n甲,0,0,0,1000,0,0,0'
const oldQuote='设备,新机报价(元)\n甲,6000'
function corrected(text:string){
  const {run}=review(quoteCase,[],goal,oldQuote)
  run.evidence.push({url:'https://vendor.example/update',at,title:'通知',excerpt:text,digest:'withdraw'})
  run.discovery=discover(job(),run)
  return run
}
test('报价适用性 · 报价撤销或更正时撤下试算，之后旧报价单独重现也不能自动复用',()=>{
  for(const correction of ['设备报价更正，甲的报价6000元已正式撤销。','甲的报价已作废。','原报价已失效。','更正甲的设备报价。']){
    const run=corrected(correction)
    const e=run.discovery!.economics!
    assert.equal(e.mode,'partial',correction)
    assert.equal(e.paybackMonths,undefined)
    assert.equal(run.discovery!.priority,'review')
    assert.match(e.conclusion,/撤销|更正|作废|失效/)
    assert.match(e.workings.join(''),/\[3\]/)
    const stale=review(quoteCase,[run],goal,oldQuote)
    assert.equal(stale.data.economics?.mode,'partial')
    const updated=review(quoteCase,[stale.run,run],goal,oldQuote.replace('6000','60000'))
    assert.equal(updated.data.economics?.annualDifference,-48000)
  }
})
test('报价适用性 · 无关更正、明确否定和其他设备的撤销不误伤当前报价',()=>{
  for(const text of ['供应商更正了电话号码。','甲的报价未撤销。','乙的报价已作废。','乙的报价6000元撤销。','甲的报价7000元已过期。']){
    assert.equal(corrected(text).discovery?.economics?.annualDifference,6000,text)
  }
  const {run}=review(quoteCase,[],goal,oldQuote)
  run.evidence[1].title='设备报价作废通知'
  assert.equal(discover(job(),run)?.economics?.mode,'partial')
})

test('指定资料的单一报价日期有效时才试算，旧日或无效时间仅作线索',()=>{
  const sample=(expiry:string)=>review(quoteCase,[],goal,'设备,新机报价(元),有效至\n甲,6000,'+expiry).data.economics
  assert.equal(sample('2099-12-30')?.mode,'estimate')
  assert.equal(sample('2001-12-30')?.mode,'partial')
  assert.equal(sample('2099-02-30')?.mode,'partial')
})
