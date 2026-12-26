import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {crmHeaders,crmLines} from '../shared/research-crm.ts'
import {investigateCrm} from '../server/live/research-crm.ts'
import {parseLive} from '../server/live/http.ts'
import {day,iso} from '../server/live/research-crm-table.ts'
import type {LiveInput,LiveJob} from '../shared/live.ts'

const today=Date.now()+8*3600000
const date=(ago:number)=>iso(today-day*ago)
const label='东南亚'
function project(i:number,ago:number,region:string,customer=i,channel='转介绍'){
  return ['IN-'+i,'P-'+i,'C-'+customer,'主体'+customer,region,date(ago),'已确认','工业自动化',channel].join(',')
}
const batch=(offset:number,n:number,count:number)=>Array.from({length:n},(_,i)=>
  project(i+offset,i+offset,i<count?label:'欧洲'))
const rows=(prev=8,now=6,a=20,b=8)=>[crmHeaders,...batch(91,a,prev),...batch(1,b,now)]
function input(data=rows(),region?:string):LiveInput{
  return {goal:'关注东南亚询盘占比，有无真实增长？',notes:data.join('\n'),urls:[],query:'',everyMinutes:60,
    crm:{confirmed:true,complete:true,source:'模拟销售导出',publications:'',region}}
}
function job(data=input()):LiveJob{
  return {...data,id:randomUUID(),status:'active',createdAt:new Date().toISOString(),rev:1,nextAt:null,runs:[]}
}
async function inspect(j:LiveJob){
  const result=await investigateCrm(j,AbortSignal.timeout(2000))
  j.runs.unshift(result)
  return result
}
async function selected(data=rows()){
  const result=await inspect(job(input(data,label)))
  const review=result.discovery!.crm!.regional!
  return {result,review,item:review.items[0]}
}
test('本机自动发现同一主题下的地区分母变化，数量下降不能解释为需求增长',async()=>{
  const j=job()
  const first=await inspect(j)
  const crm=first.discovery!.crm!,review=crm.regional!
  assert.equal(crm.focus,'工业自动化')
  assert.equal(review.items[0].region,label)
  const {previous,current,state}=review.items[0]
  assert.equal(state,'denominator')
  assert.deepEqual([previous.count,previous.total,current.count,current.total],[8,20,6,8])
  assert.match(first.summary,/东南亚.*40%.*75%.*8.*6/)
  assert.match(first.discovery!.next[0],/其他地区/)
  assert.match(crmLines(crm).join('\n'),/东南亚.*40%.*75%/)
  assert.equal(crm.audit?.filter(r=>r.bucket==='current'&&r.region===label).length,6)
  assert.equal(crm.audit?.filter(r=>r.bucket==='previous'&&r.region!==label).length,12)
  assert.equal(first.research,undefined)
  j.notes=[crmHeaders,...rows().slice(1).reverse()].join('\n')
  const reordered=await inspect(j)
  assert.equal(reordered.signal,first.signal)
  assert.deepEqual(reordered.attention,first.attention)
})
test('单独指定地区，地区与主题、标签缺失和地域别名都不串联',async()=>{
  const x=input(rows(),label)
  assert.doesNotThrow(()=>parseLive({op:'create',input:x}))
  for(const bad of ['x'.repeat(51),'<b>不可见</b>','不\n同']){
    assert.throws(()=>parseLive({op:'create',input:{...x,crm:{...x.crm,region:bad}}}))
  }
  const mix=rows().map((r,i)=>i?r.replace('工业自动化','品类'+i):r)
  const {result,item}=await selected(mix)
  assert.equal(result.discovery?.crm?.focus,undefined)
  assert.equal(item.state,'denominator')
  assert.equal(result.discovery?.priority,'review')
  const changed=await selected(rows().map(s=>s.replace(label,'越南')))
  assert.equal(changed.item.state,'missing')
  assert.match(changed.item.reason,/未找到|没有/)
  assert.equal((await selected(rows(0,6))).item.state,'missing')
  assert.equal((await selected(rows(8,0))).item.state,'missing')
  assert.equal((await selected(rows().map(s=>s.replace('欧洲','未知')))).item.state,'hold')
  const partial=job(input(rows(),label));partial.crm!.complete=false
  assert.equal((await inspect(partial)).discovery?.crm?.regional?.items[0]?.state,'hold')
})
test('跨期边界、相同项目重复、冲突和撤销有逐行依据，更名不计作拓客',async()=>{
  const a=rows()
  const more=[
    project(300,0,label),project(301,89,label),project(302,90,label),project(303,179,label),
    project(304,180,label),project(305,3,label).replace('已确认','已撤销'),a[1].replace('IN-91','IN-444')
  ]
  const {item,result}=await selected([...a,...more])
  assert.deepEqual([item.previous.count,item.current.count],[10,8])
  assert.equal(item.previous.from,date(179))
  assert.equal(item.previous.through,date(90))
  assert.equal(item.current.from,date(89))
  assert.equal(item.current.through,date(0))
  const crm=result.discovery!.crm!
  assert.deepEqual([crm.rows,crm.duplicates,crm.excluded],[35,1,2])
  assert.equal(crm.audit?.find(s=>s.id==='P-304')?.bucket,'outside')
  assert.equal(crm.audit?.find(s=>s.id==='P-305')?.bucket,'withdrawn')
  assert.equal(crm.audit?.find(s=>s.bucket==='duplicate')?.sameAs,'第 2 行')
  for(const conflict of [a[1].replace(label,'欧洲'),a[1].replace('已确认','已撤销'),
    project(309,1,label,91).replace('主体91','新主体'),project(310,1,label,91).replace('C-91','C-999'),
    project(311,-1,label),project(312,1,label).replace('已确认','未撤销')]){
    const held=await selected([...a,conflict])
    assert.equal(held.item.state,'hold',conflict)
    assert.ok(held.result.discovery!.crm!.audit!.some(s=>s.issue||s.bucket==='conflict'||s.bucket==='future'||s.bucket==='unknown'))
  }
})
test('分子与分母逆向、渠道及单一客户影响均可分辨，不把相邻两期独有客户当新客',async()=>{
  assert.equal((await selected(rows(4,4,18,8))).item.state,'denominator')
  assert.equal((await selected(rows(4,6,8,16))).item.state,'volume')
  assert.equal((await selected(rows(4,6,18,8))).item.state,'increase')
  const a=rows(4,6,18,8)
  for(const [channel,expected] of [['EXPO','channel'],['秋季展会','channel'],['N/A','channelUnknown'],['未知','channelUnknown'],['other','channelUnknown']]){
    const {item}=await selected(a.map(s=>/^IN-[56],/.test(s)?s.replace('转介绍',channel):s))
    assert.equal(item.state,expected,channel)
  }
  const {item}=await selected(a.map(s=>/^IN-[56],/.test(s)?s.replace(/C-\d,主体\d/,'C-1,主体1'):s))
  assert.equal(item.state,'concentrated')
  assert.equal(item.largestGain,3)
  assert.match(item.next,/拆单|同一客户/)
})
test('CSV 与 JSON 同义；修改地区或撤回完整性后回收旧结论，来源脱离不会自动重用',async()=>{
  const j=job(input(rows(),label))
  const first=await inspect(j)
  const arr=rows().slice(1).map(r=>Object.fromEntries(r.split(',').map((v,i)=>[crmHeaders.split(',')[i],v])))
  j.notes=JSON.stringify(arr)
  const second=await inspect(j)
  assert.equal(second.signal,first.signal)
  assert.equal(second.discovery!.crm!.audit![0].row,'第 1 条')
  j.crm!.region='欧洲'
  const changed=await inspect(j)
  assert.notEqual(changed.signal,first.signal)
  assert.equal(changed.replaces,first.signal)
  assert.match(changed.reassessment!,/范围|地区/)
  j.crm!.complete=false
  const partial=await inspect(j)
  assert.equal(partial.replaces,changed.signal)
  assert.equal(partial.discovery!.crm!.regional!.items[0].state,'hold')
})

test('相同导出跨日且仅重排行序不能冒充新覆盖，补交新批次后重新判断',async()=>{
  const j=job(input(rows(),label))
  const first=await inspect(j)
  first.discovery!.crm!.completeDate=date(1)
  j.notes=[crmHeaders,...rows().slice(1).reverse()].join('\n')
  const stale=await inspect(j)
  assert.equal(stale.replaces,first.signal)
  assert.match(stale.summary,/跨日未更新/)
  assert.equal(stale.discovery?.crm?.trend,'unknown')
  assert.equal(stale.discovery?.crm?.regional?.items[0].state,'hold')
  assert.equal((await inspect(j)).signal,stale.signal)
  j.crm!.source='模拟销售导出 · 新核对批次'
  const current=await inspect(j)
  assert.equal(current.replaces,stale.signal)
  assert.equal(current.discovery?.crm?.regional?.items[0].state,'denominator')
})

test('多于十二个地区明确显示范围，独立指定仍能查看其余地区',async()=>{
  const labels=Array.from({length:16},(_,i)=>'销售区'+String(i+1).padStart(2,'0'))
  const records=[crmHeaders,...labels.flatMap((name,i)=>[1,2,3,90,91,92].map((offset,j)=>project(i*100+j,offset,name)))]
  const auto=await inspect(job(input(records)))
  const summary=auto.discovery!.crm!.regional!
  assert.deepEqual([summary.total,summary.items.length,summary.notable],[16,12,0])
  assert.match(auto.discovery!.counter.join(' '),/16 个地区标签.*12 个/)
  assert.doesNotMatch(auto.summary,/销售区/)
  const exact=await inspect(job(input(records,labels[15])))
  const item=exact.discovery!.crm!.regional!.items[0]
  assert.equal(item.region,labels[15])
  assert.deepEqual([item.previous.count,item.current.count,item.state],[3,3,'other'])
})

test('空地区、待核状态、展会标签歧义和客户编号更换不能用于增长归因',async()=>{
  const blank=await selected(rows().map((line,i)=>i===1?line.replace(label,''):line))
  assert.equal(blank.item.state,'hold')
  assert.match(blank.item.reason,/地区缺失/)
  assert.equal(blank.result.discovery!.crm!.audit![0].issue,'region')
  for(const channel of ['export','非展会或展会','不确定是否来自展会','未参加展会']){
    const entry=await selected(rows(4,6,18,8).map(s=>/^IN-[56],/.test(s)?s.replace('转介绍',channel):s))
    assert.equal(entry.item.state,'channelUnknown',channel)
  }
  const dispute=await selected([...rows(),project(501,4,label).replace('已确认','未撤销')])
  assert.match(dispute.item.reason,/1 行状态未识别/)
  assert.match(dispute.item.next,/CRM 阶段/)
})
