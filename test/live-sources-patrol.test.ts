import assert from 'node:assert/strict'
import test from 'node:test'
import type {LiveJob} from '../shared/live.ts'
import type {Network} from '../server/live/sources.ts'
import {investigateLive} from '../server/live/investigate.ts'

process.env.NEXUS_LIVE_MODEL='0'
process.env.NEXUS_DISABLE_LOCAL_MODEL='1'

test('定时读取官网 · 推荐变化保持静默，正文更正只提醒一次，验证和加载页不算无变化',async()=>{
  const url='https://industry.org/report'
  const job:LiveJob={id:crypto.randomUUID(),status:'active',createdAt:new Date().toISOString(),rev:1,
    goal:'持续关注生产公告，核对产量变化',notes:'',urls:[url],query:'',everyMinutes:60,nextAt:null,runs:[]}
  const requests:string[]=[]
  const poll=async(body:string)=>{
    const net:Network={resolve:async()=>['93.184.216.34'],read:async(u,_ip,method)=>{
      requests.push(method+' '+u.href)
      return {status:200,headers:{'content-type':'text/html'},body:Buffer.from(body)}
    }}
    const run=await investigateLive(job,new AbortController().signal,net)
    job.runs.unshift(run)
    return run
  }
  const report=(main:number,side:number)=>'<title>生产月报</title>'+
    '<div role="navigation"><a href="/recommend">其他生产公告</a></div>'+
    '<main><p>本月生产总产量 '+main+' 吨。</p></main><aside>其他生产项目报价 '+side+' 万元。</aside>'
  const first=await poll(report(60,20))
  const quiet=await poll(report(60,28))
  assert.deepEqual(quiet.changes,[])
  assert.equal(quiet.attention,undefined)
  assert.equal(quiet.evidence[0].digest,first.evidence[0].digest)
  const changed=await poll(report(75,28))
  assert.match(changed.attention!.text,/已更新.*75 吨/)
  assert.doesNotMatch(JSON.stringify(changed),/其他生产项目|推荐|28 万元/)
  const repeated=await poll(report(75,29))
  assert.deepEqual(repeated.changes,[])
  assert.deepEqual(repeated.attention,changed.attention)
  await assert.rejects(poll('<title>生产月报</title><meta name="description" content="产量恢复"><main>正在加载…</main>'),/没有取得.*正文/)
  await assert.rejects(poll('<title>安全验证</title><main>请完成人机验证。</main>'),/没有取得.*验证/)
  assert.equal(job.runs.length,4)
  assert.deepEqual(requests,Array(6).fill('GET '+url))
})
