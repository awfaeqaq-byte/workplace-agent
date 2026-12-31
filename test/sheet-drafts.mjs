// Selected cells alone enter the local editor. Never send a workbook on selection.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {workbook} from './workbook-fixture.ts'
import {withTestWorkbench} from './meeting-server.mjs'
import {nxSelectOption} from './nexus-select.mjs'


for(const key of Object.keys(process.env))if(key.startsWith('NEXUS_')&&key!=='NEXUS_UI_DIR')delete process.env[key]
const text=(await readFile('docs/examples/equipment-inspection.csv','utf8')).trim()
const make=async data=>({name:'私有车间汇总.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  buffer:Buffer.from(await workbook(data,'本机私有页签').arrayBuffer())})
const equipment=await make(text.split(/\r?\n/).map(row=>row.split(',')))
if(process.argv[2])equipment.buffer=await readFile(process.argv[2])
await withTestWorkbench(async({p,root,out,api,btn})=>{
  const writes=[]
  p.on('request',r=>{if(r.method()==='POST')writes.push([new URL(r.url()).pathname,r.postData()])})
  const dialog=p.getByRole('dialog',{name:'选择工作表'})
  const sheet=dialog.getByRole('combobox',{name:'工作表'})
  const accept=dialog.getByRole('button',{name:'导入草稿'})
  const liveFile=p.locator('.live-upload input[type=file]')
  const notes=p.locator('#lv-notes')
  const drag=async(target,...files)=>{
    const transfer=await p.evaluateHandle(data=>{
      const dt=new DataTransfer()
      for(const {name,mimeType,bytes} of data)dt.items.add(new File([new Uint8Array(bytes)],name,{type:mimeType}))
      return dt
    },files.map(f=>({name:f.name,mimeType:f.mimeType,bytes:[...f.buffer]})))
    try{
      await target.dispatchEvent('dragover',{dataTransfer:transfer})
      assert.equal(await target.getAttribute('data-file-drop'),'ready')
      await target.dispatchEvent('drop',{dataTransfer:transfer})
      assert.equal(await target.getAttribute('data-file-drop'),null)
    }finally{await transfer.dispose()}
  }
  const open=async(input,content,width=1280,dropTarget)=>{
    await p.setViewportSize({width,height:width<700?844:920})
    if(dropTarget)await drag(dropTarget,content)
    else await input.setInputFiles(content)
    await sheet.waitFor()
    assert.ok(await accept.isDisabled())
    assert.equal(await sheet.inputValue(),'')
    await nxSelectOption(sheet,{label:content===equipment&&process.argv[2]?'设备巡检':'本机私有页签'})
    await dialog.getByRole('table').waitFor()
    assert.ok(await accept.isEnabled())
    assert.ok(await dialog.evaluate(el=>[el,el.querySelector('.modal-body')].every(node=>node.scrollWidth<=node.clientWidth+1)))
  }
  await p.goto(root+'/#/live')
  await p.locator('#lv-goal').fill('巡检装配线设备运行情况，核对每台的换新成本。')
  assert.match(await liveFile.getAttribute('accept'),/\.xlsx/)
  await drag(notes,equipment,equipment)
  await p.getByText(/每次只能导入一份/).waitFor()
  assert.equal(await notes.inputValue(),'')
  await open(liveFile,equipment,1280,notes)
  await p.screenshot({path:out+'/sheet-live.png',animations:'disabled'})
  await p.keyboard.press('Escape')
  assert.equal(await notes.inputValue(),'')
  await notes.fill('保留中的数据')
  await open(liveFile,equipment,320)
  await accept.click()
  const replace=p.getByRole('dialog',{name:'替换本次资料？'})
  await replace.waitFor()
  assert.equal(await notes.inputValue(),'保留中的数据')
  await p.keyboard.press('Escape')
  await open(liveFile,equipment,390)
  await accept.click()
  await replace.getByRole('button',{name:'确认替换'}).click()
  assert.match(await notes.inputValue(),/搬运机械臂 AX-06/)
  assert.deepEqual(writes,[])
  await btn('先试查一次').click()
  const preview=p.getByRole('dialog',{name:'本次试查'})
  await preview.getByRole('group',{name:'选择设备'}).waitFor()
  assert.match(await preview.innerText(),/18,000元/)
  assert.match(await preview.innerText(),/110,200元/)
  assert.equal(writes.length,1)
  assert.equal(writes[0][0],'/v1/live/inspect')
  assert.doesNotMatch(writes[0][1],/私有|\.xlsx|workbook|sheetName/)
  assert.equal(JSON.parse(writes[0][1]).notes,text)
  await p.keyboard.press('Escape')
  assert.equal((await api('live')).jobs.length,0)
  await p.goto(root+'/#/studio')
  await p.getByLabel('委托目标',{exact:true}).fill('按仓库汇总件数')
  const studio=p.locator('.st-source input[type=file]')
  await studio.waitFor({state:'attached'})
  const excel=await make([['仓库','件数'],['东','0'],['西','18']])
  const data=p.getByLabel('本次资料',{exact:true})
  await open(studio,excel,768,data)
  await accept.click()
  assert.match(await data.inputValue(),/东.*0[\s\S]+西.*18/)
  assert.equal(writes.length,1)
  const prior=await data.inputValue()
  await studio.setInputFiles({...excel,buffer:Buffer.from('not a workbook')})
  await dialog.getByRole('alert').waitFor()
  await p.keyboard.press('Escape')
  assert.equal(await data.inputValue(),prior)
  assert.equal(writes.length,1)
  assert.equal((await api('studio')).files.length,0)
  console.log('PASS XLSX 在两个编辑器手动选表、原稿保护、无上传、窄屏操作和五台设备试查。')
})
