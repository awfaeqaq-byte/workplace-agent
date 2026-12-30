import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {investigateCrm} from '../server/live/research-crm.ts'
import {day,iso,online} from '../server/live/research-crm-table.ts'
import type {Network} from '../server/live/sources.ts'
import type {LiveJob} from '../shared/live.ts'
import {crmHeaders,noticeHeaders} from '../shared/research-crm.ts'

const date=(n:number)=>iso(Date.now()+8*3600000-day*n)
const topic='储能设备'
const project=(n:number,client:number,theme=topic,channel='直访',region='东区',ago=n)=>
  ['IN-'+n,'PR-'+n,'CL-'+client,'合成客户'+client,region,date(ago),'已确认',theme,channel].join(',')
const records=(...rows:string[])=>[crmHeaders,...rows].join('\n')
const last=[project(91,1),project(92,2),project(93,3),...Array.from({length:6},(_,i)=>project(94+i,20+i,'机床'))]
const now=[project(1,1),project(2,2),project(3,3),project(4,4),project(5,5),project(6,6)]
function job(rows:string[]=[...last,...now]):LiveJob{
  return {id:randomUUID(),goal:'从已确认的商机中找出跟进方向',status:'active',rev:1,nextAt:null,createdAt:new Date().toISOString(),
    notes:records(...rows),urls:[],query:'',everyMinutes:60,runs:[],
    crm:{confirmed:true,source:'合成明细',complete:true,publications:''}}
}
async function inspect(j:LiveJob,transport?:Network){
  const report=await investigateCrm(j,AbortSignal.timeout(2000),transport)
  j.runs.unshift(report)
  return report
}

test('占位主题保留项目和分母，不参与选题，也不能匹配“同主题”跟进稿',async()=>{
  for(const tag of ['未分类','未知','Ｎ／Ａ','其他']){
    const j=job(now.map(r=>r.replace(topic,tag)))
    j.crm!.publications=[noticeHeaders,['资料台','RF-88','合成客户1','东区',date(1),'采购公告',tag].join(',')].join('\n')
    const d=(await inspect(j)).discovery!
    assert.equal(d.crm?.sample.length,6)
    assert.equal(d.crm?.focus,undefined,tag)
    assert.equal(d.crm?.hits,0)
    assert.equal(d.search,undefined)
    assert.equal(d.crm?.projects[0].draft,undefined)
    assert.match(d.counter.join(''),/主题.*分母/)
  }
  const six=[...now.slice(0,3),...now.slice(3).map(r=>r.replace(topic,'未分类'))]
  const first=(await inspect(job(six))).discovery!.crm!
  assert.deepEqual([first.hits,first.sample.length,first.focus],[3,6,undefined])
  const second=(await inspect(job([...last,...six.slice(0,5)]))).discovery!.crm!
  assert.deepEqual([second.hits,second.sample.length,second.focus,second.trend],[3,5,topic,'unknown'])
})

test('第十位跨过同一天的多条记录时，不按项目号猜选，也不把有效项目移出地区分母',async()=>{
  const rows=[...now,...Array.from({length:6},(_,i)=>project(i+7,i+7,i%2?'机床':topic,'直访','东区',Math.min(i+7,10)))]
  const j=job([...last,...rows])
  j.crm!.region='东区'
  const d=(await inspect(j)).discovery!
  assert.equal(d.crm?.regional?.items[0].current.total,12)
  assert.equal(d.crm?.focus,undefined)
  assert.deepEqual(d.crm?.sample,[])
  assert.equal(d.crm?.hits,0)
  assert.match(d.counter.join(''),/同日.*3 个/)
  assert.doesNotMatch(d.evidence.join(''),/最近 0 个/)
})

test('同主题多个客户，净增全部来自一家时撤回原增长判断，重排保持相同结果',async()=>{
  const j=job()
  const first=await inspect(j)
  assert.equal(first.discovery?.crm?.trend,'increase')
  const newer=[...last,...now.slice(0,3),project(4,1),project(5,1),project(6,1)]
  j.notes=records(...newer)
  const second=await inspect(j)
  assert.equal(second.discovery?.crm?.trend,'unknown')
  assert.match(second.discovery!.counter.join(''),/一.*客户.*3 项/)
  assert.match(second.discovery!.next.join(''),/拆单/)
  assert.match(second.discovery!.next.join(''),/\[1\].*第 2 行.*第 11 行/)
  assert.equal(second.replaces,first.signal)
  assert.match(second.reassessment!,/主题/)
  j.notes=records(...newer.reverse())
  const repeated=await inspect(j)
  assert.equal(repeated.signal,second.signal)
  assert.equal(repeated.reassessment,undefined)
})

test('扣除展会后需再次剔除单客。其他两家的展会项目不能掩盖非展会增量集中',async()=>{
  const j=job([...last.map((r,i)=>i>=3?r.replace('东区','西区'):r),...now.slice(0,3),
    project(4,1),project(5,5,topic,'展会'),project(6,6,topic,'展会')])
  j.crm!.region='东区'
  const d=(await inspect(j)).discovery!
  const region=d.crm!.regional!.items[0]
  assert.deepEqual([region.previous.organic,region.current.organic],[3,4])
  assert.equal(region.state,'concentrated')
  assert.match(region.reason,/非展会.*1 项/)
  assert.match(region.next,/\[1\].*第 2 行.*第 11 行.*第 14 行/)
  assert.doesNotMatch(region.next,/第 1[56] 行/)
  assert.equal(d.crm?.trend,'unknown')
  assert.match(d.counter.join(''),/非展会.*1 项/)
})

test('同一公告对主体、地区、日期或主题有冲突，不能按第一个值配对',()=>{
  const fields=['采购人：合成客户1','地区：东区','发布日期：'+date(1),'主题：'+topic]
  const line=(more:string)=>'项目编号：RF-88，'+fields.join('，')+'，'+more+'，状态：公开招标。'
  for(const [extra,k] of [['招标人：合成客户2','party'],['所在地：西区','region'],['公告日期：'+date(2),'date'],['行业：机床','topic']] as const){
    const [source]=online(line(extra),'合成原文')
    assert.ok(!source[k],extra)
  }
  assert.equal(online(line('采购单位：合成客户1'),'合成原文')[0].party,'合成客户1')
  assert.equal(online(line('采购单位：合成客户1').replace('RF-88','X'.repeat(46)),'合成原文').length,0)
})

test('重定向恰好耗尽查证预算，反证查询未执行时禁止把原文转成跟进稿',async()=>{
  const j=job()
  j.research={confirmed:true,topic:'public',domains:[],provider:'bing',subject:topic,budget:4}
  const article='项目编号：RF-88，采购人：合成客户1，地区：东区，发布日期：'+date(1)+'，主题：'+topic+'，状态：公开招标。'
  const net:Network={resolve:async()=>['93.184.216.34'],read:async u=>{
    const reply=(text:string,location='',mime='text/html')=>({status:location?302:200,headers:{'content-type':mime,location},body:Buffer.from(text)})
    if(u.hostname==='cn.bing.com')return reply('<rss><channel><item><title>'+topic+'公告</title><link>https://vendor.org/start</link></item></channel></rss>','','application/rss+xml')
    return u.pathname==='/notice'?reply('<p>'+article+'</p>'):reply('',u.pathname==='/start'?'/second':'/notice')
  }}
  const result=await inspect(j,net)
  assert.equal(result.research?.requests,4)
  assert.equal(result.research?.sources.length,1)
  assert.equal(result.discovery?.crm?.projects[0].state,'ambiguous')
  assert.ok(result.research?.steps.some(s=>s.action==='verify'&&s.outcome==='failed'))
  assert.match(result.warnings.join(''),/额度|预算/)
})

test('同客户同日多笔和重复导出重排后，跟进依据稳定，不误撤旧稿',async()=>{
  const extra=project(7,1,topic,'直访','东区',1)
  const rows=[...now,extra,now[0].replace('IN-1','IN-99')]
  const j=job(rows)
  j.crm!.publications=[noticeHeaders,['资料台','RF-88','合成客户1','东区',date(1),'采购公告',topic].join(',')].join('\n')
  const first=await inspect(j)
  assert.match(first.discovery!.crm!.projects[0].draft!,/IN-1。/)
  j.notes=records(...rows.reverse())
  const repeat=await inspect(j)
  assert.equal(repeat.reassessment,undefined)
  assert.equal(repeat.signal,first.signal)
  assert.equal(repeat.discovery!.crm!.projects[0].rows[0],'[1] 第 9 行')
})

test('同主题混合渠道不按展会扣除，其他主题的未知渠道不影响该主题的非展会数',async()=>{
  const baseline=last.map((line,i)=>i<3?line:line.replace('直访','未知'))
  assert.equal((await inspect(job([...baseline,...now]))).discovery!.crm!.trend,'increase')
  for(const channel of ['官网+展会','转介绍/会展','EXPO & direct']){
    const j=job([...last,...now.slice(0,5),project(6,6,topic,channel)])
    const d=(await inspect(j)).discovery!
    assert.equal(d.crm!.trend,'unknown',channel)
    assert.match(d.counter.join(''),/渠道标签/)
  }
})

test('反证原文含一条可用公告和一条无法归属的撤销说明时，暂缓拟稿但不永久封存项目',async()=>{
  const j=job()
  j.research={confirmed:true,topic:'public',domains:[],provider:'bing',subject:topic,budget:5}
  const article='项目编号：RF-88，采购人：合成客户1，地区：东区，发布日期：'+date(1)+'，主题：'+topic+'，状态：公开招标。'
  const net:Network={resolve:async()=>['93.184.216.34'],read:async u=>{
    const rss='<rss><channel><item><title>'+topic+'公告</title><link>https://vendor.org/notice</link></item></channel></rss>'
    const body=u.hostname==='cn.bing.com'?rss:'<p>'+article+topic+'公告已撤销。</p>'
    return {status:200,headers:{'content-type':body===rss?'application/rss+xml':'text/html'},body:Buffer.from(body)}
  }}
  const r=await inspect(j,net)
  assert.equal(r.research?.sources[0].role,'counter')
  assert.equal(r.discovery?.crm?.projects[0].state,'ambiguous')
  assert.deepEqual(r.discovery?.crm?.withheld,[])
})
