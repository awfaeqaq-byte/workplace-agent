// Exercise real drafts and the isolated workbench. Never use private files.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {workbook} from './workbook-fixture.ts'
import {withTestWorkbench} from './meeting-server.mjs'
import {nxSelectOption} from './nexus-select.mjs'

for(const key of Object.keys(process.env))if(key.startsWith('NEXUS_')&&key!=='NEXUS_UI_DIR')delete process.env[key]
const day=n=>new Date(Date.now()+8*3600000+86400000*n).toISOString().slice(0,10)
const valid=day(7)
const head=['机台','生产线','新机报价(万元)','报价有效至','报价状态','报价单号','供应商']
const row=(line='东线',amount='7.2',id='Q-031',when=valid,model='AX-06')=>[model,line,amount,when,'有效',id,'仅在报价表中可见']
const csv=(...rows)=>[head,...rows].map(v=>v.join(',')).join('\n')
const original=(await readFile('docs/examples/equipment-inspection.csv','utf8')).trim()
const ledger=[
  '生产线,机台,日期,良品率,停机分钟,旧机残值(元),安装调试费(元),切换停机损失(元),月停机损失(元),月维护费(元),新机月停机损失(元),新机月维护费(元)',
  ...['东线','西线'].map(line=>line+',AX-06,'+day(-1)+',91%,51,24000,8000,4000,6800,2200,1600,900')
].join('\n')
const excel={name:'保密报价.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  buffer:Buffer.from(await workbook([head,row(),row('西线','6.7','Q-032')],'报价选页').arrayBuffer())}
await withTestWorkbench(async({p,api,btn,root,clip})=>{
  const writes=[]
  p.on('request',r=>{if(r.method()!=='GET')writes.push([new URL(r.url()).pathname,r.postData()])})
  const notes=p.locator('#lv-notes'),open=btn('合并报价')
  const panel=p.getByRole('dialog',{name:'合并报价'})
  const body=panel.getByLabel('供应商报价表',{exact:true})
  const confirm=n=>panel.getByRole('button',{name:'确认补入 '+n+' 台'})
  const noOverflow=async()=>{
    assert.ok(await panel.evaluate(el=>[el,el.querySelector('.modal-body'),...el.querySelectorAll('.eq-panel,.eq-entry,.eq-row,.eq-actions')].every(n=>n.scrollWidth<=n.clientWidth+1)))
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1))
  }
  const clickOpen=async()=>{await open.click();await body.waitFor()}
  await p.goto(root+'/#/live')
  await p.locator('#lv-goal').fill('巡检装配线设备运行情况，核对每台的换新成本。')
  await notes.fill('地区,询盘数\n东南亚,22')
  assert.equal(await open.count(),0)
  await notes.fill(ledger)
  await clickOpen()
  await body.fill(csv(row(),row('东线','6.1','Q-032'),row('西线','3','Q-033',day(-1)),row('外线')))
  assert.ok(await confirm(0).isDisabled())
  assert.equal(await panel.getByText('待核对',{exact:true}).count(),2)
  assert.match(await panel.innerText(),/到期/)
  assert.match(await panel.innerText(),/未匹配/)
  await body.fill(csv(row()))
  assert.ok(await confirm(1).isEnabled())
  await panel.locator('summary').click()
  assert.equal(await panel.getByLabel('原台账',{exact:true}).inputValue(),ledger)
  assert.match(await panel.getByLabel('合并后 · CSV').inputValue(),/72000元/)
  await p.keyboard.press('Escape')
  assert.equal(await notes.inputValue(),ledger)
  await notes.fill(original)
  await clickOpen()
  await body.fill(csv(row('东线','6.9','Q-041',valid,'搬运机械臂 AX-06'),row('西线','4.8','Q-042',valid,'质检相机 OC-09')))
  assert.match(await panel.innerText(),/台账第 20 条/)
  assert.match(await panel.innerText(),/保留原价/)
  assert.match(await panel.innerText(),/72000/)
  await noOverflow()
  await clip('quote-merge-wide',panel)
  await confirm(1).click()
  assert.match(await notes.inputValue(),/Q-042/)
  assert.doesNotMatch(await notes.inputValue(),/Q-041|仅在报价表中可见/)
  await btn('撤回本次补价').click()
  assert.equal(await notes.inputValue(),original)
  await notes.fill(ledger)
  await p.setViewportSize({width:320,height:760})
  await clickOpen()
  const file=panel.locator('input[type=file]')
  const sheet=p.getByRole('dialog',{name:'选择工作表'})
  await file.setInputFiles(excel)
  await nxSelectOption(sheet.getByRole('combobox',{name:'工作表'}),{label:'报价选页'})
  await sheet.getByRole('button',{name:'导入草稿'}).click()
  await confirm(2).waitFor()
  assert.equal(await notes.inputValue(),ledger)
  await panel.getByRole('checkbox',{name:'补入 西线 / AX-06'}).uncheck()
  await noOverflow()
  await clip('quote-merge-phone',panel)
  assert.deepEqual(writes,[])
  await confirm(1).click()
  const merged=await notes.inputValue()
  assert.match(merged,/72000元/)
  assert.match(merged,/Q-031/)
  assert.doesNotMatch(merged,/Q-032|67000元|仅在报价表中可见/)
  assert.deepEqual(writes,[])
  await btn('先试查一次').click()
  const report=p.getByRole('dialog',{name:'本次试查'})
  await report.getByRole('group',{name:'选择设备'}).waitFor()
  assert.match(await report.innerText(),/18,000元/)
  assert.doesNotMatch(await report.innerText(),/Q-031|Q-032|仅在报价表中可见/)
  assert.equal(writes.length,1)
  assert.equal(writes[0][0],'/v1/live/inspect')
  assert.equal(JSON.parse(writes[0][1]).notes,merged)
  assert.doesNotMatch(writes[0][1],/仅在报价表中可见|保密报价|报价选页|workbook|\.xlsx|Q-032/)
  await p.keyboard.press('Escape')
  assert.equal((await api('live')).jobs.length,0)
  await notes.fill(merged+'\n新资料')
  assert.equal(await btn('撤回本次补价').count(),0)
  assert.equal(writes.length,1)
  console.log('PASS 两表本机预览、冲突/过期、保留原价、撤回、320px 选表与选行，唯一请求为用户主动试查，未创建职责。')
})
