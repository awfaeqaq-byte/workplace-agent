import assert from 'node:assert/strict'
import {test} from 'node:test'
import {investigate,type RoundInput} from '../server/harness.ts'
import type {Evidence} from '../shared/sales.ts'

// Independent source excerpts. Change only the words, keeping the connector's
// structured project, ownership, product and confirmation flags intact.
const input:RoundInput={
  caseId:'followup',caseRevision:2,at:640,scope:'all',previous:[],triggers:[],goal:'核实本人的扩建客户',
}
const common={version:1,line:1,subject:'ORG-52',at:630,confirmed:true}
const facts={
  notice:{...common,id:'news',source:'公报',title:'扩产',project:'L2',quote:'森华（ORG-52）拟扩建二号线。'},
  customer:{...common,id:'west',source:'名册',title:'森华',quote:'本人负责森华（ORG-52），客户编号 west。'},
  inquiry:{...common,id:'rfq',source:'询价台账',title:'二号线输送机',project:'L2',material:'conveyor',
    product:'输送机',quote:'客户 west（ORG-52）曾就二号线输送机询价。'},
} satisfies Record<string,Evidence>
const stages=['notice','customer','inquiry'] as const
type Stage=typeof stages[number]

async function check(stage:Stage,quote:string){
  const data=structuredClone(facts)
  data[stage].quote=quote
  const calls:string[]=[]
  const result=await investigate(input,{
    readPublic:async()=>{calls.push('notice');return data.notice},
    readOwn:async kind=>{calls.push(kind);return data[kind]},
    verify:async()=>{calls.push('verify');return {approved:true,reason:'复核通过'}},
    saveDraft:async()=>{calls.push('save');return 'private-copy'},
  },new AbortController().signal)
  assert.equal(result.evidence[stages.indexOf(stage)].quote,quote)
  assert.equal(data[stage].confirmed,true)
  return {result,calls}
}

for(const [stage,quote] of [
  ['notice','森华（ORG-52）目前没有二号线扩建计划。'],
  ['notice','森华二号线目前不计划扩建。'],
  ['notice','森华（ORG-52）计划进行四号线扩建。'],
  ['notice','森华二号线技术岗招聘启事。'],
  ['notice','森华拟扩建二号线。该项目已终止。'],
  ['customer','森华（ORG-52），客户编号 west，已转交其他销售，不归本人负责。'],
  ['customer','原由本人负责森华。本月起改由同事跟进。'],
  ['customer','森华由其他销售人员负责。'],
  ['customer','森华（ORG-52），客户编号 west，当前经办人待核实。'],
  ['inquiry','客户仅购买二号线输送机配件，未询价。'],
  ['inquiry','客户曾就二号线输送机配件询价。'],
  ['inquiry','二号线输送机只作内部预算参考，无客户问价记录。'],
  ['inquiry','客户的二号线输送机询价记录为空。'],
  ['inquiry','二号线输送机询价单。此单已撤销。'],
  ['inquiry','本批二号线输送机仅供内部比价。客户曾就四号线输送机询价。'],
  ['notice','二号线是否扩建？'],
  ['notice','拟扩建二号线？'],
  ['notice','二号线扩建计划：无。'],
  ['notice','二号线扩建暂无计划。'],
  ['notice','二号线扩建计划并不存在。'],
  ['notice','二号线扩建意向尚待核实。'],
  ['notice','二号线保持现状、四号线扩建。'],
  ['notice','二号线保持现状而四号线将扩建。'],
  ['notice','计划扩建二号线。最新消息是已取消。'],
  ['notice','二号线扩建计划，是否属实？'],
  ['notice','二号线扩建与否仍在评估。'],
  ['notice','本次扩建与二号线无关。'],
  ['notice','本季不考虑对二号线进行扩建。'],
  ['notice','二号线扩建议案已被否决。'],
  ['notice','拟扩建二号线。经核实并不存在。'],
  ['notice','如果二号线扩建，应预留空间。'],
  ['customer','目前仍由本人负责该客户吗？'],
  ['customer','客户归属：未确认。'],
  ['inquiry','客户是否就二号线输送机询价。'],
  ['inquiry','客户曾就二号线输送机询价？'],
  ['inquiry','二号线输送机询价记录：暂无。'],
  ['inquiry','二号线输送机询价记录并不属实。'],
  ['inquiry','客户计划下周就二号线输送机询价。'],
  ['inquiry','客户将就二号线输送机询价。'],
  ['inquiry','二号线输送机询价计划。'],
  ['inquiry','假设客户就二号线输送机询价，如何应答。'],
  ['inquiry','二号线输送机仅作估算、四号线起重机询价。'],
  ['inquiry','二号线输送机仅作估算而二号线起重机已询价。'],
  ['inquiry','客户就二号线输送机询价。核查结果为已作废。'],
] as const)test('原文不能支持下一步 · '+quote,async()=>{
  const {result,calls}=await check(stage,quote)
  assert.equal(result.status,'waiting')
  assert.equal(result.evidence.at(-1)?.confirmed,false)
  assert.deepEqual(calls,stages.slice(0,stages.indexOf(stage)+1))
})

for(const [stage,quote] of [
  ['notice','森华二号线扩建计划尚未被撤销，暂未公布采购清单。'],
  ['notice','上季度一号线扩产已取消。森华拟扩建二号线。'],
  ['notice','上季度一号线扩产已取消，本次计划扩建二号线。'],
  ['customer','森华（ORG-52）由本人负责，尚未移交其他人。'],
  ['customer','森华（ORG-52）现已转交本人负责。'],
  ['inquiry','客户曾就二号线输送机询价。此单并未撤销。'],
  ['inquiry','客户曾就二号线输送机询价。去年四号线的询价已撤回。'],
  ['inquiry','客户曾就二号线输送机询价，当前订单已撤销。'],
  ['notice','二号线扩建计划：已确认。'],
  ['notice','四号线扩建已取消、二号线扩建照常推进。'],
  ['notice','计划扩建二号线。最新消息是并未取消。'],
  ['notice','二号线扩建计划并未被否决。'],
  ['notice','森华拟扩建二号线。采购清单是否已经发布？'],
  ['notice','二号线扩建计划已确认，暂无设备预算。'],
  ['notice','二号线扩建已获批准。后续资金来源待确定。'],
  ['inquiry','二号线输送机询价记录：有效。'],
  ['inquiry','客户曾就二号线输送机询价。是否下单仍待确认。'],
  ['inquiry','客户曾就二号线输送机询价。规格是否调整尚未确定。'],
  ['inquiry','客户曾就二号线输送机询价。四号线的询价已作废。'],
  ['customer','此客户仍由本人负责。下一步如何跟进？'],
] as const)test('原文支持本项目 · '+quote,async()=>{
  const {result,calls}=await check(stage,quote)
  assert.equal(result.status,'review')
  assert.deepEqual(calls,[...stages,'verify','save'])
})
