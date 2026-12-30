// Offline retrieval audit. One synthetic notebook, exact sets, no remote inference.
// 'style' is a general preference. All other subjects have a limited context.
import assert from 'node:assert/strict'
import {blank,collect,derive,iso,relevant,tidy} from '../server/companion/derive.ts'

const notebook=blank(),at=Date.now()
notebook.settings.recall=true
const names=new Map()
for(const [id,text] of Object.entries({
  style:'我喜欢回答先列风险',purchase:'我偏好采购周报按月份分组',maintenance:'我偏好设备巡检按月份分组',
  shipping:'我要复核承运合同',duty:'我要复核值班记录',fuel:'我关注燃料报价',paper:'我关注纸张报价',
  personal:'我喜欢咖啡加奶',expired:'我喜欢回答按时间顺序',pending:'我喜欢详细解释',
})){
  const row=collect(notebook,derive({source:'note',quote:text,ref:id,at:iso(at)}),at)
  assert(row,id)
  if(id!=='pending')row.status='saved'
  if(id==='expired')row.expiresAt=iso(at-1)
  names.set(row.id,id)
}
tidy(notebook,at,new Set())
const checks=[
  ['scope1','帮我整理采购周报',['purchase','style']],
  ['scope2','设备巡检按月份分组',['maintenance','style']],
  ['scope3','请把客户工单按月份分组',['style']],
  ['action1','请复核承运合同',['shipping','style']],
  ['action2','现在复核值班记录',['duty','style']],
  ['action3','请复核质检单',['style']],
  ['subject1','燃料报价最近有变化吗？',['fuel','style']],
  ['subject2','追踪纸张报价',['paper','style']],
  ['multi','一起整理燃料报价和纸张报价',['fuel','paper','style']],
  ['task-list','我的待办有哪些？',['duty','shipping']],
  ['topic','你还记得哪些设备巡检的要求？',['maintenance','style']],
  ['override','这次请先给结论，整理采购周报',['purchase']],
  ['opt-out','无需使用历史偏好，整理采购周报',[]],
  ['unrelated','讲讲庭院设计',['style']],
]
for(const [id,query,expected] of checks){
  const got=relevant(notebook,query,at).map(row=>names.get(row.id)).sort()
  const pass=JSON.stringify(got)===JSON.stringify(expected.toSorted())
  console.log(JSON.stringify({id,pass,expected,got}))
  if(!pass)process.exitCode=1
}
