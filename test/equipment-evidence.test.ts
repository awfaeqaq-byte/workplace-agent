import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {discover} from '../server/live/discovery.ts'
import type {LiveJob,LiveRun} from '../shared/live.ts'

const at='2026-12-25T03:00:00Z'
const goal='巡检设备运行情况，核对换新成本'
const header='机台,日期,停机分钟,良品率,新机报价(元),报价状态,旧机残值(元),安装调试费(元),切换停机损失(元),月停机损失(元),月维护费(元),新机月停机损失(元),新机月维护费(元)'
const row=(day:number,price=72000,status='有效',stop=8,quality=99)=>
  ['X-18','2026-12-'+day,stop,quality+'%',price,status,24000,8000,4000,6800,2200,1600,900].join(',')
const table=(...rows:string[])=>[header,...rows].join('\n')
const base=table(row(24))
const history=[row(20,118000),row(21,118000),row(22,118000)]
function inspect(excerpt:string,runs:LiveRun[]=[]){
  const job:LiveJob={id:'equipment-test',goal,notes:excerpt,query:'',urls:[],everyMinutes:30,status:'active',createdAt:at,rev:1,nextAt:null,runs}
  const report:LiveRun={at,goal,evidence:[{at,excerpt,digest:createHash('sha256').update(excerpt).digest('hex'),title:'本机资料',url:''}],
    summary:'',metrics:[],changes:[],trace:[],warnings:[],findings:[],next:[],reused:false}
  const data=discover(job,report)
  assert.ok(data)
  report.discovery=data
  return {report,data,e:data.economics!}
}
test('单机和多机都只以有效的实际工况决定优先级，价格与费用不叠加为紧急风险',()=>{
  const changes=table(...history,row(23,160000,'有效',45))
  for(const raw of [changes,changes+'\n'+row(23).replace('X-18','Y-22')]){
    const {data}=inspect(raw)
    assert.equal(data.priority,'review')
    assert.ok(data.signals.some(s=>s.dimension==='采购价'))
    assert.ok(data.signals.some(s=>s.dimension==='可用性'))
  }
  const urgent=inspect(table(...history,row(23,72000,'有效',45,90)))
  assert.equal(urgent.data.priority,'urgent')
  assert.equal(urgent.data.equipmentReview,undefined)
  assert.match(urgent.data.summary,/报价也在下降/)
  assert.equal(urgent.e.annualDifference,18000)
  for(const raw of [changes.replace('45,99%','-4,90%'),changes.replace('45,99%','45,120%')]){
    assert.equal(inspect(raw).data.priority,'review')
    assert.doesNotMatch(inspect(raw).data.evidence.join(''),/-4分钟|120%/)
  }
})
test('单机遇到无效观测、费用期间或单位冲突时不提供回本期，也不假定冲突费用为零',()=>{
  for(const raw of [table(row(26)),table(row(23),row(23)),
    header+',旧机成本月份,新机成本月份\n'+row(23)+',2026-10,2026-11',
    base.replace('1600,900','1600,900美元')]){
    const {e}=inspect(raw)
    assert.equal(e.mode,'partial')
    assert.equal(e.costBasis,undefined)
    assert.equal(e.paybackMonths,undefined)
    assert.doesNotMatch(e.conclusion,/最快|少支出/)
    assert.match(e.conclusion,/日期|月份|单位|周期/)
  }
})
test('历史报价必须在当次观测时有效且为正值，撤回价不能衬托现价降幅',()=>{
  for(const old of [row(21,118000,'撤销'),row(21,0)]){
    const previous=[history[0],old,history[2]]
    const latest=row(23,72000,'有效',45,90)
    const variants=[inspect(table(...previous,latest)),inspect(table(latest),previous.toReversed().map(r=>inspect(table(r)).report))]
    for(const {data,e} of variants){
      assert.ok(!data.signals.some(s=>s.dimension==='采购价'))
      assert.doesNotMatch(data.summary,/报价也在下降|报价低于/)
      assert.equal(data.priority,'urgent')
      assert.equal(e.annualDifference,18000)
    }
  }
  assert.ok(inspect(table(row(23)),history.toReversed().map(r=>inspect(table(r)).report)).data.signals.some(s=>s.dimension==='采购价'))
})
test('残值只用可兑现的当前金额，排除账面、估计、比例、过期、未核实和不可兑现值',()=>{
  const append=(name:string,value:string)=>header+','+name+'\n'+row(24)+','+value
  for(const raw of [...['账面残值','预计旧机残值','期末残值','旧机残值率','上次回收价','旧机残值上限','不可变现残值'].map(f=>base.replace('旧机残值',f)),
    append('旧机残值状态','待核实'),append('旧机残值有效至','2026-12-24'),append('残值是否可兑现','否'),
    append('残值币种','USD'),append('旧机残值有效期','30 天'),append('旧机残值失效日','2026-12-25')]){
    const {e}=inspect(raw)
    assert.equal(e.mode,'partial',raw)
    assert.ok(e.missing.includes('旧机可变现残值'))
    assert.equal(e.netInvestment,undefined)
    assert.equal(e.costBasis,undefined)
    assert.equal(e.annualDifference,undefined)
    assert.equal(e.paybackMonths,undefined)
  }
  assert.equal(inspect(append('旧机残值有效至','2026-12-25')).e.annualDifference,18000)
  assert.equal(inspect(append('旧机残值币种','人民币')).e.annualDifference,18000)
  assert.equal(inspect(base.replace('旧机残值','旧机可变现残值')).e.annualDifference,18000)
  assert.equal(inspect(base.replace(',24000,',',0,')).e.annualDifference,-6000)
})
test('只缺残值时列出持平所需的净回收额，不能将门槛代填为估值或跨设备借用',()=>{
  const missing=base.replace(',24000,',',,')
  const {e}=inspect(missing)
  assert.equal(e.mode,'partial')
  assert.match(e.conclusion,/12 个月.*6,000元/)
  assert.match(e.workings.join(''),/72,000元.*8,000元.*4,000元.*6,500元.*6,000元/)
  assert.doesNotMatch(e.conclusion,/少支出|多支出|回本/)
  assert.doesNotMatch(inspect(missing.replace('1600,900','1600,')).e.conclusion,/6,000元/)
  const multi=inspect(header+',残值状态\n'+row(24)+',待确认\n'+row(24).replace('X-18','Y-22')+',已核实').data.equipmentReview!
  assert.equal(multi.items.find(i=>i.group==='X-18')?.economics.mode,'partial')
  assert.equal(multi.items.find(i=>i.group==='Y-22')?.economics.annualDifference,18000)
})
test('折抵后报价不能再扣一遍旧机残值',()=>{
  for(const raw of [header+',报价备注\n'+row(24)+',已扣除旧机残值',base.replace('新机报价','以旧换新后新机报价')]){
    const {e}=inspect(raw)
    assert.equal(e.mode,'partial')
    assert.equal(e.annualDifference,undefined)
    assert.match(e.quoteIssue??'',/折抵|抵扣|扣除|以旧换新/)
  }
  assert.equal(inspect(header+',报价备注\n'+row(24)+',未扣除旧机残值').e.annualDifference,18000)
})
test('同步提示工况、核实过的降价和首年费用方向，普通单价不冒充新机降价',()=>{
  const alarm=table(...history,row(23,100000,'有效',45,90))
  const costly=inspect(alarm)
  assert.equal(costly.e.annualDifference,-10000)
  assert.match(costly.data.summary,/报价也在下降.*12 个月.*多支出 10,000元/)
  const missing=inspect(alarm.replaceAll(',24000,',',,'))
  assert.match(missing.data.summary,/报价也在下降.*残值.*34,000元/)
  const unrelated=inspect(alarm.replace('新机报价','零件单价'))
  assert.doesNotMatch(unrelated.data.summary,/新机报价也在下降/)
  assert.equal(unrelated.data.priority,'urgent')
})
test('异常时长不能恢复原有告警，失效残值不能重复使用，上轮有效金额不补空值',()=>{
  const before=inspect(table(...history,row(23,72000,'有效',45,90)))
  const after=inspect(base.replace('24,8,','24,-2,').replace(',24000,',',,'),[before.report])
  assert.equal(after.data.signals.find(s=>s.field==='停机分钟')?.state,'missing')
  assert.equal(after.e.netInvestment,undefined)
  assert.match(after.e.conclusion,/6,000元/)
})
test('计划或上限不当成本机损失和实测异常，历史中有错误读数也不宣布正常',()=>{
  const duration=base.replace('月停机损失(元)','月停机分钟,每小时停机损失(元)').replace('6800,2200','120,3400,2200')
  assert.equal(inspect(duration).e.annualDifference,18000)
  for(const raw of [
    duration.replace('月停机分钟','目标月停机分钟'),
    duration.replace('月停机分钟','月停机分钟上限'),
    duration.replace('月停机分钟','月均每班停机分钟'),
    base.replace('月停机损失','预计月停机损失'),
    base.replace('月维护费','月维护费预算')
  ]){
    const {e}=inspect(raw)
    assert.equal(e.mode,'partial',raw)
    assert.equal(e.annualDifference,undefined)
  }
  const invalid=inspect('机台,停机分钟\n甲,8\n甲,10\n甲,9\n甲,-3')
  assert.doesNotMatch(invalid.data.summary,/暂未发现明显偏离/)
  assert.match(invalid.data.counter.join(''),/单位|范围/)
  const planned=inspect('机台,目标停机分钟\n甲,8\n甲,10\n甲,9\n甲,50')
  assert.ok(!planned.data.signals.some(s=>s.state==='adverse'))
})
