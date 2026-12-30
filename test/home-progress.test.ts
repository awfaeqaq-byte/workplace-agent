import {strict as assert} from 'node:assert'
import test from 'node:test'
import type {Attention,NextCheck,Snapshot} from '../shared/today.ts'
import {homeProgress} from '../src/home-progress.ts'

const item:Attention={id:'a',area:'live',title:'跟进交货',reason:'静默检查',href:'#/live?job=a',at:'2026-12-27T02:00:00Z',level:'info'}
const next:NextCheck={href:item.href,at:'2026-12-30T05:00:00Z',busy:false,kind:'调查',title:item.title}
const due:NextCheck={...next,at:'2026-12-30T03:00:00Z',kind:'到期核实',title:'核实到仓'}
const empty:Pick<Snapshot,'running'|'waiting'|'history'|'next'>={running:[],waiting:[],history:[],next:[]}
test('同一任务保留所有到期核实，摘要先展示待办和最早排期',()=>{
  const last={...due,title:'核实签收'}
  const entries=[next,due,last]
  const {rows,schedule}=homeProgress({...empty,history:[item],next:entries},[{...item,reason:'待签收'}])
  assert.equal(rows.length,1)
  assert.equal(rows[0].reason,'待签收')
  assert.equal(rows[0].status,'待处理')
  assert.deepEqual(rows[0].upcoming,[due,last,next])
  assert.deepEqual(schedule,[due,last,next])
  assert.deepEqual(entries,[next,due,last])
})
test('执行中不显示为新的排期，跟进中的事项排在普通历史之前',()=>{
  const other={...item,href:'#/studio?run=old',area:'studio' as const}
  const {rows,schedule}=homeProgress({...empty,history:[other,item],next:[next]},[])
  assert.equal(rows[0].status,'跟进中')
  assert.equal(rows[0].reason,item.reason)
  assert.equal(rows[1].status,'有结果')
  assert.equal(schedule.length,1)
  const active=homeProgress({...empty,running:[item],next:[{...next,busy:true},due]},[])
  assert.equal(active.rows.length,1)
  assert.equal(active.rows[0].status,'执行中')
  assert.deepEqual(active.schedule,[due])
})
test('不同时间的个人提醒共用入口仍可逐次查看，不混入已暂停任务',()=>{
  const reminder={...next,href:'#/companion?tab=scheduled',kind:'个人提醒' as const,title:'1 条提醒'}
  const {rows,schedule}=homeProgress({...empty,paused:[item],next:[reminder,{...reminder,at:due.at}]},[])
  assert.equal(rows.length,2)
  assert.equal(rows[0].area,'companion')
  assert.equal(rows[0].upcoming.length,2)
  assert.equal(rows[1].status,'已暂停')
  assert.deepEqual(rows[1].upcoming,[])
  assert.equal(schedule.length,2)
})
