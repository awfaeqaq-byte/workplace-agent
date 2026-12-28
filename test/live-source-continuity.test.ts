import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {after,before,test} from 'node:test'
import {setTimeout as wait} from 'node:timers/promises'
import {gzipSync} from 'node:zlib'
import type {LiveJob} from '../shared/live.ts'
import {investigateLive} from '../server/live/investigate.ts'
import {openSource,sourceRoot,type Reply} from './fixtures/live-http-source.ts'

process.env.NEXUS_LIVE_MODEL='0'
process.env.NEXUS_DISABLE_LOCAL_MODEL='1'
let http:Awaited<ReturnType<typeof openSource>>
before(async()=>{http=await openSource()})
after(async()=>{await http?.close()})
const line=(value:number,rows=1)=>'产线,良品率\n'+'A12,98%\n'.repeat(rows)+'A12,'+value+'%'
const jobFor=(...paths:string[]):LiveJob=>({goal:'跟踪产线良品率低于95%',id:randomUUID(),nextAt:null,
  urls:paths.map(p=>sourceRoot+p),query:'',notes:'',everyMinutes:1,status:'active',rev:1,createdAt:new Date().toISOString(),runs:[]})
async function poll(job:LiveJob,reply:Reply){
  http.replies.set(new URL(job.urls[0]).pathname,reply)
  const report=await investigateLive(job,new AbortController().signal,http.network)
  job.runs.unshift(report)
  return report
}

const json=JSON.stringify([...Array(160).fill({'产线':'A12','良品率':'98%'}),{'产线':'A12','良品率':'91%'}])
for(const [mime,body,rows] of [
  ['text/csv',line(91,500),501],
  ['text/plain',line(91,500),501],
  ['text/plain',line(91).replaceAll(',','\t'),2],
  ['text/tab-separated-values',line(91).replaceAll(',','\t'),2],
  ['application/json',json,161],
  ['application/vnd.acme+json',json,161]
] as const)test('完整采集 · '+mime+' 的 '+rows+' 行按最后一行复算，重复读取不重发提醒',async()=>{
  const job=jobFor('/sensor')
  const reply={mime,body:gzipSync(body),encoding:'gzip'}
  const first=await poll(job,reply)
  assert.equal(first.evidence[0].excerpt,body)
  assert.deepEqual(first.metrics.map(m=>[m.label,m.value]),[['A12 · 良品率',91]])
  assert.match(first.summary,/达到关注条件/)
  assert.ok(first.attention)
  const unchanged=await poll(job,reply)
  assert.deepEqual(unchanged.changes,[])
  assert.deepEqual(unchanged.attention,first.attention)
  assert.equal(unchanged.metrics[0].previous,91)
})

for(const [mime,body,reason] of [
  ['text/csv',line(91,4000),/三万/],
  ['text/plain','良品率\n'+'98%\n'.repeat(7600)+'91%',/三万/],
  ['text/csv','产线,良品率\nA12,99%\nA12',/列数/],
  ['text/csv','产线,良品率\n',/没有.*数据行/],
  ['text/csv','产线,良品率\nA12,\nB,',/缺少.*数据/],
  ['application/json','{"data":[]}',/没有.*记录/],
  ['application/json','{"success":false,"error":"维护中的内部代号","code":503}',/接口.*失败/],
  ['application/json','{"error":"维护中的内部代号","code":503}',/接口.*失败/],
  ['application/json','{"ok":false,"data":[{"良品率":99}]}',/接口.*失败/],
  ['application/json','{"status":"error","message":"维护中的内部代号","code":503}',/接口.*失败/],
  ['application/json','{"data":[',/JSON/],
  ['text/csv',Buffer.concat([Buffer.from(line(91)),Buffer.from([0xff])]),/编码/]
] as const)test('不可复算 · '+mime+' '+reason+' 不写入成功报告或回显响应正文',async()=>{
  const job=jobFor('/sensor')
  await assert.rejects(poll(job,{mime,body}),e=>{
    assert.match(String(e),reason)
    assert.doesNotMatch(String(e),/维护中的内部代号/)
    return true
  })
  assert.equal(job.runs.length,0)
})

test('同站两个网址 · 主表连续失败不拿另一条线的正常值抵消异常，恢复后只对照上次有效数值',async()=>{
  const job=jobFor('/watched.csv','/another.csv')
  http.replies.set('/another.csv',{body:line(99)})
  const first=await poll(job,{body:line(91)})
  assert.notEqual(first.evidence[0].title,first.evidence[1].title)
  assert.ok(first.attention)
  for(let i=0;i<2;i++)await assert.rejects(poll(job,{body:'',status:503}),/指定来源 1.*503.*未.*替代/)
  assert.equal(job.runs.length,1)
  const restored=await poll(job,{body:line(97)})
  assert.equal(restored.metrics[0].previous,91)
  assert.match(restored.summary,/已回到设定范围/)
  assert.equal(restored.evidence[0].url,sourceRoot+'/watched.csv')
})

test('首轮主表缺失或越站跳转 · 第二张表不能变成主表，重定向目标没有收到请求',async()=>{
  const job=jobFor('/entry','/valid')
  http.replies.set('/valid',{body:line(96)})
  const before=http.hits.length
  await assert.rejects(poll(job,{body:'',status:302,location:'https://other.acme.org/entry'}),/指定来源 1.*超出授权/)
  assert.deepEqual(http.hits.slice(before).sort(),['/entry','/valid'])
})

test('部分资料缺失 · 主表仍复算，连续缺页也不能笼统宣称未变化',async()=>{
  const job=jobFor('/watched','/reference')
  for(let n=0;n<2;n++){
    const report=await poll(job,{body:line(99)})
    assert.deepEqual(report.metrics.map(m=>m.value),[99])
    assert.match(report.summary,/指定来源 2.*404/)
    assert.doesNotMatch(report.summary,/资料与上轮一致/)
  }
})

test('缺测与 0 · 不能把旧行、维护提示或空白当作新读数，恢复后真实零保留',async()=>{
  const job=jobFor('/sensor')
  await poll(job,{body:line(91)})
  await assert.rejects(poll(job,{body:'<main>设备正在例行维护，请稍后查看</main>',mime:'text/html'}),/未取得.*指标/)
  await assert.rejects(poll(job,{body:'产线,良品率\nA12,99%\nA12,'}),/最后一行缺值/)
  const recovered=await poll(job,{mime:'application/json',body:'{"data":[{"产线":"A12","良品率":"0%"}]}'})
  assert.deepEqual(recovered.metrics.map(m=>[m.value,m.previous]),[[0,91]])
})

test('相同分组和时间列 · 较旧采样不能解除新异常，同日更正仍然有效',async()=>{
  const job=jobFor('/dated.csv')
  const dated=(day:string,value:number)=>({body:'采样时间,产线,良品率\n'+day+',A12,'+value+'%'})
  await poll(job,dated('2026-12-15',91))
  await assert.rejects(poll(job,dated('2026-12-14',99)),/采样时间.*早于上次/)
  const corrected=await poll(job,dated('2026-12-15',97))
  assert.equal(corrected.metrics[0].previous,91)
  assert.match(corrected.summary,/已回到设定范围/)
})

test('半截响应 · 解压后超过 2 MB 立即断开，不能等待正文结束',async()=>{
  const job=jobFor('/oversized')
  http.replies.set('/oversized',{body:gzipSync('x'.repeat(2*1024*1024+1)),encoding:'gzip',stall:true})
  await assert.rejects(investigateLive(job,AbortSignal.timeout(2500),http.network),/超过 2 MB/)
  for(let n=0;n<50&&!http.closed.includes('/oversized');n++)await wait(10)
  assert.ok(http.closed.includes('/oversized'))
})

test('同一测点 · 识别时区相同的采样瞬间，拒绝时间回退和时间缺失',async()=>{
  const job=jobFor('/time')
  const dated=(at:string,n:number)=>({body:'timestamp,产线,良品率\n'+at+',A12,'+n+'%'})
  await poll(job,dated('2026-12-15T08:00:00+08:00',91))
  await assert.rejects(poll(job,dated('2026-12-14T23:59:59Z',96)),/timestamp.*早于上次/)
  await assert.rejects(poll(job,dated('',97)),/timestamp.*缺失/)
  const fresh=await poll(job,dated('2026-12-15T00:00:00Z',98))
  assert.equal(fresh.metrics[0].previous,91)
})

for(const gap of ['A12,\n',''])test('分组间断 · '+(gap?'空读数':'缺行')+' 不妨碍同表其他组，恢复只比较同口径有效读数',async()=>{
  const job=jobFor('/groups')
  const snapshot=(a:string,b:number)=>({body:'产线,良品率\n'+a+'B,'+b+'%'})
  await poll(job,snapshot('A12,91%\n',97))
  const missing=await poll(job,snapshot(gap,96))
  assert.match(missing.summary,/A12.*缺少最新数据/)
  assert.doesNotMatch(missing.summary,/均未触发|已回到/)
  assert.deepEqual(missing.metrics.map(m=>[m.label,m.value,m.previous]),[['B · 良品率',96,97]])
  const repeated=await poll(job,snapshot(gap,96))
  assert.match(repeated.summary,/A12.*缺少最新数据/)
  assert.doesNotMatch(repeated.summary,/资料与上轮一致/)
  assert.deepEqual(repeated.attention,missing.attention)
  const fresh=await poll(job,snapshot('A12,99%\n',96))
  assert.deepEqual(fresh.metrics.map(m=>[m.label,m.value,m.previous]),[['A12 · 良品率',99,91],['B · 良品率',96,96]])
  assert.match(fresh.summary,/A12.*已回到设定范围/)
  assert.match(fresh.changes.join(''),/A12.*中断 2 轮.*91%.*99%/)
  const same=await poll(job,snapshot('A12,99%\n',96))
  assert.deepEqual(same.changes,[])
  assert.doesNotMatch(same.summary,/已回到设定范围/)
})

test('分组间断 · 其他分组新异常仍须提示，换单位再切回不跨口径追溯',async()=>{
  const job=jobFor('/groups')
  await poll(job,{body:'产线,良品率\nA12,91%\nB,97%'})
  const partial=await poll(job,{body:'产线,良品率\nB,90%'})
  assert.match(partial.summary,/A12.*缺少最新数据/)
  assert.match(partial.attention!.text,/B · 良品率.*90%/)
  await poll(job,{body:'产线,良品率\nB,96'})
  const changed=await poll(job,{body:'产线,良品率\nA12,99%\nB,99%'})
  assert.ok(changed.metrics.every(m=>m.previous===undefined))
  assert.doesNotMatch(changed.summary,/已回到设定范围/)
})

test('分组间断 · 不跨缺口宣称连续变化，其他组仍然独立判断趋势',async()=>{
  const job=jobFor('/series')
  job.goal='跟踪每条产线的良品率'
  for(const [a,b] of [[99,95],[98,97],[96,96],[undefined,94]]){
    await poll(job,{body:'产线,良品率\n'+(a?'A12,'+a+'%\n':'')+'B,'+b+'%'})
  }
  const fresh=await poll(job,{body:'产线,良品率\nA12,91%\nB,92%'})
  assert.match(fresh.changes.join(''),/A12.*中断 1 轮/)
  assert.ok(!fresh.discovery?.signals.some(s=>s.group==='A12'&&s.trend))
  assert.ok(fresh.discovery?.signals.some(s=>s.group==='B'&&s.trend))
})

test('分组间断 · 首轮空值如实提示，后续缺失不能因其他组更新重复提醒',async()=>{
  const job=jobFor('/series')
  const snapshot=(a:string,b:number)=>({body:'产线,良品率\nA12,'+a+'\nB,'+b+'%'})
  const incomplete=await poll(job,snapshot('',98))
  assert.match(incomplete.summary,/A12.*缺值/)
  assert.doesNotMatch(incomplete.summary,/均未触发/)
  await poll(job,snapshot('91%',98))
  const missing=await poll(job,snapshot('',97))
  assert.match(missing.attention!.text,/A12.*缺少最新数据/)
  const changed=await poll(job,snapshot('',96))
  assert.match(changed.summary,/A12.*缺少最新数据/)
  assert.doesNotMatch(changed.attention?.text??'',/A12.*缺少最新数据/)
  assert.match(changed.attention!.text,/B · 良品率.*偏离/)
})

test('同站跳转 · 发布地址更换不能倒灌旧采样，转到更新一期须标出来源变化',async()=>{
  const job=jobFor('/latest')
  const redirect=(path:string)=>({body:'',status:302,location:sourceRoot+path})
  const dated=(day:string,value:number)=>({body:'采样时间,产线,良品率\n'+day+',A12,'+value+'%'})
  http.replies.set('/yesterday',dated('2026-12-14',98))
  http.replies.set('/today',dated('2026-12-15',91))
  http.replies.set('/tomorrow',dated('2026-12-16',97))
  await poll(job,redirect('/today'))
  await assert.rejects(poll(job,redirect('/yesterday')),/采样时间.*早于上次/)
  const fresh=await poll(job,redirect('/tomorrow'))
  assert.equal(fresh.evidence[0].url,sourceRoot+'/tomorrow')
  assert.equal(fresh.metrics[0].previous,undefined)
  assert.match(fresh.warnings.join(''),/主表.*地址.*变/)
  assert.match(fresh.trace.join(''),/指定来源 1.*跳转/)
  assert.doesNotMatch(fresh.summary,/已回到/)
})

test('JSON 接口 · 返回数据前的诊断数组和状态码不能抢占主表',async()=>{
  const job=jobFor('/data')
  const row={'产线':'A12','良品率':'91%'}
  for(const data of [[row],row]){
    const body=JSON.stringify({warnings:[{code:503}],code:200,data})
    const report=await poll(job,{body,mime:'application/json'})
    assert.deepEqual(report.metrics.map(m=>[m.label,m.value]),[['A12 · 良品率',91]])
    assert.match(report.findings.join(''),/91%/)
  }
  await assert.rejects(poll(job,{mime:'application/json',body:JSON.stringify({one:[row],two:[{'产线':'B','良品率':'98%'}]})}),/多张表/)
})

test('正文边界 · 反复出现中文逗号的网页说明不会误作长表格',async()=>{
  const job=jobFor('/text')
  const body='工业，年度报告。\n'+'目前，保持平稳。\n'.repeat(500)+'产线，正在检修。'
  const report=await poll(job,{body,mime:'text/plain'})
  assert.ok(report.evidence[0].excerpt.length<=2500)
  assert.equal(report.tool?.kind,'watch')
})

test('阈值整列中断 · 剩余无关数值不能取代监测字段',async()=>{
  const job=jobFor('/sensor')
  await poll(job,{body:'产线,良品率,产量\nA12,91%,120台'})
  await assert.rejects(poll(job,{body:'产线,产量\nA12,120台'}),/缺少.*良品率/)
  const restored=await poll(job,{body:'产线,良品率,产量\nA12,96%,121台'})
  assert.equal(restored.metrics.find(m=>m.label.includes('良品率'))?.previous,91)
  assert.match(restored.summary,/已回到设定范围/)
})
