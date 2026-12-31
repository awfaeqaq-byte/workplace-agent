// Synthetic primary sheets only. No user workspace, live vendor, search or model.
import {withTestWorkbench} from './meeting-server.mjs'
import assert from 'node:assert/strict'
for(const f of Object.keys(process.env))if(f.startsWith('NEXUS_')&&f!=='NEXUS_UI_DIR')delete process.env[f]

const goal='复查点胶机更新成本及运行情况，判断是否值得换新'
const heading='生产线,机台,新机报价(万元),旧机残值(元),安装调试费(元),切换停机损失(元),月停机损失(元),月维护费(元),新机月停机损失(元),新机月维护费(元),报价有效至,报价状态'
const item='西线,封装点胶机 GX-02,7.2,24000,8000,4000,6800,2200,1600,900,2099-03-17,有效'
const sheet=rec=>heading+'\n'+rec
await withTestWorkbench(async({p,root,btn,api,settled,clip})=>{
  await p.setViewportSize({width:1350,height:1450})
  await p.goto(root+'/#/live')
  await p.locator('#lv-goal').fill(goal)
  await p.locator('#lv-notes').fill(sheet(item))
  await btn('开始调查').click()
  const j=await settled(job=>job.goal===goal&&job.runs.length===1)
  const econ=job=>job.runs[0].discovery.economics
  assert.equal(econ(j).annualDifference,18000)
  assert.equal(j.runs[0].evidence.length,1)
  assert.equal(j.runs[0].model,undefined)
  const panel=p.locator('.live-results .nx-find').first()
  const quote=panel.getByRole('region',{name:'报价核对',exact:true})
  const cost=panel.locator('.nx-find-cost')
  const openReport=async()=>{if(await panel.locator('.nx-find-report').getAttribute('open')===null)await panel.locator('.nx-find-report>summary').click()}
  await openReport()
  await quote.getByText('试算依据').waitFor()
  assert.match(await quote.innerText(),/72,000元[\s\S]*资料 \[1\] · 第 1 条[\s\S]*2099-03-17/)
  assert.match(await panel.innerText(),/18,000元/)
  assert.equal(await panel.locator('.sc-outcome').count(),1)
  await clip('production-quote-current',panel)
  const change=async (text,n)=>{
    await btn('编辑资料').click()
    await p.locator('#lv-notes').fill(sheet(text))
    await btn('保存并重新调查').click()
    const job=await settled(job=>job.id===j.id&&job.runs.length===n)
    await p.locator('.live-history').getByText('最近 '+n+' 轮').waitFor()
    await openReport()
    return job
  }
  const revoked=await change(item.replace(',有效',',已撤销'),2)
  assert.equal(econ(revoked).mode,'partial')
  assert.equal(econ(revoked).paybackMonths,undefined)
  await quote.getByText('未采用').waitFor()
  assert.match(await quote.innerText(),/撤销/)
  assert.equal(await panel.locator('.sc-outcome').count(),0)
  await p.setViewportSize({width:320,height:810})
  await clip('production-quote-withdrawn-mobile',panel)
  assert.doesNotMatch(await panel.innerText(),/18,000元|个月回本/)
  await p.reload()
  await openReport()
  await quote.getByText('未采用').waitFor()
  assert.match(await cost.innerText(),/暂停计算/)
  const reappeared=await change(item,3)
  assert.match(econ(reappeared).quoteIssue,/此前报价/)
  const adjusted=await change(item.replace('7.2','15.6'),4)
  assert.equal(econ(adjusted).annualDifference,-66000)
  await quote.getByText('试算依据').waitFor()
  await clip('production-quote-revised-mobile',cost)
  const conflict=await change(item+'\n'+item.replace('7.2','15.6'),5)
  assert.equal(econ(conflict).mode,'partial')
  assert.match(econ(conflict).quoteIssue,/多个报价|日期/)
  await cost.getByText(/暂停计算/).waitFor()
  assert.equal(await quote.getByText('待核对').count(),2)
  assert.match(await quote.innerText(),/72,000元[\s\S]*第 1 条[\s\S]*156,000元[\s\S]*第 2 条/)
  assert.equal(await panel.locator('.sc-outcome').count(),0)
  await clip('production-quote-conflict-mobile',panel)
  assert.equal((await api('live/handoffs')).tickets.length,0)
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1))
  console.log('PASS 设备报价浏览器回放 · 18,000 元→撤销→原价重现仍拦截→新价 −66,000 元→同机报价冲突，未外发。')
})
