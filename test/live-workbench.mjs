// Run against an existing local server using an empty browser context.
// The optional external read is disabled by default.
import assert from 'node:assert/strict'
import {openChatMenu} from './chat-menu.mjs'
import {chromium} from 'playwright'
import {mkdir} from 'node:fs/promises'
import {setTimeout as wait} from 'node:timers/promises'

const port=Number(process.env.NEXUS_PORT||4321)
assert.ok(Number.isInteger(port)&&port>=1024&&port<=65535)
const base='http://127.0.0.1:'+port
const out='.local/live-check'
await mkdir(out,{recursive:true})
const browser=await chromium.launch({channel:'chrome'}).catch(()=>chromium.launch())
const ctx=await browser.newContext({locale:'zh-CN',viewport:{width:1440,height:1050}})
const p=await ctx.newPage()
const errors=[]
p.on('pageerror',e=>errors.push(e.message))
const button=name=>p.getByRole('button',{name,exact:true})
const click=async name=>button(name).click({timeout:25000})
const screen=async name=>{
  await p.evaluate(()=>window.scrollTo(0,0))
  await p.screenshot({path:out+'/'+name+'.png',fullPage:true,animations:'disabled'})
}
let rev
async function state(command){
  const opts={headers:{'x-session-revision':String(rev)}}
  const r=command?await ctx.request.post(base+'/v1/live',{...opts,data:command}):await ctx.request.get(base+'/v1/live',opts)
  assert.equal(r.status(),200,await r.text())
  return (await r.json()).jobs
}
async function settled(predicate,timeout=90000){
  const end=Date.now()+timeout
  while(Date.now()<end){
    const jobs=await state()
    if(jobs[0]?.status==='failed')throw Error(jobs[0].error)
    if(jobs[0]?.status==='active'&&predicate(jobs[0]))return jobs[0]
    await wait(400)
  }
  throw Error('未等到任务完成。')
}
try{
  const s=await ctx.request.get(base+'/v1/session')
  rev=(await s.json()).rev
  assert.deepEqual(await state(),[])
  await p.goto(base+'/#/assistant')
  await p.getByLabel('给管家发消息').fill('请每天关注 https://example.org/ 的更新')
  await openChatMenu(p)
  await click('转为长期职责')
  await p.locator('#lv-goal').waitFor()
  assert.equal(await p.locator('#lv-minutes').inputValue(),'1440')
  assert.equal(await p.locator('#lv-urls').inputValue(),'https://example.org/')
  assert.equal(await p.locator('#lv-query').inputValue(),'')
  assert.deepEqual(await state(),[])
  await p.reload()
  await click('填入示例资料')
  await click('开始调查')
  const initial=await settled(j=>j.runs.length===1)
  assert.match(initial.runs[0].summary,/2 项达到关注/)
  await button('批准并复算').waitFor()
  await p.locator('.live-badge').waitFor()
  await screen('first')
  console.log('首轮',initial.runs[0].summary,initial.runs[0].model||'本地规则')
  await click('已读')
  await click('批准并复算')
  assert.equal(await button('确认批准').count(),0)
  const approved=await settled(j=>j.runs[0].reused)
  assert.equal(approved.approved,initial.runs[0].tool.version)
  await button('导出工具').waitFor()
  assert.equal(await p.locator('.live-alerts').count(),0)
  const download=p.waitForEvent('download')
  await click('导出工具')
  const tool=await download
  assert.equal(await tool.failure(),null)
  await click('编辑资料')
  const data=p.locator('#lv-notes')
  await data.fill(initial.notes+'\n2026-12-07,A01,98.9%,8分钟')
  await click('保存并重新调查')
  const now=await settled(j=>j.runs.length===3)
  assert.equal(now.runs[0].reused,true)
  assert.match(now.runs[0].summary,/撤回/)
  await p.locator('.live-summary').filter({hasText:'撤回'}).waitFor()
  await screen('recovery')
  console.log('复算',now.runs[0].summary)
  for(const width of [320,390,768,1440]){
    await p.setViewportSize({width,height:960})
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'窄屏溢出 '+width)
  }
  await click('已读')
  const reviewAt=new Date(Date.now()+6500).toISOString()
  await state({op:'update',id:now.id,rev:now.rev,input:{goal:now.goal,notes:now.notes,everyMinutes:60,urls:[],query:'',reviewAt}})
  await p.goto('about:blank')
  const due=await settled(j=>j.reviewedAt===reviewAt)
  assert.equal(due.runs[0].changes.length,0)
  assert.match(due.runs[0].summary,/已到约定/)
  console.log('网页已离开，真实时钟到期',due.runs[0].summary)
  if(process.env.NEXUS_LIVE_WEB==='1'){
    await state({op:'create',input:{goal:'持续跟进工业生产和工业增加值变化，查找解读原文',notes:'',urls:['https://www.stats.gov.cn/'],query:'',everyMinutes:1440}})
    const web=await settled(j=>j.id!==now.id)
    console.log('官网证据',web.runs[0].evidence.map(e=>e.title),web.runs[0].warnings)
    assert.ok(web.runs[0].evidence.some(e=>e.parent))
    await p.goto(base+'/#/live')
    await p.locator('.live-source').first().waitFor()
    await screen('public')
    await p.goto(base+'/#/desk')
    await click('填入 Python 官网')
    await click('开始核阅')
    await p.getByText(/原文摘录|网页摘要|已读取网页/).first().waitFor({timeout:85000})
    await button('开始核阅').waitFor({timeout:60000})
    await screen('desk')
    console.log('浏览器核阅', (await p.locator('body').innerText()).slice(-540))
  }
  assert.deepEqual(errors,[])
} catch(e){
  await screen('error').catch(()=>{})
  console.error((await p.locator('body').innerText()).slice(-440))
  throw e
} finally{
  try{
    if(rev)for(const job of await state())await state({op:'delete',id:job.id,rev:job.rev})
  }finally{await browser.close()}
}
