import assert from 'node:assert/strict'
import {test} from 'node:test'
import {mkdtemp,writeFile,mkdir,symlink,link,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import type {LiveJob,LiveRun} from '../shared/live.ts'
import {investigateLive} from '../server/live/investigate.ts'
import {linkEvidence} from '../server/live/decisions.ts'
import {readFeed} from '../server/live/feed.ts'
import {runRules} from '../shared/monitor.mjs'

process.env.NEXUS_LIVE_MODEL='0'
const first='日期,型号,良品率,单价(元)\n周一,AR6,99%,96000\n周二,AR6,98%,95000\n周三,AR6,97%,95000\n周四,AR6,91%,94000'
const goal='监测良品率低于 95%，单价低于 90000 元'
function input(props:Partial<LiveJob>={}):LiveJob{
  return {id:randomUUID(),rev:1,status:'running',nextAt:null,createdAt:new Date().toISOString(),everyMinutes:60,
    goal,notes:first,urls:[],query:'',runs:[],...props}
}
const run=(props:Partial<LiveJob>={})=>investigateLive(input(props),new AbortController().signal)

test('调查 · 首轮预览，获批可复算，跨批恢复后撤回旧建议',async()=>{
  const a=await run()
  assert.match(a.summary,/1 项达到关注/)
  assert.equal(a.reused,false)
  assert.match(a.findings[0],/中位数低 7 个百分点/)
  const approved=a.tool!.version
  const b=await run({approved,runs:[a]})
  assert.equal(b.reused,true)
  assert.deepEqual(b.attention,a.attention)
  const c=await run({approved,runs:[b,a],notes:first+'\n周五,AR6,97%,92000'})
  assert.equal(c.reused,true)
  assert.match(c.summary,/撤回/)
  assert.match(c.changes.join(' '),/91% 变为 97%/)
  assert.equal(c.metrics[0].previous,91)
  const d=await run({approved,runs:[c],notes:first.replace('单价(元)','单价(万元)')})
  assert.notEqual(d.tool!.version,approved)
  assert.equal(d.reused,false)
  assert.ok(d.warnings.some(w=>w.includes('单位')))
})

test('调查 · 未回传最新指标不会误判为恢复，口径变化不沿用旧版本',async()=>{
  const a=await run()
  const b=await run({runs:[a],notes:first+'\n周五,AR6,,90000'})
  assert.match(b.warnings.join(' '),/仍需复核上次异常/)
  assert.doesNotMatch(b.summary,/撤回/)
  const c=await run({approved:a.tool!.version,runs:[a],goal:'良品率低于 80%'})
  assert.equal(c.reused,false)
  assert.doesNotMatch(c.summary,/撤回/)
})
test('调查 · 到期前来源不变保持静默，到期复核一次，后续不重复提醒',async()=>{
  const notes='评审记录，计划周五提交。未见确认回执。'
  const a=await run({notes})
  const b=await run({notes,runs:[a],reviewAt:new Date(Date.now()+60000).toISOString()})
  assert.equal(b.attention,undefined)
  const reviewAt=new Date(Date.now()-1000).toISOString()
  const c=await run({notes,runs:[b],reviewAt})
  assert.match(c.attention!.text,/已到约定/)
  assert.deepEqual(c.changes,[])
  const d=await run({notes,runs:[c],reviewAt,reviewedAt:reviewAt})
  assert.equal(d.reviewAt,undefined)
  assert.equal(d.attention!.at,c.attention!.at)
  assert.doesNotMatch(d.summary,/已到约定/)
})
test('调查 · 只对齐可核对的内部与外部同组同字段同单位值',async()=>{
  const a=await run()
  const result=runRules(first,a.tool!.program!)
  const joinData=(excerpt:string)=>{
    const report:LiveRun={...a,next:[],findings:[],evidence:[...a.evidence,{title:'厂商数据',excerpt,at:a.at,url:'https://example.org',digest:'fixture'}]}
    linkEvidence(report,result)
    return report
  }
  const good=joinData('型号,单价(元)\nAR6,83000')
  assert.match(good.findings[0],/比内部值低 11000元/)
  assert.match(good.next.join(' '),/维修与换新/)
  for(const csv of ['型号,单价(元)\nAR7,80000','型号,单价(元)\nAR6,8万元','单价(元),日期\n80000,周四'])
    assert.equal(joinData(csv).findings.length,0)
})
test('调查 · 本机数据只读、限长、拒绝链接和敏感字段',async t=>{
  const base=await mkdtemp(join(tmpdir(),'nexus-feed-'))
  t.after(()=>rm(base,{recursive:true,force:true}))
  const dir=join(base,'feeds'),id=randomUUID(),path=join(dir,id+'.csv')
  await mkdir(dir)
  await assert.rejects(readFeed(id,base),/等待本机数据/)
  await assert.rejects(readFeed('../'+id,base),/职责编号/)
  await writeFile(path,first)
  assert.equal(await readFeed(id,base),first)
  await writeFile(path,'a'.repeat(31000))
  await assert.rejects(readFeed(id,base),/三万字/)
  await writeFile(path,'password: not-real')
  await assert.rejects(readFeed(id,base),/受限信息/)
  await writeFile(path,first)
  if(process.platform!=='win32'){
    const sid=randomUUID()
    await symlink(path,join(dir,sid+'.csv'))
    await assert.rejects(readFeed(sid,base),/链接/)
    await link(path,join(dir,'other.csv'))
    await assert.rejects(readFeed(id,base),/链接/)
  }
})
test('调查 · 已取消的请求不再读取材料',async()=>{
  await assert.rejects(investigateLive(input(),AbortSignal.abort()),{name:'AbortError'})
})
