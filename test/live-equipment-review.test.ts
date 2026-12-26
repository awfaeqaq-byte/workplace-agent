import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {discover} from '../server/live/discovery.ts'
import type {LiveJob,LiveRun} from '../shared/live.ts'

const at='2026-12-25T01:00:00Z'
const goal='从产线记录巡检设备，核对换新成本'
const header='生产线,机台,日期,良品率,停机分钟,新机报价(元),报价有效至,报价状态,旧机残值(元),安装调试费(元),切换停机损失(元),月停机损失(元),月维护费(元),新机月停机损失(元),新机月维护费(元)'
const csv=(...groups:string[][])=>[header,...groups.flat()].join('\n')
function series(name:string,options:{line?:string;price?:string;expiry?:string;status?:string;resale?:string;quality?:number;downtime?:number;days?:number[]}={}){
  const {line='南区',price='72000',expiry='2027-04-06',status='有效',resale='24000',quality=99,downtime=9,days=[20,21,22,23]}=options
  return days.map((day,n)=>[line,name,day?'2026-12-'+day:'',n===days.length-1?quality+'%':'99%',n===days.length-1?downtime:9,
    price,price?expiry:'',price?status:'',resale,8000,4000,6800,2200,1600,900].join(','))
}
function inspect(text:string,external:string[]=[],runs:LiveRun[]=[],description=goal){
  const job:LiveJob={id:'isolated-equipment',goal:description,notes:text,query:'',urls:[],everyMinutes:30,status:'active',createdAt:at,rev:1,nextAt:null,runs}
  const evidence=[text,...external].map((excerpt,i)=>({
    title:i?'厂商报价':'本机资料',url:i?'https://fixtures.invalid/'+i:'',at,
    digest:createHash('sha256').update(excerpt).digest('hex'),excerpt
  }))
  const report:LiveRun={at,goal:description,evidence,summary:'',metrics:[],changes:[],trace:[],warnings:[],findings:[],next:[],reused:false}
  const data=discover(job,report)
  assert.ok(data)
  report.discovery=data
  const review=data.equipmentReview!
  const get=(group:string)=>{
    const item=review?.items.find(item=>item.group===group)
    assert.ok(item,group)
    return item
  }
  return {data,review,report,get}
}
test('多机巡检 · 同一对象内确认两个运行偏离，同名不同产线不共享报价和残值',()=>{
  const a=series('GX-2',{price:'',downtime:52,quality:90})
  const b=series('GX-2',{line:'北区',price:'156000'})
  const c=series('热封机',{resale:'',downtime:41})
  const d=series('点焊机',{expiry:'2025-02-15'})
  const {review,get,data}=inspect(csv(c,b,d,a))
  const x=get('南区 / GX-2'),y=get('北区 / GX-2'),z=get('南区 / 热封机'),w=get('南区 / 点焊机')
  assert.deepEqual(review.firstIds,[x.id])
  assert.equal(review.focusId,x.id)
  assert.equal(review.total,4)
  assert.equal(new Set(review.items.map(i=>i.id)).size,4)
  assert.deepEqual(x.dimensions.sort(),['可用性','质量'])
  assert.equal(x.observedOn,'2026-12-23')
  assert.equal(x.rows,4)
  assert.equal(x.record,16)
  assert.match(x.evidence.join(''),/52分钟/)
  assert.equal(x.quoteState,'missing')
  assert.equal(x.economics.annualDifference,undefined)
  assert.ok(x.economics.missing.includes('新设备报价'))
  assert.equal(y.economics.annualDifference,-66000)
  assert.equal(y.quoteState,'dated')
  assert.ok(y.quoteKey)
  assert.equal(z.economics.annualDifference,undefined)
  assert.ok(z.economics.missing.includes('旧机可变现残值'))
  assert.equal(w.quoteState,'blocked')
  assert.match(w.economics.quoteIssue??'',/到期/)
  assert.equal(data.economics?.group,x.group)
  assert.doesNotMatch(data.evidence.join(''),/北区|热封机|点焊机/)
  const reversed=inspect(csv(a,d,b,c))
  assert.equal(data.key,reversed.data.key)
  assert.equal(review.focusId,reversed.review.focusId)
  assert.equal(y.quoteKey,reversed.get(y.group).quoteKey)
  assert.equal(y.id,reversed.get(y.group).id)
})
test('多机巡检 · 同期单一偏离可并列，只有实测可用性、效率、质量支持优先核查',()=>{
  const x=series('打印头',{quality:91}),y=series('自动叉车',{downtime:60}),z=series('检测仪')
  const {review,get}=inspect(csv(x,y,z))
  assert.deepEqual(new Set(review.firstIds),new Set([get('南区 / 打印头').id,get('南区 / 自动叉车').id]))
  assert.match(review.reason,/并列/)
  assert.deepEqual(inspect(csv(x,y)).review.firstIds,[])
  assert.deepEqual(inspect(csv(z,series('夹取头',{price:'96000'}))).review.firstIds,[])
  const changed=series('夹取头')
  changed[3]=changed[3].replace(',6800,2200,',',15000,7600,')
  assert.deepEqual(inspect(csv(z,changed)).review.firstIds,[])
})
test('多机巡检 · 日期缺失、不同期、重复和倒序不排先后，旧机与新机费用月份冲突也不出回本期',()=>{
  const a=series('泵机',{quality:89,downtime:45})
  for(const days of [[18,19,20,21],[18,19,20,23],[20,21,22,22],[23,22,21,20],[20,21,22,0],[20,21,22,28]]){
    const {review}=inspect(csv(a,series('焊枪',{days})))
    assert.deepEqual(review.firstIds,[],days.join(','))
    assert.match(review.reason,/日期|时段|周期|同期|时间|观测|先后/)
  }
  const raw=csv(a,series('焊枪')).split('\n').map((line,i)=>line+(!i?',旧机成本月份,新机成本月份':i<=4?',2026-10,2026-11':',2026-11,2026-11')).join('\n')
  const {get}=inspect(raw)
  const pump=get('南区 / 泵机')
  assert.equal(pump.economics.mode,'partial')
  assert.equal(pump.economics.annualDifference,undefined)
  assert.equal(pump.economics.paybackMonths,undefined)
  assert.match(pump.gaps.join(''),/月份|周期/)
  assert.equal(get('南区 / 焊枪').economics.annualDifference,18000)
})
test('多机巡检 · 报价只匹配同组，外表多价停算，混用币种只阻断对应设备，撤销后旧价不复活',()=>{
  const a=series('X-13',{price:''}),b=series('X-130',{price:''}),c=series('X-12',{price:''})
  const offer='生产线,机台,新机报价(元),报价状态\n南区,X-13,72000,有效\n南区,X-13,156000,有效\n南区,X-130,38500,已撤销\n北区,X-12,65000,有效'
  const {get,report}=inspect(csv(a,b,c),[offer])
  assert.equal(get('南区 / X-13').quoteState,'conflict')
  assert.equal(get('南区 / X-130').quoteState,'blocked')
  assert.equal(get('南区 / X-12').quoteState,'missing')
  const retry=inspect(csv(b,c,a),[offer.replace('已撤销','有效')],[report])
  assert.equal(retry.get('南区 / X-130').quoteState,'blocked')
  const wrong=series('喷码机').map(line=>line.replace(',24000,',',24000美元,'))
  const ok=series('喷码机',{line:'北区'})
  const mixed=inspect(csv(ok,wrong))
  assert.equal(mixed.get('南区 / 喷码机').economics.mode,'partial')
  assert.equal(mixed.get('北区 / 喷码机').economics.annualDifference,18000)
})
test('多机巡检 · 缺少基线或完整数据不推断正常，不用其他机器的变化凑出历史',()=>{
  const snapshot=(n:number,now=8)=>'设备,停机分钟\n钻头,'+now+'\n滚筒,'+n
  const prior=[11,12,13,14].map(n=>inspect(snapshot(n)).report)
  const {get,data,review}=inspect(snapshot(15,90),[],prior)
  assert.ok(!data.signals.some(s=>s.group==='钻头'))
  assert.match(get('钻头').gaps.join(''),/历史|基线/)
  assert.deepEqual(review.firstIds,[])
  const missing=inspect('机台,良品率,停机分钟\n甲,95%,58\n乙,,\n丙,88%,80')
  assert.equal(missing.review.total,3)
  assert.match(missing.get('乙').gaps.join(''),/读数|实测/)
  assert.deepEqual(missing.get('乙').dimensions,[])
  assert.ok(!missing.data.signals.length)
})
test('多机巡检 · 只处理前十二个有效组，未分组与遗漏分别计数，不能据此给出全表排名',()=>{
  const table=csv(...Array.from({length:14},(_,i)=>series('滚筒'+i,{quality:i?99:84,downtime:i?9:47})),series('',{days:[23]}))
  const {review}=inspect(table)
  assert.equal(review.total,14)
  assert.equal(review.omitted,2)
  assert.equal(review.invalidRows,1)
  assert.equal(review.items.length,12)
  assert.deepEqual(review.firstIds,[])
  assert.match(review.reason,/未核|不完整|未覆盖|上限/)
  assert.ok(JSON.stringify(review).length<54000)
})
test('多机巡检 · 仅设备表启用，单机和跨部门统计不附加资产信息，分组列重排不改变设备标识',()=>{
  const a=series('半导体磨片机',{price:'',quality:91})
  assert.equal(inspect(csv(a)).review,undefined)
  assert.equal(inspect('部门,维修费(元)\n销售,4\n库存,2').review,undefined)
  const raw=csv(a,series('滚筒'))
  const swapped=raw.split('\n').map(line=>{const [x,y,...rest]=line.split(',');return [y,x,...rest].join(',')}).join('\n')
  assert.equal(inspect(raw).get('南区 / 滚筒').id,inspect(swapped).get('滚筒 / 南区').id)
})
test('多机巡检 · 可导入合成样表同时呈现设备运营、参考报价和换新条件',async()=>{
  const {readFile}=await import('node:fs/promises')
  const text=await readFile(new URL('../docs/examples/equipment-inspection.csv',import.meta.url),'utf8')
  const {review,get}=inspect(text)
  assert.equal(review.costReview,true)
  assert.equal(review.total,5)
  const first=get('东线 / 搬运机械臂 AX-06')
  assert.deepEqual(review.firstIds,[first.id])
  assert.equal(first.economics.annualDifference,18000)
  assert.equal(first.quoteState,'conditional')
  assert.match(first.evidence.join(''),/72,000元.*118,000元/)
  assert.equal(get('西线 / 质检相机 OC-09').quoteState,'missing')
  assert.equal(get('西线 / 点胶机 DG-03').quoteState,'blocked')
  assert.equal(get('东线 / 热封机 HF-17').economics.mode,'partial')
  const old=text.replace('118000,有效','118000,已撤销')
  const revised=inspect(old)
  assert.equal(revised.get(first.group).economics.annualDifference,18000)
  assert.doesNotMatch(revised.get(first.group).evidence.join(''),/118,000元/)
  assert.ok(!revised.data.signals.some(s=>s.group===first.group&&s.dimension==='采购价'))
})
test('多机巡检 · 单纯巡检不要求补充采购资料，不用表中其他机器的日期拼本机记录',()=>{
  const text='机台,日期,良品率,停机分钟\n甲,2026-12-20,99%,8\n乙,2026-12-20,99%,9\n乙,2026-12-21,99%,9\n乙,2026-12-22,99%,9\n甲,2026-12-23,88%,61\n乙,2026-12-23,99%,9'
  const {review,data}=inspect(text,[],[],'持续巡检设备运行情况')
  assert.equal(review.costReview,false)
  assert.equal(data.economics,undefined)
  assert.ok(review.items.every(i=>!/报价|采购|残值|换新/.test(i.action)))
  assert.equal(data.signals.length,0)
  assert.equal(data.priority,'quiet')
})

test('多机巡检 · 未注明的百分比、负时长和超过100%的良品率不能决定优先顺序',()=>{
  const rows=csv(series('钻孔台',{quality:90,downtime:57}),series('热缩机'))
  for(const invalid of [
    rows.replace('90%,57','90%, -3'),
    rows.replace('90%,57','120%,57'),
    rows.replaceAll('%','')
  ]){
    const {review,get}=inspect(invalid)
    assert.deepEqual(review.firstIds,[])
    assert.match(get('南区 / 钻孔台').gaps.join(''),/单位|范围/)
    assert.ok(get('南区 / 钻孔台').dimensions.length<=1)
  }
})
test('多机巡检 · 非主项撤销价在下一轮只剩一台时也不能恢复',()=>{
  const a=series('主线机',{quality:90,downtime:47}),b=series('备机',{status:'已撤销'})
  const {report}=inspect(csv(a,b))
  const next=inspect(csv(series('备机')),[],[report])
  assert.equal(next.review,undefined)
  assert.match(next.data.economics?.quoteIssue??'',/撤销/)
  assert.equal(next.data.economics?.annualDifference,undefined)
})
test('多机巡检 · 明确的费用单位冲突不能降级成按零计费的乐观边界',()=>{
  const wrong=series('搬运臂').map(line=>line.replace(',1600,900',',1600,900美元'))
  const {get}=inspect(csv(wrong,series('控制臂')))
  const first=get('南区 / 搬运臂')
  assert.equal(first.economics.mode,'partial')
  assert.match(first.economics.conclusion,/单位/)
  assert.doesNotMatch(first.economics.conclusion,/最快|回本/)
  assert.equal(get('南区 / 控制臂').economics.annualDifference,18000)
})
