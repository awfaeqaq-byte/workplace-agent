// Separate, temporary database, loopback port and web build. External traffic
// consists solely of a fixed public subject. Never reuse a running workbench.
import assert from 'node:assert/strict'
import {mkdir,mkdtemp,writeFile,access} from 'node:fs/promises'
import {createServer} from 'node:net'
import {once} from 'node:events'
import {spawn} from 'node:child_process'
import {setTimeout as wait} from 'node:timers/promises'
import {chromium} from 'playwright'
import {nxSelectOption} from './nexus-select.mjs'

if(process.env.NEXUS_RESEARCH_PUBLIC!=='1')throw Error('Set NEXUS_RESEARCH_PUBLIC=1 to opt into public verification.')
const out='.local/research-check'
await mkdir(out,{recursive:true})
const build=process.env.NEXUS_UI_DIR ?? 'dist'
await access(build+'/index.html')
const dir=await mkdtemp('.local/research-db-')
const reserve=createServer()
reserve.listen(0,'127.0.0.1')
await once(reserve,'listening')
const port=reserve.address().port
await new Promise(resolve=>reserve.close(resolve))
assert.notEqual(port,4321)
const root='http://127.0.0.1:'+port
const service=spawn(process.execPath,['server/main.ts'],{stdio:['ignore','inherit','inherit'],env:{
  ...process.env,NEXUS_PORT:String(port),NEXUS_UI_DIR:build,NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_DATA_DIR:dir,NEXUS_LIVE_MODEL:'0'
}})
const closed=once(service,'exit')
let browser
try{
  for(let i=0;i<160;i++){
    if(service.exitCode!==null)throw Error('Test service exited.')
    if(await access(dir+'/service.json').then(()=>true,()=>false))break
    await wait(250)
  }
  browser=await chromium.launch({channel:'chrome'}).catch(()=>chromium.launch())
  const ctx=await browser.newContext({locale:'zh-CN',viewport:{width:1420,height:1050}})
  const p=await ctx.newPage(),errors=[]
  p.on('pageerror',err=>errors.push(err.message))
  const clip=async(name,node)=>node.screenshot({path:out+'/'+name+'.png',animations:'disabled'})
  const jobs=async()=>(await (await ctx.request.get(root+'/v1/live')).json()).jobs
  const btn=name=>p.getByRole('button',{name,exact:true})
  const ready=async checks=>{
    for(let i=0;i<175;i++){
      const j=(await jobs())[0]
      if(j?.status==='failed')throw Error(j.error)
      if(j?.status==='active'&&j.book?.checks===checks)return j
      await wait(400)
    }
    throw Error('Timeout waiting for test job')
  }
  await p.goto(root+'/#/live')
  await p.locator('#lv-goal').fill('了解公开的 Python 版本更新')
  assert.deepEqual(await jobs(),[])
  await p.locator('.nx-settings summary').click()
  const confirm=p.locator('.nx-settings input[type=checkbox]')
  assert.equal(await confirm.isChecked(),false)
  const topic=p.locator('.nx-settings [role=combobox]').first()
  await nxSelectOption(topic,'public')
  assert.equal(await confirm.isDisabled(),true)
  await p.locator('.nx-settings input[type=text]').first().fill('Python 3')
  await confirm.check()
  await nxSelectOption(p.locator('.nx-settings [role=combobox]').last(),'7')
  assert.equal(await confirm.isChecked(),false)
  await confirm.check()
  assert.equal(await p.locator('#lv-query').inputValue(),'')
  await clip('authorize',p.locator('.nx-settings'))
  await btn('开始调查').click()
  const j=await ready(1),run=j.runs[0]
  assert.equal(j.research.provider,'bing')
  assert.equal(run.research.steps[0].target,'Python 3')
  assert.ok(run.research.requests<=7)
  assert.deepEqual(run.research.sources.map(s=>s.source),run.evidence.map((_,i)=>i+1))
  await writeFile(out+'/browser.json',JSON.stringify({created:run.at,scope:j.research,result:run.research,urls:run.evidence.map(s=>s.url)},null,2))
  const panel=p.locator('.live-results .nx-research').first()
  await panel.locator('summary').click()
  await clip('desktop',panel)
  await p.setViewportSize({width:365,height:810})
  await clip('narrow',panel)
  assert.ok(await panel.evaluate(n=>n.scrollWidth<=n.clientWidth+1))
  await p.reload()
  await p.locator('.live-results .nx-research').first().waitFor()
  await btn('编辑资料').click()
  assert.equal(await confirm.isChecked(),true)
  await confirm.uncheck()
  await p.locator('#lv-notes').fill('库存量(件)\n15\n16\n17\n18')
  await btn('保存并重新调查').click()
  const cleared=await ready(2)
  assert.equal(cleared.research,undefined)
  assert.equal(cleared.runs[0].research,undefined)
  assert.deepEqual(errors,[])
  console.log(JSON.stringify({status:run.research.status,requests:run.research.requests,sources:run.research.sources.length,
    checked:['default-off','scope-edit','query-preview','real-scan','narrow-layout','reload','remove-grant']}))
}finally{
  await browser?.close()
  if(service.exitCode===null)service.kill('SIGTERM')
  await closed
}
