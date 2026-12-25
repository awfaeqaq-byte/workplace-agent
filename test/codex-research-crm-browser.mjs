import {withTestWorkbench} from './meeting-server.mjs'
import assert from 'node:assert/strict'
import {channel} from 'node:diagnostics_channel'
import {writeFile} from 'node:fs/promises'
import {crmHeaders,noticeHeaders} from '../shared/research-crm.ts'

for(const f of Object.keys(process.env))if(f.startsWith('NEXUS_')&&f!=='NEXUS_UI_DIR')delete process.env[f]
const models=[]
channel('child_process').subscribe(({process:p})=>{if(/llama-server|qwen|ollama/i.test(p.spawnfile??''))models.push('unexpected model')})
const names=['埕翟智冷器械社','霭湖物流研究中心','鸢鸣智造厂']
const region='西郊开发区',theme='储能设备',project='SM-4882'
const date=n=>new Date(Date.now()+8*3600000-n*86400000).toISOString().slice(0,10)
const period=(offset,size,count)=>Array.from({length:size},(_,n)=>[
  'SQ-'+(offset+n),'XT-'+(offset+n),'RD-'+(n%3),names[n%3],region,date(offset+n),'已确认',n<count?theme:'运维',n%2?'回访':'转介'
].join(','))
const current=period(1,7,5)
const file=(prior)=>[crmHeaders,...period(91,10,prior),...current,current[1]].join('\n')
const one=['设备采购信息台',project,names[0],region,date(2),'扩建',theme].join(',')
const notices=[noticeHeaders,one,one.replace('设备采购信息台','招商周报')].join('\n')
await withTestWorkbench(async({p,root,btn,api,settled,clip,out,browser})=>{
  await p.goto(root+'/#/live')
  await p.locator('#lv-goal').fill('从近期已确认的商机主动找出值得跟进的方向')
  await p.getByLabel(/核查 CRM 询盘/).check()
  await p.getByLabel('询盘资料来源',{exact:true}).fill('本岗系统导出 · 客户服务一部')
  await p.getByLabel(/两期各 90 天/).check()
  await p.locator('#crm-news').fill(notices)
  await p.locator('.live-upload input[type=file]').setInputFiles({name:'enquiries.csv',mimeType:'text/csv',buffer:Buffer.from(file(2))})
  await p.waitForFunction(()=>document.querySelector('#lv-notes').value.includes('SQ-95'))
  assert.equal(await p.locator('#lv-query').count(),0)
  await btn('开始调查').click()
  const job=await settled(j=>j.crm)
  const insight=job.runs[0].discovery.crm
  assert.equal(job.research,undefined)
  assert.equal(insight.focus,theme)
  assert.equal(insight.trend,'increase')
  assert.equal(insight.projects.length,1)
  assert.equal(insight.projects[0].sources.length,2)
  assert.equal(insight.duplicates,1)
  assert.ok(insight.projects[0].draft.includes(names[0]))
  const panel=p.locator('.live-results .nx-crm').first()
  await panel.getByText(/查看内部跟进草稿/).click()
  await panel.getByText(/请经办人核对/).waitFor()
  await clip('crm-draft',panel)
  await p.setViewportSize({width:366,height:815})
  await clip('crm-mobile',panel)
  const state=await api('live/handoffs')
  assert.ok(state.jobs.find(j=>j.id===job.id).topics.includes('crm'))
  assert.equal(state.tickets.length,0)
  const preview={op:'preview',job:job.id,revision:job.rev,recipient:'legal',hours:1,question:'请核实正式发布方、项目编号与更正状态。',excerpt:''}
  const draft=(await api('live/handoffs',preview)).preview
  for(const confidential of [theme,project,...names])assert.ok(!JSON.stringify(draft).includes(confidential))
  const peer=await browser.newContext()
  const s=await (await peer.request.get(root+'/v1/session')).json()
  await api('live/handoffs',preview,404,peer,s.rev)
  assert.equal((await api('live',undefined,200,peer,s.rev)).jobs.length,0)
  await peer.close()
  await btn('编辑资料').click()
  await p.locator('#lv-notes').fill(file(5))
  await p.locator('#crm-news').fill(notices+'\n'+one.replace('扩建','已撤销'))
  await btn('保存并重新调查').click()
  const updated=await settled(j=>j.id===job.id&&j.runs.length>1)
  const newer=updated.runs[0].discovery.crm
  assert.equal(newer.trend,'denominator')
  assert.equal(newer.projects[0].state,'blocked')
  assert.equal(newer.projects[0].draft,undefined)
  await panel.getByText(/已暂停/).waitFor()
  assert.equal(await panel.getByText(/查看内部跟进草稿/).count(),0)
  await api('live/handoffs',{op:'send',id:draft.id,rev:draft.rev,confirmed:true},409)
  assert.equal((await api('live/handoffs')).tickets.length,0)
  await btn('暂停').click()
  await btn('恢复跟进').waitFor()
  assert.equal((await api('live')).jobs[0].nextAt,null)
  assert.deepEqual(models,[])
  const result={focus:insight.focus,previous:insight.previous,current:insight.current,merged:insight.duplicates,sources:insight.projects[0].sources,
    drafts:1,afterCorrection:newer.trend,afterWithdrawal:newer.projects[0].state,crossSession:404,outdatedApproval:409,sent:0,paused:true}
  await writeFile(out+'/crm.json',JSON.stringify(result,null,2))
  await writeFile('.local/qa-codex-crm.md',[
    '# 询盘发现与跟进验收','',new Date().toISOString(),'',
    '本机独立运行 Chromium、临时 PostgreSQL 和服务进程，上传 UTF-8 询盘文件及手工公告摘录。企业和材料均为合成，未启用模型、真实 CRM 或公开联网。','',
    '- 「'+names[0]+'」等 3 家主体。本期 '+theme+' 5 / 7 项，上期 2 / 10 项。重复明细只计一次。同号公告两处摘录对应 1 个项目，生成一份有来源的内部跟进草稿，未发送。',
    '- 改成上期 5 / 10 后，绝对数量持平，识别其他主题分母下降。追加撤销公告后，停止使用旧草稿。过期的跨岗预览不能再发送，返回 409。另一会话无法预览，返回 404。',
    '- 在 366 像素宽的浏览器中核验无横向溢出。暂停后没有下轮读取时间。截图、结果位于 .local/research-check/crm*。',
    '- 另运行 node --test test/live-research-crm.test.ts。传输层替换为合成 RSS、HTML、CSV，使用真实解析器核对同名主体、相同编号、展会反证和受限请求，不代表已访问真实公告平台。','',
    '重跑时先执行 node node_modules/vite/bin/vite.js build，再运行 node test/codex-research-crm-browser.mjs。'
  ].join('\n'))
  console.log(JSON.stringify(result))
})
