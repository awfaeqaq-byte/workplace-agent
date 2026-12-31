// A sales export only, isolated browser, service and database. No API account.
import {withTestWorkbench} from './meeting-server.mjs'
import {workbook} from './workbook-fixture.ts'
import {crmHeaders} from '../shared/research-crm.ts'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {nxSelectOption} from './nexus-select.mjs'


for(const key of Object.keys(process.env))if(key.startsWith('NEXUS_')&&key!=='NEXUS_UI_DIR')delete process.env[key]
const yesterday=n=>new Date(Date.now()+8*3600000-n*86400000).toISOString().slice(0,10)
const period=(offset,total,asia)=>Array.from({length:total},(_,i)=>{
  const id=offset+i
  return ['LD-'+id,'P-'+id,'ID-'+id,'销售主体'+id,i<asia?'东南亚':'欧洲',yesterday(id),'已确认','工业自动化','转介绍']
})
const records=[crmHeaders.split(','),...period(91,20,8),...period(1,8,6)]
records.push(records[1].slice(),['LD-404','P-404','ID-404','已撤单的主体','东南亚',yesterday(3),'已撤销','工业自动化','直访'])
const xlsx=workbook(records,'内部页签甲')
await withTestWorkbench(async({p,root,btn,api,settled,clip})=>{
  const writes=[]
  p.on('request',req=>{if(req.method()==='POST')writes.push(req.postData())})
  await p.goto(root+'/#/live')
  await p.locator('#lv-goal').fill('查一下东南亚询盘占比变化，能否说明当地需求增加？')
  await p.getByLabel(/核查 CRM 询盘/).check()
  await p.locator('#crm-source').fill('季度导出 · 销售部')
  await p.getByLabel(/两期各 90 天/).check()
  await p.locator('.live-upload input[type=file]').setInputFiles({
    name:xlsx.name,mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer:Buffer.from(await xlsx.arrayBuffer())
  })
  const dialog=p.getByRole('dialog',{name:'选择工作表'})
  await nxSelectOption(dialog.getByRole('combobox',{name:'工作表'}),{label:'内部页签甲'})
  await dialog.getByRole('button',{name:'导入草稿'}).click()
  assert.deepEqual(writes,[])
  await btn('开始调查').click()
  const job=await settled(j=>j.crm)
  const run=job.runs[0]
  assert.match(run.summary,/东南亚.*40%.*75%.*8.*6/)
  assert.match(run.summary,/其他地区.*12.*2/)
  assert.equal(run.discovery.crm.regional.items[0].state,'denominator')
  assert.equal(run.discovery.crm.duplicates,1)
  assert.equal(run.discovery.crm.excluded,1)
  assert.equal(run.research,undefined)
  assert.doesNotMatch(JSON.stringify(writes),/内部页签甲|\.xlsx/)
  const owner=p.locator('.live-results')
  const view=owner.getByRole('region',{name:'东南亚地区比较'})
  await view.getByText('其他地区减少').waitFor()
  await clip('crm-region-desktop',view)
  await view.getByText('逐条核对计入、合并与排除').click()
  const filter=view.getByRole('combobox',{name:'明细范围'})
  const search=view.getByRole('textbox',{name:'筛选原始记录'})
  await nxSelectOption(filter,'current')
  assert.equal(await view.locator('.crm-record').count(),6)
  await search.fill('ID-2')
  assert.equal(await view.locator('.crm-record').count(),1)
  assert.match(await view.innerText(),/第 23 行.*P-2/)
  await search.fill('')
  await nxSelectOption(filter,'previous-other')
  assert.match(await view.innerText(),/共 12 条/)
  await view.getByRole('button',{name:/再显示/}).click()
  assert.equal(await view.locator('.crm-record').count(),12)
  await nxSelectOption(filter,'duplicate')
  assert.match(await view.innerText(),/合并至第 2 行/)
  await nxSelectOption(filter,'excluded')
  assert.match(await view.innerText(),/已撤销或失效/)
  for(const width of [768,390,320]){
    await p.setViewportSize({width,height:815})
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'page width '+width)
    await clip('crm-region-'+width,view)
  }
  await p.setViewportSize({width:1220,height:950})
  const downloaded=p.waitForEvent('download')
  await owner.getByRole('button',{name:'导出报告'}).click()
  const report=await readFile(await (await downloaded).path(),'utf8')
  assert.match(report,/东南亚.*40%.*75%/)
  assert.match(report,/P-404.*已撤销或失效/)
  assert.doesNotMatch(report,/内部页签甲|\.xlsx/)
  await btn('编辑资料').click()
  await p.locator('#crm-region').fill('欧洲')
  await btn('保存并重新调查').click()
  const revised=await settled(j=>j.id===job.id&&j.runs.length>1)
  const changed=revised.runs[0]
  assert.equal(changed.discovery.crm.regional.requested,'欧洲')
  assert.equal(changed.replaces,run.signal)
  assert.match(changed.reassessment,/地区或资料范围/)
  const europe=owner.getByRole('region',{name:'欧洲地区比较'})
  await europe.waitFor()
  assert.equal(await view.count(),0)
  await btn('编辑资料').click()
  const revisedRecords=[...records,[...records[1].slice(0,6),'已撤销',...records[1].slice(7)]]
  await p.locator('#lv-notes').fill(JSON.stringify(revisedRecords.slice(1).map(row=>
    Object.fromEntries(records[0].map((field,i)=>[field,row[i]])))))
  await btn('保存并重新调查').click()
  const conflict=await settled(j=>j.id===job.id&&j.runs.length>2)
  assert.equal(conflict.runs[0].discovery.crm.regional.items[0].state,'hold')
  await europe.getByText(/3 行项目或询盘字段相互冲突/).waitFor()
  await europe.getByText('逐条核对计入、合并与排除').click()
  await nxSelectOption(europe.getByRole('combobox',{name:'明细范围'}),'issues')
  assert.equal(await europe.locator('.crm-record').count(),3)
  assert.match(await europe.innerText(),/第 1 条.*P-91/)
  assert.equal((await api('live/handoffs')).tickets.length,0)
  await btn('暂停').click()
  await btn('恢复跟进').waitFor()
  console.log('PASS 区域分母变化、导入与逐行复核、320px、报告、切换地区、JSON 撤单冲突与暂停，无自动外发。')
})
