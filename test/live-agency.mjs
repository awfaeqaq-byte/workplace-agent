// Run against an existing local server using an empty browser context.
// Synthetic measurements only. No public search, external action or microphone.
import assert from 'node:assert/strict'
import {chromium} from 'playwright'
import {mkdir} from 'node:fs/promises'
import {setTimeout as wait} from 'node:timers/promises'
import {nxSelectOption} from './nexus-select.mjs'


const port=Number(process.env.NEXUS_PORT||4321)
assert.ok(Number.isInteger(port)&&port>=1024&&port<=65535)
const base='http://127.0.0.1:'+port
const out='.local/agency-check'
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
  await p.goto(base+'/#/live')
  await click('试试不设阈值的产线调查')
  assert.doesNotMatch(await p.locator('#lv-goal').inputValue(),/\d/)
  await click('开始调查')
  const j=await settled(j=>j.book?.checks===1)
  const discovered=j.runs[0].discovery
  assert.equal(discovered.economics.netInvestment,76000)
  assert.equal(discovered.economics.monthlySavings,7800)
  assert.equal(discovered.priority,'urgent')
  await p.locator('.nx-find').waitFor()
  await p.locator('.nx-find-report>summary').click()
  const output=await p.locator('.nx-find').innerText()
  assert.match(output,/9.74 个月/)
  assert.match(output,/76,000元/)
  const trial=p.getByRole('region',{name:'换新情景试算'})
  await p.getByText('调整假设，比较换新成本').click()
  const result=()=>trial.getByRole('status').innerText()
  const months=n=>trial.getByRole('button',{name:n+' 个月',exact:true}).click()
  const savings=trial.getByLabel('试算月净节省'),investment=trial.getByLabel('试算净投入')
  const writes=[]
  const observe=r=>{if(r.method()!=='GET')writes.push(r.method())}
  p.on('request',observe)
  assert.match(await result(),/少支出 17,600元/)
  await months(6)
  assert.match(await result(),/多支出 29,200元/)
  await months(24)
  assert.match(await result(),/少支出 111,200元/)
  await months(12)
  await savings.fill('4000')
  assert.match(await result(),/多支出 28,000元/)
  assert.match(await result(),/19 个月/)
  assert.match(await trial.getByRole('img').getAttribute('aria-label'),/原报告假设，期末少支出 17,600元/)
  await trial.getByRole('slider',{name:'调整净投入'}).press('ArrowRight')
  assert.notEqual(await investment.inputValue(),'76000')
  await savings.fill('')
  await trial.getByRole('alert').waitFor()
  assert.equal(await trial.getByRole('img').count(),0)
  await trial.getByRole('button',{name:'恢复原值'}).click()
  assert.equal(await investment.inputValue(),'76000')
  assert.equal(await savings.inputValue(),'7800')
  assert.match(await result(),/少支出 17,600元/)
  p.removeListener('request',observe)
  assert.deepEqual(writes,[],'本地试算不应该向服务器提交操作')
  assert.deepEqual((await state())[0].runs[0].discovery.economics,discovered.economics)
  await button('开始跟进').waitFor()
  await screen('discovery')
  for(const width of [320,390,768,1440]){
    await p.setViewportSize({width,height:1050})
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'窄屏溢出 '+width)
  }
  await click('开始跟进')
  await click('确认复查时间')
  await button('记录完成结果').waitFor()
  await click('立即复查')
  const repeat=await settled(job=>job.book?.checks===2)
  assert.equal(repeat.book.cases.length,1)
  assert.equal(repeat.book.cases[0].state,'tracking')
  assert.equal(repeat.runs[0].attention,undefined)
  await p.locator('.live-summary').filter({hasText:'复查资料无变化'}).waitFor()
  await p.getByText('请其他岗位协助',{exact:true}).click()
  await p.getByRole('link',{name:/请其他岗位核查/}).click()
  const compose=p.getByRole('region',{name:'发起核查',exact:true})
  const selected=compose.getByLabel('关联我的职责')
  await selected.locator('option',{hasText:j.goal}).waitFor({state:'attached'})
  assert.equal(await selected.getAttribute('data-value'),j.id)
  await nxSelectOption(compose.getByLabel('接收岗位'),'buyer')
  const prompts=compose.getByRole('group',{name:'核查问题建议'})
  await prompts.getByRole('button').filter({hasText:/新机.*报价/}).first().click()
  const question=await compose.getByPlaceholder('只写核查目的和必需的业务信息。').inputValue()
  assert.match(question,/报价/)
  assert.doesNotMatch(question,/A01|89,?000|93%/)
  await screen('handoff')
  await p.goto(base+'/#/live?job='+j.id)
  await button('记录完成结果').waitFor()
  await p.getByText('办理与核查',{exact:true}).click()
  const downloading=p.waitForEvent('download')
  await click('查看核查单')
  assert.equal(await (await downloading).failure(),null)
  await click('记录完成结果')
  await p.getByPlaceholder('填入回执编号和核对结果').fill('维修单 WH-021 已复核')
  await click('确认完成')
  const done=await settled(job=>job.book?.cases[0].state==='closed')
  assert.match(done.book.cases[0].receipt,/WH-021/)
  await p.getByText('职责记录与核查口径',{exact:true}).click()
  await p.getByText('固定核查口径',{exact:true}).click()
  await p.getByPlaceholder('例如，停机时长超过 25 分钟').fill('停机分钟超过 25 分钟')
  await click('保存口径')
  const updated=await settled(job=>job.book?.checks===3)
  assert.notEqual(updated.runs[0].tool.version,j.runs[0].tool.version)
  assert.equal(updated.book.pinned,'停机分钟超过 25 分钟')
  assert.equal(updated.approved,undefined)
  await p.reload()
  await p.getByText(/已处理 1 项/).click()
  await p.getByText(/本人登记.*WH-021/).waitFor()
  await screen('receipt')
  console.log('已验证无阈值发现、成本试算、同一事项去重、跨岗关联、导出、凭证办结和固定口径后重新试跑。')
  assert.deepEqual(errors,[])
} catch(e){
  await screen('error').catch(()=>{})
  console.error((await p.locator('body').innerText()).slice(-600))
  throw e
} finally{
  try{
    if(rev)for(const job of await state())await state({op:'delete',id:job.id,rev:job.rev})
  }finally{await browser.close()}
}
