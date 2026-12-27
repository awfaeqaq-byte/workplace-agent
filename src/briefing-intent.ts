import type {BriefPeriod} from '../shared/briefing-window.ts'

// Whole utterances only. Do not turn searches, requested publications or
// references to another person into a workspace read. Caller must be in Auto.
export function briefIntent(value:string):BriefPeriod|undefined{
  if(value.length>80)return
  const text=value.trim().replace(/[ \t　]/g,'').replace(/[？?！!。]+$/,'')
    .replace(/^(?:请你|请|帮我|给我|麻烦你|麻烦)?(?:看看|看下|看一下|查阅|查看|回顾一下|回顾|打开|调出|说说|告诉我)?/,'')
  const timing=/^(你)?(昨天晚上|昨晚|昨夜|今天|今日|昨天|昨日|(?:最近|过去|近)?24小时|过去一天|最近)/.exec(text)
  if(!timing)return /^(?:我的)?(?:后台|跟进|复查)简报$/.test(text)?'recent':undefined
  const rest=text.slice(timing[0].length)
  const report=!timing[1]&&/^的?(?:我的)?(?:后台|跟进|复查|调查|核对)?(?:简报|工作简报|检查记录|跟进记录|复查记录|核对记录|后台记录|调查记录)$/.test(rest)
  const question=/^(?:你)?(?:在?后台)?(?:都)?(?:查|调查|做|核对|复查|跟进|检查|干|干过)了(?:些)?(?:什么|啥|哪些)(?:事|事项|任务|工作|内容)?(?:呢|吗)?$/.test(rest)
  const notice=!timing[1]&&/^(?:都)?有(?:什么|哪些|啥)(?:提醒|变化|异常)(?:吗|呢)?$/.test(rest)
  if(!question&&!report&&!notice)return
  return /^昨晚|^昨夜|昨天晚上/.test(timing[2])?'night':
    timing[2].startsWith('今')?'today':timing[2].startsWith('昨')?'yesterday':'recent'
}
