import {withTestWorkbench} from './meeting-server.mjs'
import assert from 'node:assert/strict'
import {writeFile,mkdir,unlink,lstat} from 'node:fs/promises'
import {bidColumns} from '../shared/bid.ts'
import {setTimeout as wait} from 'node:timers/promises'

for(const f of Object.keys(process.env))if(f.startsWith('NEXUS_')&&f!=='NEXUS_UI_DIR')delete process.env[f]
const project='HP-JY-0745',lot='007',party='芘汀堆垛设施有限公司'
const receipt=['投标回执编号：PB-3275','项目编号：'+project,'标段：'+lot,'投标主体：'+party,'投标状态：投标文件已接收'].join('\n')
const bid={confirmed:true,project,lot,party,receipt,archive:'授标公示人工导出 · 隔离测试'}
const goal='跟进 '+project+' 私有项目正式结果'
const notice=(n,kind,body)=>['JH-151',n,project,lot,party,kind,'2025-08-02','芘汀公共交易处',body].join(',')
const candidate=notice(1,'中标候选人公示','拟推荐第一中标候选人。')
const result=notice(2,'中标公告','中标人：'+party+'。确认函截止时间：2094-11-30 17:00。')
const correction=notice(3,'更正公告','上轮结果有更正，后续以重新发布的结果为准。')
const withdrawal=notice(4,'撤销公告','原结果撤销。')
const wrong=[result.replace(',007,',',07,'),result.replace(party,party+'分公司'),result.replace(project,project+'-3')]
const archive=(...rows)=>[bidColumns,...wrong,...rows].join('\n')
const input={goal,query:'',urls:[],everyMinutes:1440,bid,notes:archive(result)}

await withTestWorkbench(async({api,p,root,btn,settled,clip,out,browser})=>{
  await api('live',{op:'create',input:{...input,query:project}},422)
  await api('live',{op:'create',input:{...input,bid:{...bid,receipt:receipt.replace(lot+'\n','7\n')}}},422)
  await p.goto(root+'/#/live')
  await p.locator('#lv-goal').fill(goal)
  const form=p.locator('.nx-bid-config')
  await form.locator('summary').click()
  await form.getByLabel(/本岗位获准读取投标回执/).check()
  for(const [name,value] of [['项目编号',project],['标段',lot],['投标主体全称',party],['公告档案来源',bid.archive],['投标回执摘录',receipt]])
    await form.getByLabel(name,{exact:true}).fill(value)
  assert.equal(await p.locator('#lv-query,#lv-urls').count(),0)
  await p.locator('.live-upload input[type=file]').setInputFiles({name:'archive.csv',mimeType:'text/csv',buffer:Buffer.from(archive(result,candidate,result))})
  await p.waitForFunction(()=>document.querySelector('#lv-notes').value.includes('JH-151'))
  await btn('开始调查').click()
  const first=await settled(j=>j.bid)
  const {id}=first
  const r=first.runs[0],b=r.bid
  assert.equal(b.checked,6)
  assert.equal(b.matched,3)
  assert.equal(b.duplicates,1)
  assert.equal(b.state,'result')
  assert.equal(b.deadline,'2094-11-30T09:00:00.000Z')
  assert.equal(r.model,undefined)
  assert.equal(r.researched,undefined)
  assert.match(b.draft,/内部草稿/)
  assert.equal(first.book.cases.length,1)
  const panel=p.locator('.live-results .nx-bid')
  const openAnalysis=async()=>{const analysis=p.locator('.live-results .live-analysis').first();if(await analysis.getAttribute('open')===null)await analysis.locator(':scope > summary').click()}
  await openAnalysis()
  await panel.getByText('内部私稿 · 未提交').waitFor()
  await panel.locator('summary').click()
  await clip('bid-open',panel)
  await p.setViewportSize({width:375,height:2000})
  await clip('bid-mobile',panel)
  await p.setViewportSize({width:1200,height:980})
  assert.ok(!(await panel.innerText()).includes('分公司'))
  const peer=await browser.newContext()
  const s=await (await peer.request.get(root+'/v1/session')).json()
  await api('live',{op:'run',id,rev:first.rev},404,peer,s.rev)
  assert.equal((await api('live',undefined,200,peer,s.rev)).jobs.length,0)
  await peer.close()
  await btn('立即复查').click()
  const again=await settled(j=>j.id===id&&j.runs.length>1)
  assert.equal(again.runs[0].signal,r.signal)
  assert.equal(again.runs[0].attention.at,r.attention.at)
  assert.equal(again.book.cases.length,1)
  assert.equal(again.runs[0].bid.newVersions,0)
  await api('live',{op:'update',id,rev:first.rev,input},409)
  await api('live',{op:'update',id,rev:again.rev,input:{...input,bid:undefined,query:project}},409)
  await btn('立即复查').waitFor()
  await btn('编辑资料').click()
  assert.ok(await p.getByLabel('标段',{exact:true}).evaluate(n=>n.readOnly))
  await p.locator('#lv-notes').fill(archive(result,correction))
  const saved=p.waitForResponse(res=>res.request().method()==='POST'&&res.url().endsWith('/v1/live'))
  await btn('保存并重新调查').click()
  assert.equal((await saved).status(),200)
  const changed=await settled(j=>j.id===id&&j.runs[0].bid.state==='review')
  assert.equal(changed.runs[0].bid.draft,undefined)
  assert.equal(changed.runs[0].replaces,r.signal)
  await panel.getByText('需要核实').waitFor({state:'attached'})
  await openAnalysis()
  await panel.getByText('需要核实').waitFor()
  assert.equal(await panel.locator('.nx-bid-draft').count(),0)
  // Use only the unique UUID assigned by this isolated test service. Never
  // replace an existing source or touch a running user's file.
  assert.match(id,/^[a-f\d-]{36}$/)
  const path='.local/feeds/'+id+'.csv'
  assert.ok((await lstat('.local')).isDirectory())
  await mkdir('.local/feeds',{recursive:true,mode:0o700})
  assert.ok((await lstat('.local/feeds')).isDirectory())
  await writeFile(path,archive(correction,result),{flag:'wx',mode:0o600})
  try{
    const reviewAt=new Date(Date.now()+2800).toISOString()
    await api('live',{op:'update',id,rev:changed.rev,input:{...input,feed:true,onFileChange:true,notes:'',reviewAt}})
    const reminded=await settled(j=>j.id===id&&j.reviewedAt===reviewAt)
    assert.equal(reminded.runs[0].bid.newVersions,0)
    assert.match(reminded.runs[0].summary,/已到约定复查时间/)
    await writeFile(path,archive(result,correction,withdrawal))
    const stopped=await settled(j=>j.id===id&&j.runs[0].bid.state==='withdrawn')
    assert.equal(stopped.runs[0].bid.draft,undefined)
    assert.equal(stopped.runs[0].bid.records[0].kind,'withdrawn')
    assert.ok(Date.parse(stopped.runs[0].at)<Date.parse(reminded.periodAt))
    await p.reload()
    await panel.getByText('已暂停').waitFor({state:'attached'})
    await openAnalysis()
    await panel.getByText('已暂停').waitFor()
    await clip('bid-withdrawn',panel)
    assert.equal((await api('live/handoffs')).tickets.length,0)
    const final=(await api('live',{op:'revoke',id,rev:stopped.rev})).jobs[0]
    assert.equal(final.status,'revoked')
    assert.equal(final.nextAt,null)
    await writeFile(path,archive(result))
    await wait(2700)
    const check=(await api('live')).jobs[0]
    assert.equal(check.rev,final.rev)
    assert.equal(check.runs[0].bid.state,'withdrawn')
    const summary={first:{state:b.state,checked:b.checked,matched:b.matched,dedup:b.duplicates},duplicateNoticeCount:again.book.cases.length,
      changed:changed.runs[0].bid.records[0].kind,noChangeAtDue:reminded.runs[0].bid.newVersions===0,
      notificationAfterFileChange:stopped.runs[0].bid.state,revoked:check.status,submitted:false,crossSession:404,staleRevision:409}
    await writeFile(out+'/bid.json',JSON.stringify(summary,null,2)+'\n')
    console.log('A10 local PostgreSQL and Chromium',summary)
  }finally{await unlink(path)}
})
