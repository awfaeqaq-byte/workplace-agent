import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import type {LiveJob} from '../shared/live.ts'
import {investigateLive} from '../server/live/investigate.ts'
import {rememberRun,decideCase} from '../server/live/notebook.ts'

process.env.NEXUS_DISABLE_LOCAL_MODEL='1'
process.env.NEXUS_LIVE_MODEL='0'
const fresh=(goal='检查一号线良品率低于95%'):LiveJob=>({goal,id:randomUUID(),rev:1,status:'active',createdAt:new Date().toISOString(),
  notes:'',query:'',urls:[],everyMinutes:1440,nextAt:null,runs:[]})
const pc=(n:number,group='一号线')=>'产线,良品率\n'+group+','+n+'%'
async function read(j:LiveJob,notes:string){
  j.notes=notes
  const r=await investigateLive(j,AbortSignal.timeout(3000))
  rememberRun(j,r)
  j.runs=[r,...j.runs.slice(0,9)]
  return r
}
function dismiss(j:LiveJob){
  const first=j.book!.cases[0]
  assert.equal(first.state,'suggested')
  decideCase(j,{op:'case',id:j.id,rev:j.rev,action:'dismiss',key:first.key})
}
test('同口径明确恢复后重新触发，清除上次忽略的抑制，后续相同异常保持单条',async()=>{
  const j=fresh()
  const initial=await read(j,pc(94.9))
  dismiss(j)
  const recovery=await read(j,pc(99))
  assert.match(recovery.summary,/回到设定范围/)
  const next=await read(j,pc(42))
  assert.notEqual(next.signal,initial.signal)
  assert.ok(next.attention)
  assert.equal(j.book?.cases.filter(c=>c.state==='suggested').length,1)
  assert.equal(j.book?.cases.filter(c=>c.state==='dismissed').length,1)
  assert.match(next.attention!.text,/42%/)
  const same=await read(j,pc(42))
  assert.equal(same.signal,next.signal)
  assert.equal(same.attention?.at,next.attention?.at)
  dismiss(j)
  const again=await read(j,pc(42))
  assert.equal(again.attention,undefined)
})
test('同一异常内的微调、无关分组、缺失、单位错配和非严格边界仍然保持忽略',async()=>{
  for(const middle of [pc(94.7),pc(99,'二号线'),'产线,良品率\n一号线,','产线,良品率\n一号线,97元','设备,良品率\n一号线,99%']){
    const j=fresh()
    const initial=await read(j,pc(94.9))
    dismiss(j)
    await read(j,middle)
    const next=await read(j,pc(94.8))
    assert.equal(next.signal,initial.signal,middle)
    assert.equal(next.attention,undefined,middle)
  }
  const j=fresh('检查一号线良品率≤95%')
  const initial=await read(j,pc(94.9))
  dismiss(j)
  const edge=await read(j,pc(95))
  assert.equal(edge.signal,initial.signal)
  assert.equal(edge.attention,undefined)
})
test('恢复后多轮无异常、旧历史轮换、再次触发和再度恢复各自判重',async()=>{
  const j=fresh(),initial=await read(j,pc(93))
  dismiss(j)
  for(let n=0;n<12;n++)await read(j,pc(95))
  const second=await read(j,pc(93))
  assert.notEqual(second.signal,initial.signal)
  assert.ok(second.attention)
  dismiss(j)
  await read(j,pc(95))
  const third=await read(j,pc(93))
  assert.notEqual(third.signal,initial.signal)
  assert.notEqual(third.signal,second.signal)
  assert.ok(third.attention)
})
test('同一批发现算法在无固定阈值时，明确回到原基准带也应切断之前的忽略期',async()=>{
  const j=fresh('保障一号线生产效率')
  const baseline='产线,停机分钟\n一号线,5\n一号线,6\n一号线,5\n一号线,6\n一号线,'
  const first=await read(j,baseline+27)
  dismiss(j)
  const recovered=await read(j,baseline+5)
  assert.ok(recovered.discovery?.signals.some(s=>s.state==='recovered'))
  const next=await read(j,baseline+28)
  assert.notEqual(first.signal,next.signal)
  assert.ok(next.attention)
})
