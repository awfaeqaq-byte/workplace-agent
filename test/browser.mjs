/**
 * Run "npm run e2e" after building. A separate, disposable profile and port are
 * used even if the developer or a customer is viewing another local instance.
 * NEXUS_PACKAGE_ROOT tests the exact production files extracted from a ZIP.
 */
import assert from 'node:assert/strict'
import {promisify} from 'node:util'
import {execFile} from 'node:child_process'
import {createServer} from 'node:net'
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises'
import {existsSync} from 'node:fs'
import {join,resolve,dirname,basename} from 'node:path'
import {fileURLToPath} from 'node:url'
import {setTimeout as wait} from 'node:timers/promises'
import {chromium} from 'playwright'
import {nxSelectOption} from './nexus-select.mjs'


const exec=promisify(execFile)
const workspace=fileURLToPath(new URL('../',import.meta.url))
const root=process.env.NEXUS_PACKAGE_ROOT?resolve(process.env.NEXUS_PACKAGE_ROOT):workspace
const runtime=existsSync(join(root,'.runtime/node.exe'))?join(root,'.runtime/node.exe'):process.execPath
const scratch=resolve(workspace,'.local')
const out=resolve(scratch,process.env.NEXUS_PACKAGE_ROOT?'package-browser':'browser')
await mkdir(out,{recursive:true})
const db=await mkdtemp(join(scratch,'浏览器 复测-'))
const env={...process.env,NEXUS_DATA_DIR:db,NEXUS_LOCAL_REVIEW:'0',NEXUS_LOCAL_EVAL:'0'}
delete env.NEXUS_PORT
const call=async arg=>exec(runtime,['scripts/local.mjs',arg],{cwd:root,env,windowsHide:true,timeout:135000})
const service=async()=>JSON.parse(await readFile(join(db,'service.json'),'utf8'))
const dbPort=async()=>JSON.parse(await readFile(join(db,'connection.json'),'utf8')).port
const reserve=async port=>{
  const server=createServer(s=>s.destroy())
  await new Promise((ok,fail)=>server.once('error',fail).listen(port,'127.0.0.1',ok))
  return server
}
const shot=async(page,label)=>page.screenshot({path:join(out,label+'.png'),animations:'disabled',fullPage:true})
const btn=(p,name)=>p.getByRole('button',{name,exact:true})
const errors=[],layout=[],done=[]
const step=msg=>{done.push(msg);console.log('✓',msg)}
const openBrowser=async()=>{
  for(const channel of ['chrome','msedge',undefined]){
    try{return await chromium.launch({headless:true,channel})}catch(e){if(!channel)throw e}
  }
}
let browser,stopped=false,base
const results={}
async function health(){
  const res=await fetch(base+'/v1/health')
  const h=await res.json()
  assert.equal(h.workers,2)
  assert.equal(h.database,'PostgreSQL')
}
async function move(p,page){
  await p.goto(base+'/#/'+page,{waitUntil:'domcontentloaded'})
  await p.waitForFunction(name=>document.querySelector('.nav-link[aria-current=page]')?.getAttribute('href')==='#/'+name &&
    document.querySelector('main h1') && !document.querySelector('main .loading,main .no-access') &&
    document.querySelector('main')?.innerText.length>48,page)
  await p.evaluate(()=>document.fonts.ready)
}
try{
  const launch=await call('--no-open')
  let run=await service()
  const id=run.instance
  env.NEXUS_PORT=String(run.port)
  base='http://127.0.0.1:'+run.port
  assert.ok(launch.stdout.includes(base))
  await health()
  await call('--no-open')
  assert.equal((await service()).instance,id)
  step('双次启动复用同一服务和数据库，双 Worker 就绪')
  const other=join(db,'模拟复制的配置')
  await mkdir(other)
  await writeFile(join(other,'service.json'),JSON.stringify(run),{mode:0o600})
  await assert.rejects(exec(runtime,['scripts/local.mjs','--stop'],{
    cwd:root,windowsHide:true,env:{...env,NEXUS_DATA_DIR:other},timeout:6000
  }),/不属于当前目录/)
  assert.equal((await service()).instance,id)
  await health()
  step('复制运行配置后，副本无法关闭原工作区')
  browser=await openBrowser()
  results.browser=browser.version()
  const ctx=await browser.newContext({locale:'zh-CN',viewport:{width:1440,height:960},reducedMotion:'reduce'})
  ctx.on('page',p=>{
    p.setDefaultTimeout(13000)
    p.on('pageerror',e=>errors.push('script '+e.message.slice(0,200)))
    p.on('console',e=>{if(e.type()==='error')errors.push('console '+e.location().url+' '+e.text().slice(0,180))})
  })
  ctx.on('request',req=>{if(/^https?:/.test(req.url()) && !req.url().startsWith(base+'/'))errors.push('外部请求 '+new URL(req.url()).origin)})
  const api=async(path,body)=>{
    const res=await ctx.request.fetch(base+'/v1/'+path,{method:body?'POST':'GET',data:body})
    assert.equal(res.status(),200,path+' 返回 '+res.status())
    return res.json()
  }
  let p=await ctx.newPage()
  await move(p,'sales')
  await btn(p,'自动演示').waitFor()
  await p.getByText('等待历史询价',{exact:true}).waitFor()
  const first=await api('sales')
  assert.equal(first.runs,1)
  assert.deepEqual(first.result.evidence.map(x=>x.id),['N8','C17'])
  await shot(p,'01-sales')
  await btn(p,'问管家').click()
  await btn(p,'依据是什么？').click()
  await p.locator('.ask-conversation p').filter({hasText:/ORG-7/}).waitFor()
  assert.doesNotMatch(await p.locator('.ask-conversation p').innerText(),/Q17/)
  await btn(p,'关闭').click()
  assert.equal((await api('sales')).rev,first.rev)
  step('周一只给当时的依据，问管家没有消耗复查')
  const played=p.waitForResponse(r=>r.url().endsWith('/v1/sales/commands')&&r.status()===200)
  await btn(p,'自动演示').click()
  await played
  await p.close()
  const savedPort=await dbPort()
  await call('--stop')
  assert.equal(existsSync(join(db,'pgdata/postmaster.pid')),false)
  // Stay disconnected past the next scheduled point. No client drives the clock.
  await wait(2150)
  // Another program has taken both old ports while this profile was stopped.
  const httpBlock=await reserve(run.port)
  try{
    const pgBlock=await reserve(savedPort)
    try{
      delete env.NEXUS_PORT
      await call('--no-open')
    }finally{pgBlock.close()}
  }finally{httpBlock.close()}
  const resumed=await service()
  assert.notEqual(resumed.port,run.port)
  assert.notEqual(await dbPort(),savedPort)
  env.NEXUS_PORT=String(resumed.port)
  base='http://127.0.0.1:'+resumed.port
  assert.notEqual(resumed.instance,id)
  await health()
  await wait(4350)
  const after=await api('sales')
  assert.equal(after.generation,first.generation)
  assert.equal(after.status,'review')
  assert.equal(after.runs,2)
  assert.ok(after.draft&&!after.draft.reviewed)
  assert.deepEqual(after.activity.find(a=>a.kind==='round').extra.triggers.slice().sort(),['到期复查','询价回调'].sort())
  assert.equal(after.activity.flatMap(a=>a.extra.tools??[]).filter(t=>t.tool==='saveDraft').length,1)
  step('网页与数据库原端口均被占用，自动换端口后取回原任务与草稿')
  step('关页面与整台服务，重启 PostgreSQL、接入层和两个 Worker，合并两种唤醒且只写一稿')
  p=await ctx.newPage()
  await move(p,'sales')
  await btn(p,'查看邮件草稿').waitFor()
  await shot(p,'02-review')
  await btn(p,'查看邮件草稿').click()
  await shot(p,'03-draft')
  const text=p.getByRole('textbox',{name:'草稿正文'})
  await text.fill('修改后核实二号线输送机规格，暂不发出。')
  const newer=await api('sales')
  await api('sales/commands',{op:'save',generation:newer.generation,revision:newer.rev,id:newer.draft.id,version:newer.draft.version,reviewed:false,content:'另一标签页的修改'})
  const latest=btn(p,'草稿已更新，载入最新版本')
  await latest.waitFor()
  assert.match(await text.inputValue(),/暂不发出/)
  assert.ok(await btn(p,'复核并保存').isDisabled())
  await latest.click()
  assert.equal(await text.inputValue(),'另一标签页的修改')
  await text.fill('二号线输送机规格已在本地复核，暂不发出。')
  await btn(p,'复核并保存').click()
  await p.locator('.hero-meta').filter({hasText:'已复核'}).waitFor()
  await p.reload()
  await p.locator('.hero-meta').filter({hasText:'已复核'}).waitFor()
  assert.equal((await api('sales')).draft.version,3)
  step('并发编辑保留未保存正文，旧版本不可写，载入新版后可复核并刷新')
  await move(p,'memory')
  await btn(p,'问管家').click();await btn(p,'帮我接着昨天那件事。').click()
  await p.locator('.ask-conversation p').filter({hasText:/核实/}).waitFor()
  await btn(p,'关闭').click()
  await p.getByRole('switch',{name:'共享进度摘要'}).click()
  await p.locator('[role=switch][aria-checked=false]').waitFor()
  await btn(p,'问管家').click();await btn(p,'帮我接着昨天那件事。').click()
  await p.locator('.ask-conversation p').filter({hasText:/没有可提供/}).waitFor()
  await btn(p,'关闭').click()
  assert.equal((await api('sales')).draft.version,3)
  step('关闭个人管家共享后立即遮蔽摘要，销售原稿与预约独立')
  await p.getByRole('switch',{name:'共享进度摘要'}).click()
  await p.locator('[role=switch][aria-checked=true]').waitFor()
  await api('demo/actor',{actor:'lin'})
  await p.getByRole('button',{name:/当前身份 林岚/}).waitFor()
  await btn(p,'问管家').click()
  const repeat=btn(p,'帮我接着昨天那件事。')
  await repeat.click()
  await p.locator('.ask-conversation p').filter({hasText:/核实/}).waitFor()
  const mem=await api('flows/memory')
  await api('flows/memory/command',{rev:mem.rev,cmd:{op:'share',value:false}})
  await p.locator('.ask-conversation p').filter({hasText:/没有可提供/}).waitFor({timeout:4500})
  assert.equal(await p.locator('[role=switch]').getAttribute('aria-checked'),'false')
  const refreshed=p.waitForResponse(r=>r.url().endsWith('/v1/progress')&&r.status()===200,{timeout:4000})
  await repeat.click();await refreshed
  await btn(p,'关闭').click()
  await api('demo/actor',{actor:'director'})
  await p.getByRole('button',{name:/当前身份 演示员/}).waitFor()
  step('经办人跨标签页撤回共享后，已打开的进度问答同步收回，重复提问重新取数')
  const pages=['sales','pricing','meeting','oa','bid','supply','policy','discovery','market','memory','evaluation']
  for(const route of pages){
    await p.setViewportSize({width:1440,height:960})
    await move(p,route)
    if(route!=='sales')await shot(p,'desktop-'+route)
    for(const width of [1440,1024,760,390,320]){
      await p.setViewportSize({width,height:width>800?960:840})
      await p.evaluate(()=>new Promise(res=>requestAnimationFrame(()=>requestAnimationFrame(res))))
      const test=await p.evaluate(()=>{
        const el=document.documentElement
        const bad=Array.from(document.querySelectorAll('main button,main input,main h1')).filter(e=>{
          const r=e.getBoundingClientRect()
          return r.width && (r.right>el.clientWidth+2 || r.left<-2) && !e.closest('table,[role="table"]')
        }).map(e=>e.textContent.slice(0,28))
        return {width:el.clientWidth,scroll:el.scrollWidth,bad:bad.slice(0,6)}
      })
      layout.push({route,...test})
      if(width===390)await shot(p,'mobile-'+route)
      if(test.scroll-test.width>1)errors.push('页面超宽 '+JSON.stringify({route,...test}))
    }
    console.log('  '+route+'  '+layout.slice(-5).map(x=>x.width+'/'+x.scroll+(x.bad.length?'('+x.bad.join('|')+')':'')).join(' '))
  }
  await p.setViewportSize({width:390,height:840})
  await btn(p,'展开导航').click()
  await p.getByRole('link',{name:'客户跟进'}).click()
  await btn(p,'查看邮件草稿').waitFor()
  await btn(p,'查看邮件草稿').click()
  assert.ok((await p.getByRole('dialog').boundingBox()).width<=390)
  await btn(p,'关闭').click()
  step('11 页 × 5 档宽度，含手机导航和草稿弹窗')
  await p.setViewportSize({width:1366,height:820})
  await btn(p,'切换样例').click()
  await p.getByRole('button',{name:/自定义资料/}).click()
  await nxSelectOption(p.getByRole('combobox',{name:/询价品名/}),'起重机')
  await nxSelectOption(p.getByRole('combobox',{name:/物料编码/}),'crane')
  await btn(p,'开始演示').click()
  await p.getByText('等待历史询价',{exact:true}).waitFor()
  await btn(p,'推进至周二 09:00').click()
  await btn(p,'查看邮件草稿').waitFor()
  const memo=await p.locator('.sales .memo-body b').innerText()
  await btn(p,'查看邮件草稿').click()
  const subject=await p.locator('.draft-edit span').innerText()
  const draft=await p.getByRole('textbox',{name:'草稿正文'}).inputValue()
  assert.match(draft,/二号线起重机/)
  assert.match(subject,/二号线起重机/)
  assert.match(memo,/起重机/)
  assert.doesNotMatch([memo,subject,draft].join('\n'),/输送机/)
  await shot(p,'04-custom-draft')
  await btn(p,'关闭').click()
  step('切换项目物料后，跟进建议、邮件主题和草稿正文使用同一份已核实的询价')
  await move(p,'evaluation')
  const assessment=(await api('flows/evaluation')).data
  for(const [mode,label,suffix] of [['measured','本机直答',''],['thinking','本机推理','-thinking']]){
    if(!(mode==='measured'?assessment.hasMeasured:assessment.hasThinking))continue
    const archive=JSON.parse(await readFile(join(root,'docs/evidence/qwen3-4b'+suffix+'.json'),'utf8'))
    const report=JSON.parse(await readFile(join(root,'docs/evidence/qwen3-4b'+suffix+'-score.json'),'utf8'))
    await btn(p,label).click()
    await p.locator('.ev-hint').filter({hasText:mode==='thinking'?'启用推理':'关闭推理'}).waitFor()
    const verified=(await api('flows/evaluation')).data
    assert.equal(verified.selected,mode)
    assert.deepEqual(verified.packet,archive)
    assert.deepEqual(verified.report,report)
    const opened=p.waitForEvent('download')
    await btn(p,'导出原答卷').click()
    assert.deepEqual(JSON.parse(await readFile(await (await opened).path(),'utf8')),archive)
    step(label+'历史原答卷和逐题分数与已归档 JSON 一致，导出无损')
  }
  await btn(p,'改错五题').click()
  await p.locator('.ev-count b').filter({hasText:/^3$/}).waitFor()
  await btn(p,'标准答卷').click()
  await p.locator('.ev-count b').filter({hasText:/^8$/}).waitFor()
  await p.locator('input[type=file]').setInputFiles({name:'questions.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(assessment.questions))})
  await p.locator('[role=alert]').filter({hasText:/导出原答卷/}).waitFor()
  assert.equal((await api('flows/evaluation')).data.hasImported,false)
  await btn(p,'容量试算').click()
  for(const value of [100,65,0,20]){
    await p.locator('#ev-active').focus()
    await p.keyboard.press('Home')
    for(let count=0;count<value/5;count++)await p.keyboard.press('ArrowRight')
    const popup=ctx.waitForEvent('page')
    await p.getByRole('link',{name:/打开离线成本表/}).click()
    const sheet=await popup
    await sheet.waitForLoadState('load')
    assert.equal(await sheet.locator('#active').inputValue(),String(value))
    await sheet.close()
  }
  step('合成评分器、错误文件提示、四档容量参数跨页面传递')
  await btn(p,'试用演算').click()
  await p.locator('.trial-group').first().waitFor()
  assert.deepEqual(await p.locator('.trial-group strong').allTextContents(),['20%','10%','5%'])
  await p.getByRole('slider',{name:'销售和财务都有管家按期办结数'}).press('End')
  assert.match(await p.locator('.trial-read').first().innerText(),/少漏 2 单/)
  await p.locator('.ev-trial summary').click()
  await p.getByRole('textbox',{name:'全人工办结用时'}).fill('28，1，7，8')
  assert.match(await p.locator('.ev-trial details').innerText(),/中位数 7.5 分钟 · 4 单/)
  await btn(p,'关闭首次回查').click()
  assert.match(await p.locator('.trial-metric').innerText(),/40%/)
  assert.match(await p.locator('.trial-time + p').innerText(),/错过窗口/)
  await p.getByRole('slider',{name:'送达时刻'}).press('Home')
  assert.match(await p.locator('.trial-time + p').innerText(),/及时送达/)
  assert.match(await p.locator('.trial-quality').innerText(),/每百条有 6 条/)
  await p.getByRole('checkbox',{name:/重复提交/}).check()
  assert.match(await p.locator('.ev-trial .ev-error').innerText(),/未通过.*重复提交/)
  await btn(p,'恢复原稿示例').click()
  assert.equal(await p.locator('.ev-trial .ev-error').count(),0)
  assert.deepEqual(await p.locator('.trial-group strong').allTextContents(),['20%','10%','5%'])
  await btn(p,'关闭首次回查').click()
  await p.getByRole('checkbox',{name:/错报中标/}).check()
  await btn(p,'重置场景').click()
  await p.getByRole('dialog').getByRole('button',{name:'重置场景'}).click()
  await p.locator('.ev-rows').waitFor()
  await btn(p,'试用演算').click()
  assert.match(await p.locator('.trial-metric').innerText(),/10%/)
  assert.equal(await p.locator('.ev-trial .ev-error').count(),0)
  for(const w of [1440,1024,760,390,320]){
    await p.setViewportSize({width:w,height:910})
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'演算页过宽 '+w)
  }
  await p.setViewportSize({width:1366,height:820})
  step('J7a 三组漏办率、首次回查、样本中位数、违规、重置及 E4 机会窗口')
  await p.goto(base+'/Nexus-Cost.html')
  const values=()=>p.locator('input[type=number]').evaluateAll(a=>a.map(x=>x.value))
  const preset=await values()
  assert.ok(preset.length>3)
  await btn(p,'小组试点').click()
  assert.notDeepEqual(await values(),preset)
  await btn(p,'恢复默认').click()
  assert.deepEqual(await values(),preset)
  step('原始成本页切换示例、重算、恢复')
  await ctx.close()
  assert.deepEqual(errors,[])
  results.ok=true
  step('浏览器无脚本异常，无站外请求')
}finally{
  await browser?.close()
  try{await call('--stop');stopped=!existsSync(join(db,'pgdata/postmaster.pid'))}catch(e){console.error(e.message)}
  await writeFile(join(out,'report.json'),JSON.stringify({...results,done,errors,layout,stopped},null,2)+'\n')
  if(stopped&&dirname(db)===scratch&&basename(db).startsWith('浏览器 复测-'))await rm(db,{recursive:true,force:true})
  assert.equal(stopped,true,'未确认测试实例已关闭')
}
