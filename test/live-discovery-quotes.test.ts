import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {discover} from '../server/live/discovery.ts'
import {planChecks,finalize} from '../server/live/plan.ts'
import {linkEvidence} from '../server/live/decisions.ts'
import {measure,compileRules,runRules} from '../shared/monitor.mjs'
import type {LiveRun,LiveJob} from '../shared/live.ts'
import {productionSample} from '../src/workspace-samples.ts'

const at='2026-12-24T02:00:00Z'
const goal='检查停机和质量，评估设备换新'
const header='设备,新机报价(元),旧机残值(元),安装调试费(元),切换停机损失(元),月停机损失(元),月维护费(元),新机月停机损失(元),新机月维护费(元)'
const row='胶机12,72000,24000,8000,4000,6800,2200,1600,900'
const local=header+'\n'+row
const unpriced=local.replace('新机报价(元),','').replace('72000,','')
const quote='设备,新机报价(元)'
function sample(text:string,external:string[]=[],runs:LiveRun[]=[],when=at){
  const job:LiveJob={id:'isolated-test',goal,notes:text,query:'',urls:[],everyMinutes:30,status:'active',createdAt:at,rev:1,nextAt:null,runs}
  const evidence=[text,...external].map((excerpt,i)=>({
    title:i===1?'厂商报价':i?'补充公告':'本机资料',url:i?'https://fixtures.invalid/'+i:'',at:when,
    digest:createHash('sha256').update(excerpt).digest('hex'),excerpt
  }))
  const report:LiveRun={at:when,goal,evidence,summary:'',metrics:[],changes:[],trace:[],warnings:[],findings:[],next:[],reused:false}
  const data=discover(job,report)
  assert.ok(data)
  report.discovery=data
  return {job,report,data,e:data.economics!}
}
const add=(keys:string,values:string)=>header+','+keys+'\n'+row+','+values

test('设备换新 · 期限、状态、币种和价格类型按本行核实，拒收时不给出节省额',()=>{
  for(const [field,value,reason] of [
    ['报价有效至','2026-12-23',/到期|过期/],['报价日期','2026-12-25',/未来|晚于|尚未/],
    ['生效日','2027-01-01',/未来|晚于|尚未/],['有效至','2027-02-29',/日期|有效期/],
    ['报价状态','已撤销',/撤销/],['报价状态','已更正',/更正/],['报价状态','草稿',/状态|正式|草稿/],
    ['报价类型','二手',/二手|类型|新机/],['币种','USD',/币种/],['报价有效期','30天',/日期|有效期/],
    ['报价日期','2026-01-01',/30 天|30天/],['报价有效至','',/日期|有效期/]
  ] as const){
    const {e,data}=sample(add(field,value))
    assert.equal(e.mode,'partial',field+value)
    assert.match(e.quoteIssue??'',reason,field+value)
    assert.equal(e.annualDifference,undefined)
    assert.equal(e.paybackMonths,undefined)
    assert.ok(e.missing.includes('新设备报价'))
    assert.equal(data.priority,'review')
    assert.doesNotMatch(data.summary,/少支出|多支出/)
  }
  const e=sample(add('报价日,报价有效至,币种,报价状态','2026-10-01,2026-12-24,CNY,有效')).e
  assert.equal(e.annualDifference,18000)
  assert.match(e.workings.join(''),/2026-12-24/)
  assert.match(sample(local).e.workings.join(''),/未.*有效期/)
})
test('设备换新 · 过往报价、二手出价、订金和预算不能代替采购报价或触发降价建议',()=>{
  for(const field of ['上次新机报价','上一期新机报价','历史机械臂报价','设备预算报价','新机月租报价','新机订金报价','新设备报价（仅供参考）']){
    const {e}=sample(local.replace('新机报价',field))
    assert.equal(e.mode,'partial',field)
    assert.match(e.quoteIssue??'',/报价/)
  }
  const current=sample(add('上期新机报价(元),旧机报价(元)','156000,9000')).e
  assert.equal(current.annualDifference,18000)
  const {data}=sample([header+',旧机报价(元)',...[45000,47000,45000,21000].map(v=>row+','+v)].join('\n'))
  assert.ok(!data.signals.some(s=>s.field==='旧机报价(元)'))
  assert.doesNotMatch(data.summary,/报价低于/)
  const invalid=sample(productionSample.notes.split('\n').map((line,i)=>line+','+(i===0?'报价状态':i===6?'已撤销':'有效')).join('\n'))
  assert.equal(invalid.data.priority,'urgent')
  assert.ok(!invalid.data.signals.some(s=>s.dimension==='采购价'))
  assert.match(invalid.data.summary,/停机|良品率/)
  assert.doesNotMatch(invalid.data.summary,/报价也在下降/)
})
test('设备换新 · 同机多份报价不按末行或最低价代选，调序不改变结论',()=>{
  const lines=['胶机12,72000','胶机12,156000']
  for(const prices of [lines,lines.toReversed()]){
    const {e}=sample(unpriced,[[quote,...prices].join('\n')])
    assert.equal(e.mode,'partial')
    assert.match(e.quoteIssue??'',/多|不唯一/)
    assert.match(e.workings.join(''),/72,000元/)
    assert.match(e.workings.join(''),/156,000元/)
    assert.equal(e.annualDifference,undefined)
    const conflict=sample([header,...prices.map(v=>row.replace(lines[0],v))].join('\n')).e
    assert.equal(conflict.mode,'partial')
    assert.match(conflict.quoteIssue??'',/多|顺序|日期/)
  }
  assert.equal(sample(productionSample.notes).e.annualDifference,17600)
  const [h,...history]=productionSample.notes.split('\n')
  const reversed=sample([h,...history.toReversed()].join('\n')).e
  assert.equal(reversed.mode,'partial')
  assert.match(reversed.quoteIssue??'',/顺序|日期/)
})
test('设备换新 · 时间和撤销只作用于对应设备和对应报价，保留来源序号',()=>{
  const lines=['胶机12,72000,2027-01-01,有效','胶机12,156000,2025-01-01,过期','胶机120,34000,2027-01-01,已撤销']
  for(const prices of [lines,lines.toReversed()]){
    const {e}=sample(unpriced,[[quote+',有效至,报价状态',...prices].join('\n')])
    assert.equal(e.annualDifference,18000)
    assert.match(e.workings.join(''),new RegExp('第 '+(prices.indexOf(lines[0])+1)+' 条'))
    assert.doesNotMatch(e.workings.join(''),/34,000/)
    assert.match(e.workings.join(''),/到期|过期/)
  }
  const plain=quote+'\n胶机12,72000'
  assert.equal(sample(unpriced,[plain,'胶机120的报价已经撤销。']).e.annualDifference,18000)
  const rejected=sample(unpriced,[plain,'胶机12的报价已经撤销。'])
  assert.match(rejected.e.quoteIssue??'',/撤销/)
  const obsolete=sample(unpriced,[quote+',状态\n胶机12,72000,作废'])
  assert.equal(sample(unpriced,[plain],[obsolete.report]).e.mode,'partial')
  assert.equal(sample(unpriced,[plain.replace('72000','70500')],[obsolete.report]).e.annualDifference,19500)
})
test('设备换新 · 分组、状态与规格逐行校验，可读 JSON、制表符和带引号的 CSV',()=>{
  const text=unpriced.replace('设备','产线,机台,负载(kg)').replace('胶机12','二线,胶机12,6')
  const entries=[
    {产线:'二线',机台:'胶机12','负载(kg)':6,'新机报价(元)':72000,有效至:'2027-02-03'},
    {产线:'一线',机台:'胶机12','负载(kg)':6,'新机报价(元)':30000,有效至:'2026-02-03'},
    {产线:'二线',机台:'胶机12','负载(kg)':60,'新机报价(元)':44000,有效至:'2027-01-03'}
  ]
  for(const raw of [JSON.stringify({rows:entries}),[Object.keys(entries[0]).join('\t'),...entries.map(x=>Object.values(x).join('\t'))].join('\n'),
    '产线,机台,负载(kg),新机报价(元),有效至,备注\n二线,胶机12,6,"72,000",2027-02-03,"内部,备注\n第二行"']){
    const {e}=sample(text,[raw])
    assert.equal(e.annualDifference,18000)
    assert.doesNotMatch(e.workings.join(''),/内部,备注|第二行|30,000元/)
    assert.equal(e.group,'二线 / 胶机12')
  }
  assert.equal(sample(text,[JSON.stringify(entries.slice(1))]).e.mode,'partial')
})
test('设备换新 · 维护费缺失只保留乐观边界，残值、币种和周期冲突不得给出回本期',()=>{
  const missing=sample(local.replace('1600,900','1600,')).e
  assert.equal(missing.mode,'optimistic')
  assert.ok(missing.missing.includes('新机月维护费'))
  for(const raw of [local.replace('24000,',','),local.replace('旧机残值(元)','旧机残值(美元)'),local.replace('月维护费(元)','月维护费(元/年)')]){
    const {e}=sample(raw)
    assert.equal(e.mode,'partial')
    assert.equal(e.annualDifference,undefined)
    assert.equal(e.paybackMonths,undefined)
  }
})
test('设备换新 · 过期即使正文和指纹不变也要撤回既有判断并重新提醒',async()=>{
  const text=add('有效至','2026-12-24')
  const now=sample(text,[],[],'2026-12-24T15:59:59Z')
  const signal=new AbortController().signal
  await planChecks(now.job,now.report,[],signal)
  const later=sample(text,[],[now.report],'2026-12-24T16:00:00Z')
  await planChecks(later.job,later.report,[],signal)
  finalize(later.job,later.report,true)
  assert.equal(now.report.discovery?.economics?.mode,'estimate')
  assert.equal(later.report.discovery?.economics?.mode,'partial')
  assert.notEqual(later.report.signal,now.report.signal)
  assert.match(later.report.attention?.text??'',/失去依据|过期/)
  assert.doesNotMatch(later.report.summary,/少支出/)
})
test('设备换新 · 阈值命中后的内外价格对比不能重复引入失效或冲突价格',()=>{
  const inside=add('停机分钟','53')
  const fields=compileRules('停机分钟超过30分钟',measure(inside).fields)
  const summary=(raw:string)=>{
    const {report}=sample(inside,[raw])
    linkEvidence(report,runRules(inside,{fields,terms:[]}))
    return report.findings.join('')+report.next.join('')
  }
  assert.match(summary(quote+'\n胶机12,60000'),/公开价格较低/)
  for(const raw of [quote+',有效至\n胶机12,60000,2014-12-31',quote+',报价状态\n胶机12,60000,作废',quote+'\n胶机12,120000\n胶机12,60000']){
    assert.doesNotMatch(summary(raw),/公开价格较低|比内部值低/)
  }
})

test('普通单价 · 外部报价比较不绕过日期、币种、状态和多行歧义核验',()=>{
  const text='型号,停机分钟,单价(元)\nXR-7,40,90000'
  const fields=compileRules('停机分钟超过30分钟',measure(text).fields)
  const summary=(outside:string[])=>{
    const {report}=sample(text,outside)
    linkEvidence(report,runRules(text,{fields,terms:[]}))
    return report.findings.join('')+report.next.join('')
  }
  const item='型号,单价(元)\nXR-7,79000'
  assert.match(summary([item]),/公开价格较低/)
  for(const raw of [
    ['型号,单价(元),有效至\nXR-7,79000,2026-12-20'],
    ['型号,单价(元),报价状态\nXR-7,79000,已撤回'],
    ['型号,单价(元),币种\nXR-7,79000,美元'],
    [item+'\nXR-7,76000'],[item,item.replace('79000','73000')],[item,'XR-7 的单价已撤销。']
  ])assert.doesNotMatch(summary(raw),/公开价格较低|比内部值低/)
})
test('设备换新 · 本机候选价格可追溯，异币种外价不覆盖完整本机费用',()=>{
  const {e}=sample(local+'\n'+row.replace('72000','156000'))
  assert.deepEqual(e.quoteChecks?.map(c=>[c.record,c.value,c.state]),[[1,72000,'unresolved'],[2,156000,'unresolved']])
  const foreign=sample(unpriced,['设备,新机报价(美元)\n胶机12,9200']).e
  assert.match(foreign.quoteIssue??'',/币种/)
  assert.deepEqual(foreign.missing,['新设备报价'])
  assert.equal(sample(local.replace('新机报价','新设备单价')).e.annualDifference,18000)
  assert.equal(sample(local.replace('新机报价','设备维修报价')).e.mode,'partial')
})
test('设备换新 · 布尔更正标志与明确失效日优先，未说明的相对期限不能猜',()=>{
  for(const [field,value] of [['报价更正标识','是'],['新机报价是否撤销','1'],['已作废','true'],['报价失效日','2026-12-24'],['报价有效期(天)','30'],['撤回标记','未核实']]){
    const {e}=sample(add(field,value))
    assert.equal(e.mode,'partial',field)
    assert.ok(e.quoteIssue)
    assert.equal(e.annualDifference,undefined)
  }
  assert.equal(sample(add('新机报价日,报价更正标识,是否撤销','2026-12-20,否,0')).e.annualDifference,18000)
  const offer=quote+',报价更正标记\n胶机12,72000,否\n胶机12,156000,是'
  assert.equal(sample(unpriced,[offer]).e.annualDifference,18000)
})
