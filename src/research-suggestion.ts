import type {ResearchGrant} from '../shared/research.ts'

export type ResearchSuggestion=Omit<ResearchGrant,'confirmed'>

// Only suggest a bounded vocabulary. Never interpolate a goal, a model output,
// local evidence, a name or an identifier into the proposed public queries.
const subjects:[RegExp,ResearchGrant['topic'],string][]=[
  [/机械臂|工业机器人/,'equipment','机械臂'],
  [/工业设备|生产设备|产线设备|设备.{0,6}(?:换新|价格|报价)|换新设备/,'equipment','工业设备'],
  [/原油|油价|石油价格/,'public','国际油价'],
  [/课程.{0,4}(?:价格|报价)|教培.{0,4}(?:价格|报价)/,'public','课程价格'],
  [/金融监管|金融政策/,'public','金融监管政策'],
  [/海运|航运|停航/,'public','航运'],
  [/库存|交货周期|供货|供应链/,'inventory','供应链'],
  [/制造业|原材料成本/,'profit','制造业'],
]
export function suggestResearch(goal:string):ResearchSuggestion|undefined{
  if(/(?:不|勿|别|禁止|不要|无需|不得).{0,6}(?:联网|上网|外查|搜索|检索|公开)|(?:仅|只).{0,5}(?:本机|本地|内部|表格|文件|这份)/.test(goal))return
  if(!/最新|近期|最近|实时|动态|市场|报价|降价|涨价|价格|行情|公开|联网|上网|政策变化|供货周期|油价/.test(goal))return
  const match=subjects.find(([pattern])=>pattern.test(goal))
  // For other subjects the user can supply an explicitly public title.
  return {topic:match?.[1]??'public',subject:match?.[2]??'',provider:'bing',budget:8,domains:[]}
}
