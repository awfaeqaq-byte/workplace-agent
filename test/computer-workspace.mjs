// Build with npm run build before this test.
// Uses a separate database, a random port and a clean browser context.
import assert from 'node:assert/strict'
import {mkdtemp,rm,access} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {chromium} from 'playwright'
import {nxSelectOption} from './nexus-select.mjs'

process.env.NEXUS_UI_DIR??='dist'
process.env.NEXUS_DISABLE_LOCAL_MODEL='1'
for(const key of ['NEXUS_BRIDGE_CONFIG','NEXUS_INTEGRATIONS','NEXUS_FORM_CONFIG','NEXUS_LOCAL_REVIEW','NEXUS_PUBLIC_ORIGIN','NEXUS_PUBLIC_PROXY'])delete process.env[key]
await access(join(process.env.NEXUS_UI_DIR,'index.html'))
const dir=await mkdtemp(join(tmpdir(),'nexus-computer-ui-'))
process.env.NEXUS_DATA_DIR=dir
process.env.NEXUS_LIVE_MODEL='0'
let app,db,browser,p
try{
  const {openCluster,localRoot}=await import('../server/postgres.ts')
  const {initSchema}=await import('../server/store.ts')
  const {createApi}=await import('../server/api.ts')
  assert.equal(localRoot,dir)
  db=await openCluster()
  await initSchema(db.pool)
  app=await createApi(db.pool,0)
  const site=await app.listen({host:'127.0.0.1',port:0})
  browser=await chromium.launch({headless:true}).catch(()=>chromium.launch({channel:'chrome',headless:true}))
  p=await browser.newPage({viewport:{width:1336,height:912}})
  const errors=[]
  p.on('pageerror',e=>errors.push(e.message))
  p.setDefaultTimeout(16_000)
  await p.goto(site+'/#/desk')
  const click=name=>p.getByRole('button',{name,exact:true}).click()
  const file=name=>p.locator('.cf .ws-filelist button').filter({hasText:name})
  const panel=async()=>{await click('文件');await p.getByText('我的文件',{exact:true}).waitFor()}
  await panel()
  await click('接管')
  const text='产线,数量,单价\n甲,4,11\n乙,2,3\n甲,6,5\n'
  const chooser=p.waitForEvent('filechooser')
  await click('导入文件')
  const uploaded=p.waitForResponse(r=>r.url()===site+'/v1/workspace/upload')
  await (await chooser).setFiles({name:'生产.csv',mimeType:'text/csv',buffer:Buffer.from(text)})
  assert.equal((await uploaded).status(),200)
  await file('生产.csv').click()
  await click('编辑')
  await p.getByLabel('编辑文件内容').fill(text+'乙,3,7\n')
  await click('更新文件')
  await click('确认更新')
  await file('生产.csv').click()
  await p.getByRole('button',{name:/分析这张表/}).click()
  await nxSelectOption(p.getByRole('combobox',{name:'分组'}),'产线')
  await nxSelectOption(p.getByLabel('统计方式'),'sum')
  await nxSelectOption(p.getByLabel('数值列'),'')
  await p.getByLabel('算式',{exact:true}).fill('[单价] * [数量]')
  await p.getByText('查看并复用分析方案').click()
  await click('保存方案')
  await p.getByText(/终端输入 run/).waitFor()
  await click('交还管家')
  await click('运行分析')
  await p.getByText('本机处理结果',{exact:true}).waitFor()
  await panel()
  await file('生产-统计.csv').click()
  const result=await p.locator('.cf-content').textContent()
  assert.match(result,/甲,74\n乙,27/)
  const pending=p.waitForEvent('download')
  await click('下载')
  const download=await pending
  assert.equal(download.suggestedFilename(),'生产-统计.csv')
  await click('终端')
  await click('接管')
  await p.getByLabel('输入终端命令').fill('run 生产-方案.json')
  await click('执行')
  await p.getByLabel('终端输出').filter({hasText:'甲,74'}).waitFor()
  await click('交还管家')
  await click('关闭临时桌面')
  await click('确认关闭')
  await click('启动工作区')
  await panel()
  await file('生产.csv').waitFor()
  await p.setViewportSize({width:390,height:844})
  await file('生产.csv').click()
  await p.getByRole('button',{name:/分析这张表/}).click()
  assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
  assert(await p.locator('.cf').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  assert.deepEqual(errors,[])
  console.log('PASS file editor, saved recipe, export and terminal replay, desktop recovery, mobile width')
}catch(e){
  console.error(e,p?await p.locator('body').innerText().catch(()=>''):'')
  process.exitCode=1
}finally{
  await browser?.close()
  await app?.close()
  await db?.stop()
  await rm(dir,{recursive:true})
}
