import {test} from 'node:test'
import assert from 'node:assert/strict'
import type {Pool} from 'pg'
import type {Context} from '../server/store.ts'
import {deskContext} from '../server/chat/desks.ts'
import * as meeting from '../server/flows/meeting.ts'
import * as oa from '../server/flows/oa.ts'
import * as pricing from '../server/flows/pricing.ts'
import * as market from '../server/flows/market.ts'
import * as discovery from '../server/flows/discovery.ts'
import * as bid from '../server/flows/bid.ts'
import * as supply from '../server/flows/supply.ts'
import * as policy from '../server/flows/policy.ts'

// Exercise the real flowView and each role projection, with an in-memory
// transport for an existing row. Mutations and cross-scope reads fail.
function read(scope:string,body:unknown,actor:Context['actor']='director'){
  const session={tenant:'example',actor,rev:1}
  const pool={connect:async()=>({release(){},async query(sql:string,args:unknown[]){
    if(sql.includes('FROM sessions'))return {rowCount:1,rows:[session]}
    if(sql.includes('FROM flows')){
      assert.deepEqual(args,[scope])
      return {rowCount:1,rows:[{body,rev:1}]}
    }
    assert.match(sql,/^(BEGIN|COMMIT|ROLLBACK|SET LOCAL ROLE|SELECT set_config)/)
  }})} as unknown as Pool
  return deskContext(pool,session,scope)
}
test('上下文只支持八个工作台，当前角色无权时拒绝',async()=>{
  for (const [scope,mod] of Object.entries({meeting,oa,pricing,market,discovery,bid,supply,policy})){
    const body=mod.initial()
    const before=JSON.stringify(body)
    const d=await read(scope,body)
    assert.ok(d.facts.length>0 && d.facts.length<=750)
    assert.ok(d.refs.length>=1 && d.refs.length<=5)
    assert.ok(d.refs.every(r=>r.quote.length<=240 && r.quote.length && r.id && r.title))
    assert.doesNotMatch(JSON.stringify(d),/undefined|\bnull\b|NaN/)
    await assert.rejects(read(scope,body,'guest'),{statusCode:404})
    assert.equal(JSON.stringify(body),before)
  }
  for(const scope of ['sales','memory','evaluation','constructor','__proto__',''])await assert.rejects(read(scope,{}),{statusCode:404})
})
test('转写只引用已收到的发言，合同不进入销售对话，撤回后无旧意见',async()=>{
  const init=meeting.initial()
  const sales=await read('meeting',init,'lin')
  assert.doesNotMatch(JSON.stringify(sales),/第六条|17:00|合同-v3|周五|可分两批/)
  const legal=await read('meeting',init,'legal')
  assert.match(legal.facts,/14:00/)
  assert.match(legal.facts,/本周五/)
  const open=meeting.apply(init,{op:'start',sample:'standard',sales:true,legal:true,consent:true,closed:false},'director')
  const early=await read('meeting',meeting.apply(open,{op:'advance'},'director'))
  assert.deepEqual(early.refs.map(x=>x.id),['T1'])
  assert.doesNotMatch(JSON.stringify(early),/T2|T3|14:00|许宁/)
  const stop=await read('meeting',meeting.apply(init,{op:'revoke'},'director'))
  assert.doesNotMatch(JSON.stringify(stop),/周五|许宁|林岚|17:00/)
})
test('OA 状态受限完全隐去原申请和意见，销售不能看到账簿',async()=>{
  const init=oa.apply(oa.initial(),{type:'toCheck',expectedRevision:0},'director')
  const sales=await read('oa',init,'lin')
  assert.match(sales.facts,/建议 60 天/)
  assert.doesNotMatch(JSON.stringify(sales),/45、52、56/)
  assert.match(JSON.stringify(await read('oa',init,'finance')),/45、52、56/)
  const restricted=oa.apply(init,{type:'disclosure',level:'status'},'director')
  const d=await read('oa',restricted,'lin')
  assert.equal(d.facts,'已核查')
  assert.doesNotMatch(JSON.stringify(d),/OA-17|C-042|60|90|财务|林岚/)
})
test('未运行的情景设置和未复核的页面不泄漏未来事实',async()=>{
  const d=discovery.apply(discovery.initial(),{op:'source',source:'correction'},'director')
  assert.doesNotMatch(JSON.stringify(await read('discovery',d)),/CL-227|删除|温控系统/)
  const limited=supply.apply(supply.initial(),{type:'share',mode:'partial',expectedRevision:1},'director')
  const c=await read('supply',limited,'buyer')
  assert.match(c.facts,/缺口未知/)
  assert.doesNotMatch(JSON.stringify(c),/140 台|60 台|14:15/)
  const draft=policy.apply(policy.initial(),{op:'sample',stage:'draft'},'director')
  assert.doesNotMatch(JSON.stringify(await read('policy',draft)),/WEB-|复验通过|服务续订/)
  const locked=pricing.apply(pricing.initial(),{op:'sample',mode:'wait'},'director')
  assert.doesNotMatch(JSON.stringify(await read('pricing',locked)),/400 元|800 元|S8 v3/)
})
test('情景许可变化后读取新结果，不回放旧公告或受限转化资料',async()=>{
  const found=discovery.apply(discovery.initial(),{op:'run'},'director')
  assert.match(JSON.stringify(await read('discovery',found,'zhou')),/CL-227/)
  const stopped=discovery.apply(found,{op:'stop'},'director')
  assert.doesNotMatch(JSON.stringify(await read('discovery',stopped,'zhou')),/CL-227|OP-65|温控系统/)
  const checked=market.apply(market.initial(),{op:'review',day:30,total:35,converted:14,callback:true},'director')
  assert.match((await read('market',checked,'boss')).facts,/14\/35/)
  const denied=market.apply(checked,{op:'deny'},'director')
  assert.doesNotMatch(JSON.stringify(await read('market',denied,'boss')),/14\/35|40%/)
})
test('会议按人绑定期限，客户请求只作诉求，补充协议获准生效后才变更',async()=>{
  const init=meeting.initial()
  const d=await read('meeting',init)
  assert.match(d.facts,/合同核查.*唯一负责人 许宁.*2026-12-22 14:00.*本人更正/)
  assert.match(d.facts,/客户回复.*林岚.*先收到核准.*回复截止时间未约定/)
  assert.doesNotMatch(d.facts,/客户回复.*14:00|15:00/)
  assert.match(d.facts,/客户诉求.*第二批.*下周一/)
  assert.match(d.facts,/本周五 17:00.*尚未生效/)
  assert.match(d.hint,/收件人不能继承/)
  const sales=await read('meeting',init,'lin')
  assert.match(sales.facts,/唯一负责人 许宁.*14:00/)
  assert.doesNotMatch(sales.facts,/周五|第六条|合同-v3/)
  assert.match(sales.facts,/没有可据以确认新交期/)
  const draft=meeting.apply(init,{op:'amend',stage:'draft'},'director')
  assert.match((await read('meeting',draft)).facts,/仍为草案/)
  const changed=meeting.apply(draft,{op:'amend',stage:'effective'},'director')
  const amended=await read('meeting',changed)
  assert.match(amended.facts,/第一批按原定日期交付，第二批改至下周一/)
  assert.doesNotMatch(amended.facts,/周五|尚未生效|仍为草案/)
  assert.doesNotMatch((await read('meeting',changed,'lin')).facts,/已生效|第一批/)
  const approved=meeting.apply(changed,{op:'approve',document:'远川供货合同-v4'},'legal')
  assert.match((await read('meeting',approved,'lin')).facts,/已生效/)
})
test('他人更正不改合同意见期限，待核身份不能认领任务',async()=>{
  const scenario=(sample:string)=>meeting.apply(meeting.initial(),
    {op:'start',sample,sales:true,legal:true,consent:true,closed:true},'director')
  for(const sample of ['other','noCorrection']){
    const d=await read('meeting',scenario(sample),'lin')
    assert.match(d.facts,/许宁.*15:00/)
    assert.doesNotMatch(d.facts,/14:00|本人更正/)
  }
  for(const sample of ['uncertain','unclear']){
    const d=await read('meeting',scenario(sample))
    assert.match(d.facts,/责任人和期限均待澄清/)
    assert.doesNotMatch(d.facts,/唯一负责人|14:00|15:00/)
  }
})
test('运价按适用线路与升数核算，成本变动、毛利和原通知分离',async()=>{
  const base=pricing.initial()
  const d=await read('pricing',base)
  assert.match(d.facts,/乙线按生效通知试算/)
  assert.match(d.facts,/柴油用油量 1000 升.*40 分\/升 ÷ 100 = 0.4 元\/升/)
  assert.match(d.facts,/燃油成本变动 = 1000 升 × 0.4 元\/升 = 400 元/)
  assert.match(d.facts,/调整后毛利.*1200 元 − 400 元 = 800 元/)
  assert.match(d.hint,/销量/)
  const swap=pricing.apply(base,{op:'sample',mode:'swap'},'director')
  const assumed=pricing.apply(swap,{op:'estimate',liters:1234,deltaFen:-33},'lin')
  const other=await read('pricing',assumed,'lin')
  assert.match(other.facts,/甲线假设试算/)
  assert.match(other.facts,/柴油调价 40 分\/升/)
  assert.match(other.facts,/1234 升 × -0.33 元\/升 = -407.22 元/)
  assert.match(other.facts,/1200 元 − \(-407.22 元\) = 1607.22 元/)
  assert.doesNotMatch(other.facts,/800 元|400 元/)
  const cents=pricing.apply(base,{op:'estimate',liters:101,deltaFen:-189},'lin')
  assert.match((await read('pricing',cents)).facts,/1390\.89 元/)
  const late=await read('pricing',pricing.apply(base,{op:'sample',mode:'late'},'director'))
  assert.match(late.facts,/晚于计价基准/)
  assert.doesNotMatch(late.facts,/柴油用油量|调整后毛利 =/)
})
test('区分占比与转化率、库存件数与交付台数、财务建议与核准',async()=>{
  const incomplete=market.apply(market.initial(),{op:'review',day:30,total:34,converted:14,callback:true},'director')
  const pending=await read('market',incomplete)
  assert.match(pending.facts,/地区占比 = 当季地区询盘 ÷ 当季五区总量/)
  assert.match(pending.facts,/暂不能计算转化率/)
  assert.doesNotMatch(pending.facts,/14\/34|14\/35|40%/)
  const req=supply.apply(supply.initial(),{type:'ask',expectedRevision:1},'director')
  const inventory=await read('supply',req)
  assert.match(inventory.facts,/申请 300 件 × 2 元\/件 = 600 元/)
  assert.match(inventory.facts,/140 台，缺 40 台.*完成 16:15，赶不上交付截止/)
  const advice=oa.apply(oa.initial(),{type:'toCheck',expectedRevision:0},'director')
  const terms=await read('oa',advice,'lin')
  assert.match(terms.facts,/申请 90 天/)
  assert.match(terms.facts,/财务建议 60 天/)
  assert.match(terms.facts,/暂无可见的获批账期/)
})
