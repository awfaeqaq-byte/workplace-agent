import test from 'node:test'
import assert from 'node:assert/strict'
import {briefRows,briefTotals,briefLabel} from '../src/briefing.ts'
import type {BriefSubject,BriefRound} from '../shared/today.ts'

const at=(minute:number)=>new Date(Date.UTC(2026,11,21,9,minute)).toISOString()
const row=(decision:BriefRound['decision'],minute:number,limited=false,changed=false):BriefRound=>
  ({decision,at:at(minute),limited,changed})
const item=(id:string,rounds:BriefRound[],state:BriefSubject['state']='watching'):BriefSubject=>
  ({id,area:'live',state,title:'查设备',capped:false,prior:0,rounds})

test('简报 · 同名职责按编号分开，有提醒后续静默仍能定位当时那轮',()=>{
  const list=briefRows([
    item('a',[row('quiet',53),row('notice',19),row('notice',11)]),
    item('b',[row('initial',42)]),
    item('c',[row('quiet',51),row('quiet',33)]),
    item('d',[],'failed'),
    item('e',[row('quiet',54,true)]),
    item('f',[],'busy'),
    {...item('g',[row('due',37)]),area:'studio'}
  ])
  assert.deepEqual(list.map(x=>x.id),['d','e','g','a','b','c','f'])
  assert.equal(list.find(x=>x.id==='a')?.notice?.at,at(19))
  assert.equal(list.find(x=>x.id==='a')?.latest?.at,at(53))
  assert.deepEqual(briefTotals(list),{checked:5,rounds:8,notified:2,quiet:4,issues:2,empty:2})
  assert.match(briefLabel(list[0]),/未完成/)
  assert.match(briefLabel(list[1]),/核实/)
  assert.match(briefLabel(list[2]),/到期/)
  assert.match(briefLabel(list[3]),/曾有提醒/)
  assert.match(briefLabel(list[5]),/静默/)
  assert.match(briefLabel(list[6]),/处理中/)
})

test('简报 · 历史资料缺口、变更未提醒、待查和失败不相互推断',()=>{
  const list=briefRows([
    item('a',[row('quiet',38,false,true),row('quiet',20,true)]),
    item('b',[row('notice',52,true)]),
    item('c',[row('quiet',55)],'failed'),
    {...item('d',[]),prior:4},
    item('e',[row('record',1)])
  ])
  assert.match(briefLabel(list.find(x=>x.id==='a')!),/变化/)
  assert.equal(list.find(x=>x.id==='a')!.issue,false)
  assert.equal(list.find(x=>x.id==='a')!.limited,1)
  assert.equal(list.find(x=>x.id==='b')!.issue,true)
  assert.match(briefLabel(list.find(x=>x.id==='c')!),/未完成/)
  assert.match(briefLabel(list.find(x=>x.id==='d')!),/暂无/)
  assert.doesNotMatch(briefLabel(list.find(x=>x.id==='e')!),/静默|提醒/)
  assert.deepEqual(briefTotals(list),{checked:4,rounds:5,notified:1,quiet:3,issues:2,empty:1})
})
