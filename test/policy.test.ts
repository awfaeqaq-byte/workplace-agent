import {test} from 'node:test'
import assert from 'node:assert/strict'
import {apply,initial,inspectOrder,view,compareStandard} from '../server/flows/policy.ts'

const action=(s:ReturnType<typeof initial>,op:string,params:Record<string,unknown>={},actor='director')=>
  apply(JSON.parse(JSON.stringify(s)),{op,...params},actor)
const reject=(fn:()=>unknown,statusCode:number)=>assert.throws(fn,{statusCode})
const approval={article:7,announcementVersion:2,internal:'3.5'}
const approve=(s:ReturnType<typeof initial>)=>action(s,'approve',approval,'legal')
const examine=(s:ReturnType<typeof initial>,variant='complete')=>action(s,'test',{variant})
const register=(s:ReturnType<typeof initial>,stale=false)=>action(s,'register',{build:s.tests.at(-1)?.build,stale})
const verify=(s:ReturnType<typeof initial>,page:string)=>action(s,'verify',{page,release:s.releases.at(-1)?.id})

test('政策 • 生效时间和适用范围均符合才确认制度差异',()=>{
  const old={details:'确认前',total:'支付后'}
  assert.equal(compareStandard('2026-12-20','订单确认页',old).inScope,false)
  assert.equal(compareStandard('2026-12-21','商品页',old).inScope,false)
  assert.deepEqual(compareStandard('2026-12-21','订单确认页',old),{inScope:true,detailsMismatch:false,totalMismatch:true})
  const fixed=view(approve(initial()),'legal')!
  assert.ok(fixed.stage==='effective')
  assert.equal(fixed.comparison.totalMismatch,false)
})

test('政策 • 征求意见期间只记录草案，未开始判定',()=>{
  const draft=action(initial(),'sample',{stage:'draft'})
  assert.equal(draft.initial.length,0)
  reject(()=>approve(draft),409)
  reject(()=>examine(draft),409)
  const effective=action(draft,'adopt')
  assert.deepEqual(effective.initial.map(r=>r.pass),[true,false,false])
  assert.equal(effective.initial[1].defects[0],'确认后才显示合计')
  assert.equal(effective.initial[2].defects[0],'确认前未显示合计')
})
test('政策 • 比对实际明细和合计，不能仅凭文本或旧结果判定',()=>{
  const screen=initial().initial[0]
  assert.equal(inspectOrder(screen).pass,true)
  const order=structuredClone(screen)
  const line=order.elements.find(row=>row.kind==='fee')!
  line.fen++
  assert.equal(inspectOrder(order).pass,false)
  const doubled=structuredClone(screen)
  doubled.elements.unshift({kind:'sum',fen:screen.expectedFen})
  assert.equal(inspectOrder(doubled).pass,false)
  const noConfirm=structuredClone(screen)
  noConfirm.elements=noConfirm.elements.filter(item=>item.kind!=='confirm')
  assert.equal(inspectOrder(noConfirm).pass,false)
})
test('政策 • 核准受角色与条款版本约束，登记发布需测试全部通过',()=>{
  assert.equal(view(initial(),'lin'),null)
  assert.equal(view(initial(),'guest'),null)
  reject(()=>action(initial(),'approve',approval,'lin'),403)
  reject(()=>action(initial(),'approve',{...approval,article:2}),400)
  reject(()=>action(initial(),'approve',{...approval,announcementVersion:1}),400)
  reject(()=>action(initial(),'approve',{...approval,internal:'3.4'}),400)
  reject(()=>action(initial(),'approve',{article:2,internal:'3.5'}),400)
  reject(()=>examine(initial()),409)
  const approved=approve(initial())
  reject(()=>action(approved,'test',{variant:'complete'},'legal'),403)
  reject(()=>action(approved,'register',{build:'WEB-18',stale:false}),409)
})
for (const variant of ['partial','wrong','hidden']) test('政策 • 拒绝不完整测试版 / '+variant,()=>{
  const incomplete=examine(approve(initial()),variant)
  assert.equal(incomplete.tests[0].pages[2].pass,false)
  reject(()=>register(incomplete),409)
  const corrected=examine(incomplete)
  assert.ok(corrected.tests[1].pages.every(row=>row.pass))
  assert.equal(corrected.tests[0].pages[2].pass,false)
  reject(()=>action(corrected,'register',{build:incomplete.tests[0].build,stale:false}),409)
})
test('政策 • 发布记录和单页通过不能替代其余页面复验',()=>{
  const released=register(examine(approve(initial())))
  const initialView=view(released,'legal')!
  assert.ok(initialView.stage==='effective')
  assert.equal(initialView.next,'verify')
  assert.doesNotMatch(JSON.stringify(initialView),/"screens"/)
  assert.equal(initialView.releases[0].reviewed.length,0)
  const first=verify(released,'fleet')
  const firstView=view(first,'legal')!
  assert.ok(firstView.stage==='effective')
  assert.deepEqual(firstView.complete,['fleet'])
  assert.equal(firstView.next,'verify')
  assert.deepEqual(verify(first,'fleet'),first)
  reject(()=>verify(first,'retail'),409)
  const done=view(verify(first,'renewal'),'director')!
  assert.ok(done.stage==='effective')
  assert.equal(done.next,'done')
  assert.deepEqual(done.complete,['fleet','renewal'])
})
test('政策 • 线上版滞后时重新测试和登记，保留前版快照及失败记录',()=>{
  const stale=register(examine(approve(initial())),true)
  const failed=verify(verify(stale,'renewal'),'fleet')
  assert.equal(failed.releases[0].reviewed[0].pass,false)
  assert.match(failed.releases[0].reviewed[0].defects[0],/版本/)
  const fixed=register(examine(failed))
  reject(()=>action(fixed,'verify',{release:stale.releases[0].id,page:'renewal'}),409)
  const all=view(verify(verify(fixed,'fleet'),'renewal'),'director')!
  assert.ok(all.stage==='effective')
  assert.equal(all.next,'done')
  assert.equal(all.tests.length,2)
  assert.equal(all.releases[0].reviewed[0].pass,false)
  assert.equal(all.releases[1].reviewed.length,2)
})
