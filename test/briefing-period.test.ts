import {test} from 'node:test'
import assert from 'node:assert/strict'
import {briefBounds,type BriefPeriod} from '../shared/briefing-window.ts'
import {briefIntent} from '../src/briefing-intent.ts'

test('跟进回顾 · 夜间截止、时区与滚动窗口',()=>{
  function check(now:string,zone:string,period:BriefPeriod,start:string,end:string){
    const result=briefBounds(Date.parse(now),period,zone)
    assert.deepEqual(result,{start:new Date(start).toISOString(),at:new Date(end).toISOString()})
  }
  const before='2026-12-26T20:36:45.123Z',after='2026-12-27T04:12:45.123Z'
  check(before,'Asia/Shanghai','night','2026-12-26T12:00:00Z',before)
  check(after,'Asia/Shanghai','night','2026-12-26T12:00:00Z','2026-12-26T23:59:59.999Z')
  check(before,'Asia/Shanghai','today','2026-12-26T16:00:00Z',before)
  check(after,'Asia/Shanghai','yesterday','2026-12-25T16:00:00Z','2026-12-26T15:59:59.999Z')
  check(after,'Asia/Shanghai','recent','2026-12-26T04:12:45.123Z',after)
  check('2026-11-02T11:00Z','America/New_York','yesterday','2026-11-01T04:00Z','2026-11-02T04:59:59.999Z')
  check('2026-03-09T11:00Z','America/New_York','yesterday','2026-03-08T05:00Z','2026-03-09T03:59:59.999Z')
  check('2026-03-08T13:00Z','America/New_York','night','2026-03-08T01:00Z','2026-03-08T11:59:59.999Z')
  check('2018-11-05T13:00Z','America/Sao_Paulo','yesterday','2018-11-04T03:00Z','2018-11-05T01:59:59.999Z')
  assert.throws(()=>briefBounds(Date.now(),'today','Invalid/Timezone'))
})

test('只打开明确的本岗回顾，不截断写作、跨岗、对话、监控、搜索与复合要求',()=>{
  const examples:Record<BriefPeriod,string[]>={
    night:['昨晚你查了什么？','你昨晚都做了些什么','昨夜后台检查了哪些事项','帮我看看昨晚的后台记录','昨天晚上你跟进了什么'],
    today:['今日简报','看下今天的跟进记录','今天你都跟进了啥','今天有什么提醒吗？'],
    yesterday:['昨天的简报','昨天你在后台干了什么','回顾一下昨天的复查记录'],
    recent:['24 小时简报','最近24小时都查了什么','最近的跟进记录','查看后台简报','过去一天跟进了哪些事？']
  }
  for(const key of Object.keys(examples) as BriefPeriod[])for(const value of examples[key])assert.equal(briefIntent(value),key,value)
  for(const value of ['昨晚你查了什么？发给老板','昨晚你查了什么股票','昨晚你查了什么 → https://example.org','这几天你查了什么','今天有多少条新闻','昨晚我做了什么',
    '给老板写一份今日简报','今天你需要查哪些客户','昨晚采购部做了什么','请搜索昨天的简报','每天晚上给我后台简报','今天有什么提醒需要发送给客户','翻译 “昨晚你查了什么”',
    '今天你都干了什么坏事','今天早会做了什么','昨晚的会议记录','今日简报.pdf','昨天简报，明天继续','明天你做了什么','我需要一份简报','你搜一下昨晚查了什么']){
    assert.equal(briefIntent(value),undefined,value)
  }
})
