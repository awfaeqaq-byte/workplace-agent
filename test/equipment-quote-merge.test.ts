import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {readTable} from '../shared/monitor.mjs'
import {previewInspection} from '../server/live/inspection.ts'
import {mergeQuotes} from '../shared/equipment-quote-merge.ts'
import {verify} from '../shared/equipment-quote-terms.ts'

const day=(d=0)=>new Date(Date.now()+8*3600000+d*86400000).toISOString().slice(0,10)
const today=day(),expiry=day(10)
const goal='核对停机和质量，评估设备换新成本'
const inspect=(notes:string)=>previewInspection({goal,notes},AbortSignal.timeout(3000))
const costs='旧机残值(元),安装调试费(元),切换停机损失(元),月停机损失(元),月维护费(元),新机月停机损失(元),新机月维护费(元)'
const head='生产线,机台,日期,良品率,停机分钟,'+costs
const row=(line='东线',model='AX-06',date=day(-1))=>[line,model,date,'91%',51,24000,8000,4000,6800,2200,1600,900].join(',')
const ledger=[head,row(),row('西线')].join('\n')
const offer='机台,生产线,新机报价(万元),报价状态,报价有效至,供应商,报价单号'
const price=(line='东线',model='AX-06',amount='7.2',state='有效',date=expiry,id='Q-031')=>
  [model,line,amount,state,date,'合成供方',id].join(',')
const quote=(...rows:string[])=>[offer,...rows].join('\n')
const attempt=(source=ledger,offers=quote(price()))=>mergeQuotes(source,offers,today)

test('两表按真实分组列关联、顺序无关，万元按元换算、试查前后设备隔离',async()=>{
  const result=attempt()
  assert.equal(result.count,1)
  assert.deepEqual(result.missing,['西线 / AX-06'])
  assert.equal(result.items[0].state,'ready')
  assert.equal(result.items[0].record,1)
  assert.ok(result.csv)
  const {cols,rows}=readTable(result.csv)
  const cells=Object.fromEntries(cols.map((name:string,i:number)=>[name,rows[0][i]]))
  assert.equal(rows[1][cols.indexOf('新机报价')],'')
  assert.equal(cells['新机报价'],'72000元')
  assert.match(result.csv,/Q-031/)
  assert.doesNotMatch(result.csv,/合成供方/)
  assert.ok(verify(cells,day(11),{currency:'元'}).reject)
  const report=await inspect(result.csv)
  const review=report.discovery?.equipmentReview
  assert.ok(review)
  const east=review.items.find(i=>i.group==='东线 / AX-06')!
  assert.equal(east.quoteState,'dated')
  assert.equal(east.economics.annualDifference,18000)
  assert.equal(review.items.find(i=>i.group==='西线 / AX-06')?.quoteState,'missing')
})
test('同机多份、标识不全、过期或撤销、不同货币和选配信息不得自动代选',()=>{
  const dual=attempt(ledger,quote(price(),price('东线','AX-06','6.1','有效',expiry,'Q2')))
  assert.equal(dual.count,0)
  assert.ok(dual.items.every(i=>i.state==='conflict'))
  for(const [data,re] of [
    [quote(price('东线','AX-060')),/未匹配|找不到/],
    [quote(price('东线','AX-06','7.2','有效',day(-1))),/到期|过期/],
    [quote(price('东线','AX-06','7.2','已撤销')),/撤销/],
    [quote(price('东线','AX-06','0')),/正数|大于零|金额/],
    [quote(price()).replace('万元','美元'),/币种/],
    ['机台,新机报价(元),报价有效至\nAX-06,72000,'+expiry,/同名|不唯一|生产线/],
    ['生产线,机台,新机报价(元)\n东线,AX-06,72000',/日期|期限/],
    ['生产线,机台,新机报价(元),报价日期\n东线,AX-06,72000,'+day(-31),/超过 30 天/],
    [quote(price(),price('东线','AX-06','7.2','已撤销')),/撤销|冲突/]
  ] as const){
    const result=attempt(ledger,data)
    assert.equal(result.count,0,data)
    assert.match(result.items.map(i=>i.reason).join(' '),re)
  }
})
test('既有报价、历史记录和原字段不被改写，不会给无关设备加上空的强制日期',async()=>{
  const original=(await readFile('docs/examples/equipment-inspection.csv','utf8')).trim()
  const result=attempt(original,quote(price('东线','搬运机械臂 AX-06'),price('西线','质检相机 OC-09','4.8','有效',expiry,'Q-042')))
  assert.equal(result.count,1)
  assert.equal(result.items[0].state,'existing')
  assert.equal(result.items[0].prior,'72000')
  assert.equal(result.items[1].record,20)
  assert.ok(result.csv)
  const before=readTable(original),after=readTable(result.csv)
  assert.deepEqual(after.rows.slice(0,-1).map((r:string[])=>r.slice(0,before.cols.length)),before.rows.slice(0,-1))
  const review=(await inspect(result.csv)).discovery!.equipmentReview!
  assert.equal(review.items.find(i=>i.group==='东线 / 搬运机械臂 AX-06')?.economics.annualDifference,18000)
  assert.equal(review.items.find(i=>i.group==='西线 / 点胶机 DG-03')?.quoteState,'blocked')
  assert.equal(review.items.find(i=>i.group==='西线 / 质检相机 OC-09')?.quoteState,'dated')
  assert.equal(attempt(result.csv,quote(price('西线','质检相机 OC-09'))).count,0)
})
test('同机有负载和臂展要求时，缺参数或不一致的报价不送入试算',()=>{
  const local=[head+',额定负载(kg),臂展(mm)',row()+',10,1300'].join('\n')
  const withSpec=(load:number)=>[offer+',负载(kg),臂展(m)',price()+','+load+',1.3'].join('\n')
  assert.equal(attempt(local,withSpec(10)).count,1)
  for(const data of [withSpec(12),quote(price())]){
    const result=attempt(local,data)
    assert.equal(result.count,0)
    assert.match(result.items[0].reason,/负载/)
  }
})

test('台账按元、万元、美元和年/月/时计费独立复核，不挪用其他设备的币种',async()=>{
  const dollar=ledger.replaceAll('(元)','(美元)')
  const data=quote(price('东线','AX-06','72000')).replace('万元','美元')
  const done=attempt(dollar,data)
  assert.equal(done.count,1)
  const calc=(await inspect(done.csv!)).discovery?.equipmentReview?.items.find(i=>i.group.startsWith('东线'))?.economics
  assert.equal(calc?.currency,'美元')
  assert.equal(calc?.annualDifference,18000)
  assert.equal(attempt(dollar).count,0)
  for(const field of ['年维护费(美元/年)','月维护费(美元/月)','每小时停机损失(美元/小时)','月维护费(元/年)','月维护费(欧元)']){
    const bad=attempt(ledger.replace('月维护费(元)',field))
    assert.equal(bad.count,0,field)
    assert.match(bad.items[0].reason,/币种|周期|计价单位/)
  }
  const bill=ledger.replaceAll('月维护费(元)','年维护费(元/年)').replaceAll('2200,1600,900','26400,1600,10800')
  const annual=attempt(bill)
  assert.equal(annual.count,1)
  assert.equal((await inspect(annual.csv!)).discovery?.equipmentReview?.items[0].economics.annualDifference,18000)
  const mix='机台,月维护费\nAX,8美元\nBX,7元'
  const out=attempt(mix,'机台,设备价格,币种,有效至\nAX,20,USD,'+expiry+'\nBX,40,CNY,'+expiry)
  assert.equal(out.count,2)
  assert.match(out.csv!,/20美元/)
  assert.match(out.csv!,/40元/)
})

test('重复和倒序、未知条款、伪公式、裸单价和重复字段只提示原因，不改表',()=>{
  const simple='机台,新机报价(元),有效至\nAX,100,'+expiry
  for(const data of [
    '机台,日期\nAX,'+day(-1)+'\nAX,'+day(-1),
    '机台,日期\nAX,'+day(-2)+'\nAX,'+day(-3),
    '机台,日期\nAX,'+day(1),
    '机台,停机分钟\nAX,10\nAX,12',
    '机台,新机报价(元),报价状态\nAX,,已撤销',
    '机台,单价(元)\nAX,500'
  ])assert.equal(attempt(data,simple).count,0,data)
  const valid='机台,日期\nAX,'+day(-2)+'\nAX,'+day(-1)
  assert.equal(attempt(valid,simple).items[0].record,2)
  assert.equal(attempt(valid,simple.replace('新机报价','报价')).count,0)
  assert.equal(attempt(valid,simple.replace('新机报价','单价')).count,0)
  for(const extra of ['明细\nAX,100,'+expiry+',按月支付','备注\nAX,100,'+expiry+',含安装调试','供应商\nAX,100,'+expiry+',=NOW()']){
    const r=attempt(valid,'机台,新机报价(元),有效至,'+extra)
    assert.equal(r.count,0)
    assert.ok(r.error||r.items[0].reason)
  }
  const raw='[{"机台":"AX","机台":"AX","新机报价(元)":"100","有效至":"'+expiry+'"}]'
  assert.equal(attempt(valid,raw).count,0)
  assert.equal(attempt(valid,'机台,新机报价(元),报价类型,有效至,报价方\nAX,100,新机,'+expiry+',报价公司').count,1)
})

test('仅勾选合格行，不能通过取消勾选绕过多价冲突，已过期旧单需标识不同',()=>{
  const east=price(),west=price('西线','AX-06','6.5','有效',expiry,'Q-032')
  const hold=mergeQuotes(ledger,quote(east,west),today,new Set([2]))
  assert.equal(hold.count,1)
  assert.doesNotMatch(hold.csv!,/Q-032|65000元/)
  const duplicate=mergeQuotes(ledger,quote(east,east),today,new Set([1]))
  assert.equal(duplicate.count,0)
  assert.ok(duplicate.items.every(v=>v.state==='conflict'))
  const expired=(id:string)=>price('东线','AX-06','6.8','有效',day(-1),id)
  assert.equal(attempt(ledger,quote(east,expired('Q-031'))).count,0)
  assert.equal(attempt(ledger,quote(east,expired('OLD-1'))).count,1)
  const reverse=attempt(ledger,quote(expired('OLD-1'),east))
  assert.equal(reverse.count,1)
  assert.match(reverse.csv!,/报价表第 2 条/)
})

test('保留含引号、前导零和 TSV、JSON 文本；专属期限和币种必须复核',()=>{
  const source='设备编号\t车间\t备注\n0001\t东部\t"合成, ""样本"""'
  const offers=JSON.stringify([{车间:'东部',设备编号:'0001','新机报价(万元)':7.2,报价日期:day(-2),报价失效日:expiry}])
  const result=attempt(source,offers)
  assert.equal(result.count,1)
  assert.equal(attempt(source,offers.replace('0001','1')).count,0)
  const {cols,rows}=readTable(result.csv!)
  assert.deepEqual(rows[0].slice(0,3),['0001','东部','合成, "样本"'])
  const extracted=Object.fromEntries(cols.map((key:string,i:number)=>[key,rows[0][i]]))
  const check=(x:Record<string,string>,date=today)=>verify({...extracted,...x},date,{currency:'元'})
  assert.equal(check({}).reject,undefined)
  assert.equal(check({},expiry).reject,true)
  assert.equal(check({'本次合并·币种':'美元'}).reject,true)
  assert.equal(check({'本次合并·依据':''}).reject,true)
  assert.equal(check({'本次合并·报价日期':'','本次合并·报价失效日':''}).reject,true)
})

test('试查只显示供应商表的数据序号，不透传任意来源或单号，复查自行停止使用过期报价',async()=>{
  const data=attempt(ledger,quote(price('外线'),price('东线','AX-06','7.2','有效',today,'PRIVATE-031')))
  assert.equal(data.count,1)
  assert.ok(data.csv)
  const first=await inspect(data.csv)
  const item=first.discovery?.equipmentReview?.items.find(v=>v.group==='东线 / AX-06')
  assert.match(item?.economics.quoteChecks?.[0]?.detail??'',/报价表第 2 条/)
  assert.doesNotMatch(JSON.stringify(first),/PRIVATE-031|合成供方/)
  const invalid=['报价表第 121 条','报价表第 0 条','人工备注不得透传','报价表第 2 条 · 人工备注不得透传']
  for(const value of invalid){
    const report=await inspect(data.csv.replace('报价表第 2 条 · PRIVATE-031',value))
    const rejected=report.discovery?.equipmentReview?.items.find(v=>v.group==='东线 / AX-06')
    assert.equal(rejected?.economics.annualDifference,undefined)
    assert.match(rejected?.economics.quoteIssue??'',/来源/)
    assert.doesNotMatch(JSON.stringify(report),/人工备注不得透传|第 121 条/)
  }
  const expired=await inspect(data.csv.replace(today,day(-1)))
  const east=expired.discovery?.equipmentReview?.items.find(v=>v.group==='东线 / AX-06')
  assert.equal(east?.economics.annualDifference,undefined)
  assert.match(east?.economics.quoteIssue??'',/报价表第 2 条.*到期/)
})

test('额外身份、供方、旧单号冲突和过大输入不会静默跳过',()=>{
  for(const [name,value] of [['设备序列号','A-10'],['供应商','别的供方'],['报价单号','OLD-37']]){
    const local=[head+','+name,row()+','+value].join('\n')
    const result=attempt(local)
    assert.equal(result.count,0)
    assert.match(result.error||result.items[0]?.reason||'',/标识|供方|单号/)
  }
  const many=attempt(ledger,quote(...Array.from({length:121},()=>price())))
  assert.equal(many.count,0)
  assert.match(many.error||'',/120/)
  const groups=attempt([head,...Array.from({length:13},(_,i)=>row('东线','M'+i))].join('\n'))
  assert.match(groups.error||'',/12 组/)
  const long=attempt([head+',备注',row()+','].join('\n').padEnd(29999,'长'))
  assert.equal(long.count,0)
  assert.match(long.error||'',/30,000/)
})
