import {withTestWorkbench} from './meeting-server.mjs'
import assert from 'node:assert/strict'
import {writeFile} from 'node:fs/promises'

await withTestWorkbench(async({p,api,root,clip,btn,settled,out})=>{
  await p.goto(root+'/#/live')
  // Start each time on a fresh, empty editor. Clicking a field first would
  // mask a lost checkbox change when the editor becomes pinned.
  const crm=p.getByLabel(/核查 CRM 询盘/)
  await crm.check()
  assert.ok(await crm.isChecked())
  await crm.uncheck()
  await p.reload()
  const feed=p.getByLabel('持续读取本机文件')
  await feed.press('Space')
  assert.ok(await feed.isChecked())
  assert.ok(await p.locator('#lv-notes').isDisabled())
  await feed.uncheck()
  assert.ok(await p.locator('#lv-notes').isEnabled())
  await p.reload()
  await p.getByLabel('逐条核对政策原文与本部门制度').check()
  assert.ok(await p.getByLabel('逐条核对政策原文与本部门制度').isChecked())
  assert.deepEqual((await api('live')).jobs,[])
  await btn('填入模拟政策与制度').click()
  await btn('开始调查').click()
  const j=await settled(j=>j.policy)
  const first=j.runs[0].policy
  assert.equal(first.stage,'dated')
  assert.equal(first.clauses.length,4)
  const panel=p.locator('.live-results .nx-law').first()
  const openAnalysis=async()=>{const analysis=p.locator('.live-results .live-analysis').first();if(await analysis.getAttribute('open')===null)await analysis.locator(':scope > summary').click()}
  await openAnalysis()
  const total=panel.locator('.nx-clause').filter({hasText:'应付合计'}).first()
  await panel.getByText('表述冲突').first().waitFor()
  await clip('policy-before',panel)
  await total.getByRole('button',{name:'登记人工复核'}).click()
  await total.getByLabel('复核依据').fill('请补齐 P3 付款前后的测试记录。')
  await total.getByRole('button',{name:'保存本版记录'}).click()
  await total.locator('.nx-law-record').waitFor()
  await p.reload()
  await total.locator('.nx-law-record').waitFor({state:'attached'})
  await openAnalysis()
  await total.locator('.nx-law-record').waitFor()
  const recorded=(await api('live')).jobs[0]
  assert.equal(recorded.policyReviews.length,1)
  const handoffs=await api('live/handoffs')
  assert.ok(handoffs.jobs[0].topics.includes('policy'))
  assert.deepEqual(handoffs.tickets,[])
  await p.setViewportSize({width:365,height:815})
  await clip('policy-mobile',total)
  await btn('编辑资料').click()
  await p.locator('#lv-notes').fill('3.5 用户确认订单前，应同时看到费用明细及应付合计。\n4.2 操作记录应当保存至少五年。\n4.3 应向客户提供风险提示。')
  await btn('保存并重新调查').click()
  const current=await settled(k=>k.id===j.id&&k.runs.length>=2)
  const updated=current.runs[0].policy
  assert.notEqual(updated.version,first.version)
  assert.ok(updated.clauses.every(c=>c.state==='similar'))
  assert.equal(current.policyReviews.length,1)
  await panel.getByText('文字相近').first().waitFor({state:'attached'})
  await openAnalysis()
  await panel.getByText('文字相近').first().waitFor()
  assert.equal(await panel.locator('.nx-law-record').count(),0)
  const {at:_at,...entry}=current.policyReviews[0]
  await api('live',{op:'policyReview',entry,id:current.id,rev:current.rev},409)
  await btn('暂停').click()
  await btn('恢复跟进').waitFor()
  assert.equal((await api('live')).jobs[0].nextAt,null)
  const proof={stage:first.stage,initial:first.clauses.map(c=>c.state),revised:updated.clauses.map(c=>c.state),
    history:current.policyReviews.length,paused:true,staleRejected:true,topics:handoffs.jobs[0].topics,sent:handoffs.tickets.length}
  await writeFile(out+'/policy.json',JSON.stringify(proof,null,2))
  console.log(JSON.stringify(proof))
})
