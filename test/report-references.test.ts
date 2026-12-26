import {test} from 'node:test'
import assert from 'node:assert/strict'
import type {Run,TraceEntry} from '../shared/kernel.ts'
import {reportReferences,reportText,sourceLink} from '../shared/report-references.ts'

const at='2026-11-06T09:30:00Z'
const page:TraceEntry={tool:'research',title:'[P1] 仓储日报 [P2]',detail:'北仓 24 套',at,status:'ok',source:'https://public.example.org/stock'}
const review:TraceEntry={tool:'review',title:'已整理供复核的意见',detail:'另行核实',at,status:'ok'}
const run:Run={id:'run',started:at,updated:at,rev:1,goal:'核对缺口',mode:'agent',model:'unit',status:'done',
  source:'本次提供的资料',dataVersion:'a'.repeat(64),trace:[page,review],computed:'{"缺口":6}',
  answer:'需求 30 套 [D]。北仓 24 套 [P1]。缺口 6 [C]。请再核对 [D]。'}

test('核对依据 · 只解释用过的编号，保留首引顺序和来源，不把标题里的编号当成新网页',()=>{
  assert.deepEqual(reportReferences(run).map(x=>[x.key,x.label]),[['[D]','本次资料'],['[P1]','网页 1'],['[C]','计算结果']])
  const text=reportText(run)
  assert.ok(text.startsWith(run.answer!))
  assert.equal(text.split('[D] 本次资料').length,2)
  assert.ok(text.includes(page.source!))
  assert.doesNotMatch(text,/aaaaaaaaaaaa/u)
  assert.equal(reportReferences({...run,answer:'网页 [P2][P1] https://wrong.example.org '} ).length,1)
  assert.equal(reportReferences({...run,answer:'[P1] [P2]',trace:[review]}).length,0)
  assert.equal(reportReferences({...run,answer:'[C]',computed:undefined}).length,0)
  assert.equal(reportReferences({...run,answer:'[D]',source:'公开资料'}).length,0)
})
test('核对依据 · 未采纳的片段、回执、失效记录和不完整记录保留原样',()=>{
  for(const x of [{trace:[]},{mode:'mcp' as const},{status:'failed' as const},{summaryOnly:true},{issue:'已撤销'},
    {trace:[page,{...review,status:'skip' as const}]},{trace:[{...review,tool:'evidence'}]}]){
    const copy={...run,...x}
    assert.deepEqual(reportReferences(copy),[])
    assert.equal(reportText(copy),run.answer)
  }
})
test('核对依据 · 跳转只来自真实的阅读步骤，冲突的同号网页不展示',()=>{
  for(const x of ['javascript:alert(1)','https://token@docs.example.org','data:text/plain,page','//docs.example.org','https:/x','https://a.example.org/\nX'])
    assert.equal(sourceLink(x),undefined)
  for(const alt of [{source:'javascript:a'},{status:'skip' as const},{tool:'mcp'},{title:'网页 [P1]'}])
    assert.deepEqual(reportReferences({...run,answer:'[P1]',trace:[{...page,...alt},review]}),[])
  const duplicate={...page,source:'https://alt.example.org'}
  assert.deepEqual(reportReferences({...run,answer:'[P1]',trace:[page,duplicate,review]}),[])
})
