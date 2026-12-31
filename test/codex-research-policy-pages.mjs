import {withTestWorkbench} from './meeting-server.mjs'
import assert from 'node:assert/strict'
import {writeFile} from 'node:fs/promises'
import {nxSelectOption} from './nexus-select.mjs'

for(const f of Object.keys(process.env))if(f.startsWith('NEXUS_')&&f!=='NEXUS_UI_DIR')delete process.env[f]
const notes='4.2 用户确认订单前，应同时看到收费明细和应付总额。'
const text='第一条 本办法适用于临时仓位预订。\n第二条 本办法自2025年5月1日起生效。\n第五条 用户确认订单前，应同时看到收费明细和应付总额。'
const names=['预订说明','服务费详情','预订核准页']
const scope='临时仓位预订'
const settings={goal:'跟踪展示环节与政策版本',policy:{scope,text},notes,query:'',urls:[],everyMinutes:1440}
await withTestWorkbench(async({api,p,root,settled,clip,out,browser})=>{
  await api('live',{op:'create',input:settings})
  const first=await settled(j=>!!j.policy)
  const policy=first.runs[0].policy
  const clause=policy.clauses.find(c=>c.topic==='应付合计')
  assert.equal(clause.state,'similar')
  const current=async()=>(await api('live')).jobs[0]
  const command=async entry=>{
    const job=await current()
    return {op:'policyProof',id:job.id,rev:job.rev,entry:{version:policy.version,clause:clause.id,...entry}}
  }
  const attempt=async()=>api('live',await command({action:'complete',reason:'本人核对正式发布及所有页面。'}),409)
  await p.goto(root+'/#/live')
  const analysis=p.locator('.live-results .live-analysis').first()
  await analysis.locator(':scope > summary').click()
  const row=p.locator('.live-results .nx-clause').filter({hasText:'应付合计'}).first()
  const inside=row.locator('.nx-proof')
  const open=async()=>{
    if(!await inside.evaluate(n=>n.open))await inside.locator(':scope > summary').click()
  }
  const press=async(loc,name)=>loc.getByRole('button',{name,exact:true}).click()
  await press(row,'登记人工复核')
  await nxSelectOption(row.getByLabel('复核状态'),'checked')
  await row.getByLabel('复核依据').fill('已按正式版本检查受检条款。')
  await press(row,'保存本版记录')
  await row.locator('.nx-law-record').waitFor()
  await open()
  await inside.getByLabel('发布版本').fill('QA-A2')
  for(let i=0;i<names.length;i++){
    if(i)await press(inside,'添加必检页')
    await inside.getByLabel('必检页 '+(i+1)).fill(names[i])
    await inside.getByLabel('验收短语 '+(i+1)).fill('收费明细、应付总额')
  }
  await press(inside,'登记必检清单')
  await inside.getByText(/QA-A2 · 测试环境/).waitFor()
  const page=n=>inside.locator('.nx-proof-page[aria-label="核验 '+names[n]+'"]')
  const checkPage=async(n,missing=false)=>{
    const el=page(n)
    await el.waitFor()
    const form=el.locator('.nx-snapshot')
    if(!await form.evaluate(d=>d.open))await form.locator('summary').click()
    await el.getByLabel('页面脱敏快照').fill(names[n]+' 预订确认前，已列出收费明细'+(missing?'，应付总额未显示。':'和应付总额。'))
    await press(el,'保存快照并核对')
    if(missing){
      await el.getByText(/否定或缺失/).waitFor()
      assert.equal(await el.getByRole('button',{name:'确认此页'}).count(),0)
      return
    }
    await el.getByLabel('页面核验依据').fill('已在确认前核对两项费用内容，验收人记录 '+(n+1))
    await press(el,'确认此页')
    await el.getByText(/· 已确认/).waitFor()
  }
  for(const i of [0,1,2])await checkPage(i)
  await attempt()
  assert.equal(await inside.getByRole('button',{name:'确认本版页面验收'}).count(),0)
  await press(inside,'调整清单或登记正式版本')
  await nxSelectOption(inside.getByLabel('受检环境'),'production')
  await inside.getByLabel('发布版本').fill('REL-B9')
  await inside.getByLabel('实际上线时间').fill('2025-07-26T12:00')
  await inside.getByLabel('正式发布凭证').fill('产线发布归档单 PR-5562')
  await inside.getByLabel(/我已核实政策发布机关/).check()
  await inside.getByLabel('发布机关',{exact:true}).fill('宝塘港仓储服务处')
  await inside.getByLabel('正式原件依据').fill('原件归档 BT-2061 已查验')
  await press(inside,'重新登记并清空本版快照')
  await inside.getByText(/REL-B9 · 正式环境/).waitFor()
  const released=(await current()).policyProofs[0]
  assert.ok(released.pages.every(t=>!t.snapshot))
  const stale=await command({action:'complete',reason:'发布登记后缺少全部页面。'})
  const peer=await browser.newContext()
  const session=await (await peer.request.get(root+'/v1/session')).json()
  await api('live',stale,404,peer,session.rev)
  await peer.close()
  await checkPage(0)
  await checkPage(1,true)
  await attempt()
  await api('live',stale,409)
  await p.setViewportSize({width:375,height:2300})
  await clip('proof-missing',inside)
  await checkPage(1)
  await attempt()
  await checkPage(2)
  await inside.getByLabel('本版验收记录').fill('三页均按 REL-B9 批次逐页核查。')
  await press(inside,'确认本版页面验收')
  await inside.getByText(/本版页面已验收/).waitFor()
  const done=(await current()).policyProofs[0]
  assert.ok(done.completed&&done.pages.every(n=>n.snapshot.confirmation))
  await clip('proof-pass',inside)
  await p.reload()
  if(!await analysis.evaluate(n=>n.open))await analysis.locator(':scope > summary').click()
  await open()
  await inside.getByText(/本版页面已验收/).waitFor()
  await checkPage(2,true)
  await attempt()
  assert.equal((await current()).policyProofs[0].completed,undefined)
  await checkPage(2)
  await inside.getByLabel('本版验收记录').fill('第 3 页已按原批次修正并复核。')
  await press(inside,'确认本版页面验收')
  await inside.getByText(/本版页面已验收/).waitFor()
  const latest=await current()
  await api('live',{op:'update',id:first.id,rev:latest.rev,input:{...settings,policy:{scope,text:text+'本办法已经撤销。'}}})
  const retired=await settled(j=>j.runs.length===2)
  assert.equal(retired.runs[0].policy.stage,'withdrawn')
  assert.ok(retired.policyProofs[0].retired&&!retired.policyProofs[0].completed)
  await attempt()
  const after=(await api('live',{op:'revoke',id:first.id,rev:retired.rev})).jobs[0]
  assert.equal(after.status,'revoked')
  await attempt()
  assert.equal((await api('live/handoffs')).tickets.length,0)
  const result={clause:clause.topic,release:done.release,required:done.pages.map(p=>p.name),verified:done.pages.length,
    trialBlocked:true,missingBlocked:true,denialBlocked:true,scope:404,version:409,rechecked:true,
    afterWithdrawal:retired.runs[0].policy.stage,outbound:0}
  await writeFile(out+'/proof.json',JSON.stringify(result,null,2))
  await writeFile('.local/qa-codex-policy-pages.md',[
    '# 政策页面复验','',new Date().toISOString(),'',
    '本次使用合成的仓位预订办法、制度、发布记录和本地脱敏页面文字，运行 Chromium、本机临时服务与 PostgreSQL。禁用模型。未访问外部网站或提交到第三方系统。','',
    '- 预订说明、服务费详情、预订核准页均登记收费明细与应付总额两项验收短语。测试版 QA-A2 三页确认齐全仍拒绝办结。',
    '- 登记正式版 REL-B9 后旧测试快照全部失效。缺页、明确写着“应付总额未显示”的反例均拒绝验收。三页更正、分别人工确认、填写验收记录后通过。刷新后数据仍在。',
    '- 第三页出现新反例时原验收自动撤回。重新取证且逐页确认后可再次验收。文件撤销后旧凭证停用。其他会话 404，过期任务版本 409，实际跨岗发送 0 次。',
    '- 该结果只验证当前条款、页面记录和权限。未核实真实发布机关或真实系统的上线状态。公开网址由独立测试使用本地传输回放核验。','',
    '运行 node --test test/live-policy-proof.test.ts。先构建前端，再运行 node test/codex-research-policy-pages.mjs。可用 NEXUS_UI_DIR 指定前端目录。'
  ].join('\n'))
  console.log(JSON.stringify(result))
})
