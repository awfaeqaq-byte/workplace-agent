import assert from 'node:assert/strict'
import {test,type TestContext} from 'node:test'
import type {LiveJob,LiveRun} from '../shared/live.ts'
import {decideCase,rememberFailure,rememberRun,watchDeadline} from '../server/live/notebook.ts'
import {investigateLive,recheckLocalSource} from '../server/live/investigate.ts'
import {earlyReview,hasReviewEvidence} from '../server/live/review-recovery.ts'
import type {Network} from '../server/live/sources.ts'

process.env.NEXUS_LIVE_MODEL='0'

const due=Date.parse('2030-01-02T08:00:00Z'),cycle=due+3600_000
const iso=(at:number)=>new Date(at).toISOString()
const read=(job:LiveJob)=>recheckLocalSource(job,new AbortController().signal)
function save(job:LiveJob,run:LiveRun){
  rememberRun(job,run,Date.now(),cycle)
  job.runs=[run,...job.runs.slice(0,9)]
}
async function tracked(t:TestContext){
  t.mock.timers.enable({apis:['Date'],now:due-30_000})
  const job:LiveJob={id:'sample',rev:1,goal:'关注停机分钟超过 10 分钟',notes:'设备,停机分钟\nA01,15',
    query:'',urls:[],status:'active',nextAt:null,createdAt:iso(Date.now()),everyMinutes:60,runs:[]}
  save(job,await read(job))
  const key=job.book!.cases[0].key
  decideCase(job,{op:'case',id:job.id,rev:job.rev,key,action:'accept',followAt:iso(due)})
  assert.equal(watchDeadline(job,cycle),due)
  t.mock.timers.setTime(due)
  return job
}

test('旧记录缺少网址列表仍走常规排期，不能据此判定为本地来源或证据齐全',async t=>{
  const job=await tracked(t)
  rememberFailure(job,due,due,cycle)
  assert.equal(earlyReview(job),due+60_000)
  const run=await read(job)
  assert.equal(hasReviewEvidence(job,run,iso(due)),true)
  const saved:LiveJob=JSON.parse(JSON.stringify(job,(k,v)=>k==='urls'?undefined:v))
  assert.equal(earlyReview(saved),undefined)
  assert.equal(hasReviewEvidence(saved,run,iso(due)),false)
  assert.equal(watchDeadline(saved,cycle),cycle)
})

test('跟进到点读取失败，重新载入后资料不变也能补查，已读时点和待核凭证保留',async t=>{
  const original=await tracked(t)
  rememberFailure(original,due,due+3000,cycle)
  const job:LiveJob=JSON.parse(JSON.stringify(original))
  assert.equal(watchDeadline(job,cycle),due+63_000)
  assert.equal(job.reviewAt,undefined)
  assert.match(job.pendingDue!.text,/读取失败/)
  const entries=job.book!.entries.length
  t.mock.timers.setTime(due+63_000)
  const run=await read(job)
  save(job,run)
  assert.equal(run.receipt,'quiet')
  assert.deepEqual(run.changes,[])
  assert.equal(earlyReview(job),undefined)
  assert.equal(watchDeadline(job,cycle),cycle)
  assert.equal(job.pendingDue!.at,iso(due))
  assert.doesNotMatch(job.pendingDue!.text,/读取失败/)
  assert.match(job.pendingDue!.text,/跟进到期/)
  assert.equal(job.book!.entries.length,entries)
  assert.equal(job.book!.cases.length,1)
  assert.equal(job.book!.cases[0].state,'tracking')
  assert.equal(job.book!.cases[0].reminded,true)
  assert.equal(job.book!.cases[0].receipt,undefined)
})

test('到期失败最多提前两次，保留后续单次复查，届时只发一次新提醒',async t=>{
  const job=await tracked(t)
  job.reviewAt=iso(due+600_000)
  rememberFailure(job,due,due,cycle)
  const first=structuredClone(job.pendingDue)
  rememberFailure(job,due+60_000,due+60_000,cycle)
  assert.equal(watchDeadline(job,cycle),due+360_000)
  rememberFailure(job,due+360_000,due+360_000,cycle)
  assert.equal(watchDeadline(job,cycle),due+600_000)
  assert.deepEqual(job.pendingDue,first)
  assert.equal(job.reviewedAt,undefined)
  t.mock.timers.setTime(due+600_000)
  const run=await read(job)
  save(job,run)
  assert.equal(run.receipt,'notice')
  assert.equal(job.reviewedAt,job.reviewAt)
  assert.equal(job.pendingDue!.at,run.at)
  assert.match(job.pendingDue!.text,/约定复查.*跟进到期/)
  assert.doesNotMatch(job.pendingDue!.text,/读取失败/)
  t.mock.timers.setTime(due+700_000)
  save(job,await read(job))
  assert.equal(job.runs[0].receipt,'quiet')
  assert.equal(job.pendingDue!.at,run.at)
})

test('夹有外部来源的跟进只能等原计划，缺失或过旧的凭据无法解除失败提示',async t=>{
  const job=await tracked(t)
  job.urls=['https://example.org/line']
  const partial=await read({...job,urls:[]})
  save(job,partial)
  assert.match(job.pendingDue!.text,/读取失败/)
  assert.equal(watchDeadline(job,cycle),cycle)
  for(const stale of [true,false]){
    t.mock.timers.setTime(stale?cycle:cycle+3600_000)
    const report=await read({...job,urls:[]})
    report.evidence.push({at:stale?iso(due-1):report.at,title:'记录',excerpt:'停机待核实',url:job.urls[0],digest:'example'})
    save(job,report)
    assert.equal(job.pendingDue!.text.includes('读取失败'),stale)
    assert.equal(job.pendingDue!.at,iso(due))
    assert.equal(report.receipt,'quiet')
    assert.equal(earlyReview(job),undefined)
  }
})

test('两件跟进同轮失败只排一次本机补查，改期和办结各自取消，不影响独立约定',async t=>{
  const job=await tracked(t)
  const [first]=job.book!.cases
  const second={...first,key:'another',origin:'another',title:'另一件跟进'}
  job.book!.cases.push(second)
  job.reviewAt=iso(due+500_000)
  rememberFailure(job,due,due,cycle)
  assert.match(job.pendingDue!.text,/2 件跟进到期/)
  assert.equal(earlyReview(job),due+60_000)
  const command={op:'case',id:job.id,rev:job.rev} as const
  decideCase(job,{...command,key:first.key,action:'reschedule',followAt:iso(due+400_000)})
  assert.match(job.pendingDue!.text,/1 件跟进到期.*另一件跟进.*读取失败/)
  assert.equal(earlyReview(job),due+60_000)
  decideCase(job,{...command,key:second.key,action:'close',receipt:'工单 002'})
  assert.equal(job.pendingDue,undefined)
  assert.equal(earlyReview(job),undefined)
  assert.equal(watchDeadline(job,cycle),due+400_000)
  assert.equal(job.reviewAt,iso(due+500_000))
})

test('跟进到点同时发现新异常，旧跟进办结后新异常仍可查看',async t=>{
  const job=await tracked(t)
  const key=job.book!.cases[0].key
  job.notes='设备,停机分钟\nA01,15\nB02,21'
  const changed=await read(job)
  save(job,changed)
  assert.equal(changed.receipt,'notice')
  assert.match(job.pendingDue!.text,/跟进到期/)
  decideCase(job,{op:'case',id:job.id,rev:job.rev,key,action:'close',receipt:'工单 001'})
  assert.equal(job.pendingDue,undefined)
  assert.equal(changed.attention?.at,changed.at)
  assert.doesNotMatch(changed.attention!.text,/跟进到期/)
})

test('公开查询到期复查必须取得已授权查询的原文，摘要、站内扩查和其他查询均不能替代',async t=>{
  const job=await tracked(t)
  job.query='工业生产'
  job.reviewAt=iso(due)
  const page='https://industry.org/report'
  const search='https://cn.bing.com/search?format=rss&q='+encodeURIComponent(job.query)
  const requests:string[]=[]
  const net:Network={resolve:async()=>'93.184.216.34',read:async url=>{
    requests.push(url.href)
    if(url.href===page)return {status:200,headers:{'content-type':'text/plain'},body:Buffer.from('工业生产总值本月为 350 亿元。')}
    return {status:200,headers:{'content-type':'text/xml'},body:Buffer.from('<rss version="2.0"><channel><title>行业</title>'+
      '<item><title>工业生产数据</title><link>'+page+'</link></item></channel></rss>')}
  }}
  const report=await investigateLive(job,new AbortController().signal,net)
  assert.deepEqual(requests,[search,page])
  const [local,original]=report.evidence
  assert.equal(original.parent,search)
  for(const altered of [{parent:undefined},{parent:'https://industry.org/'},{parent:search+'x'},
    {url:search,searchSummary:true as const},{at:iso(due-1)}]){
    assert.equal(hasReviewEvidence(job,{...report,evidence:[local,{...original,...altered}]}),false)
  }
  assert.equal(hasReviewEvidence({...job,urls:['https://industry.org/']},report),false)
  save(job,report)
  assert.equal(report.reviewAt,job.reviewAt)
  assert.equal(job.reviewRecovery,undefined)
  assert.doesNotMatch(job.pendingDue!.text,/读取失败/)
})

test('补查时不能把上一轮缺证提示带到新报告，办结后也不再出现旧提醒',async t=>{
  const job=await tracked(t)
  const key=job.book!.cases[0].key
  // The triggering reading has rotated out. The accepted case still exists.
  job.runs=[]
  job.notes='记录待核对'
  const partial=await read(job)
  partial.evidence[0].at=iso(due-1)
  save(job,partial)
  assert.match(job.pendingDue!.text,/读取失败/)
  t.mock.timers.setTime(due+60_000)
  const retry=await read(job)
  save(job,retry)
  assert.equal(retry.receipt,'quiet')
  assert.doesNotMatch(job.pendingDue!.text,/读取失败/)
  decideCase(job,{op:'case',id:job.id,rev:job.rev,key,action:'close',receipt:'工单 001'})
  assert.equal(job.pendingDue,undefined)
  assert.equal(job.runs[0].attention,undefined)
})
