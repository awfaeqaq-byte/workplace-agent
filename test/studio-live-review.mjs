// A real PostgreSQL, authenticated browser, and an isolated loopback protocol peer.
// No desktop credential, network provider, microphone or business data.
import assert from 'node:assert/strict'
import {withTestWorkbench} from './meeting-server.mjs'
import {launchPeer} from './studio-servers.mjs'
import {productionSample} from '../src/workspace-samples.ts'

for(const key of Object.keys(process.env))if(key.startsWith('NEXUS_')&&key!=='NEXUS_UI_DIR')delete process.env[key]
const peer=await launchPeer()
peer.setMode('evidence')
process.env.NEXUS_INTEGRATIONS=peer.path
try{await withTestWorkbench(async({p,ctx,session,root,api,btn,settled,browser,clip})=>{
  const writes=[]
  p.on('request',r=>{
    if(r.method()==='POST'&&r.url()===root+'/v1/studio')writes.push(r.postDataJSON())
  })
  const input={query:'',urls:[],everyMinutes:1440,...productionSample}
  const id=(await api('live',{op:'create',input,key:crypto.randomUUID()})).createdId
  const first=await settled(j=>j.id===id)
  const path='studio/report?id='+id+'&rev='+first.rev
  const preview=await api(path)
  const result=first.runs[0]
  assert.equal(preview.version,id+'@'+first.rev)
  assert.equal(preview.at,result.at)
  for(const fact of [result.summary,...result.findings,...result.warnings])assert.ok(preview.excerpt.includes(fact))
  assert.match(preview.excerpt,/净投入 76000 元/)
  assert.match(preview.excerpt,/月净节省 7800 元/)
  assert.match(preview.excerpt,/少支出 17600 元/)
  assert.match(preview.excerpt,/不含维修方案/)
  assert.match(preview.excerpt,/静态回本约 9.74 个月/)
  assert.deepEqual(Object.keys(preview).sort(),['at','excerpt','version'])
  assert.ok(!JSON.stringify(preview).includes('安装调试费(元),切换停机损失'))
  await api(path,undefined,409,ctx,session.rev+1)
  await api(path+'&bad=1',undefined,422)
  await api(path.replace('rev='+first.rev,'rev=0'),undefined,422)
  await api(path.replace(id,'not-an-id'),undefined,422)
  const other=await browser.newContext()
  const foreign=await (await other.request.get(root+'/v1/session')).json()
  await api(path,undefined,409,other,foreign.rev)
  await other.close()
  const response=await ctx.request.get(root+'/v1/'+path,{headers:{'x-session-revision':String(session.rev)}})
  assert.equal(response.headers()['cache-control'],'no-store')
  const ask=btn('追问这轮结果')
  const source=p.getByLabel('选择一份完成的调查')
  const engine=p.getByLabel('使用的引擎',{exact:true})
  const action=btn('交给管家')
  const target=p.locator('.st-goal')
  const review=p.locator('.st-new .st-report-selection')
  const prior='周一核查 A 仓存量'
  const priorText='仅用于先前的委托'
  await p.goto(root+'/#/studio')
  await target.fill(prior)
  await p.getByLabel('本次资料',{exact:true}).fill(priorText)
  await p.goto(root+'/#/live?job='+id)
  await ask.click()
  await review.locator('blockquote').waitFor({state:'attached'})
  assert.equal(await source.inputValue(),preview.version)
  assert.ok(await target.evaluate(e=>e.scrollHeight<=e.clientHeight+1))
  assert.equal(await review.locator('blockquote').textContent(),preview.excerpt)
  assert.equal(await p.getByLabel('执行方式').inputValue(),'summarize')
  assert.match(await target.inputValue(),/维修|换新|购置/)
  assert.equal(await engine.inputValue(),'')
  assert.equal(p.url(),root+'/#/studio')
  assert.equal(await action.isDisabled(),true)
  assert.equal(peer.prompts.length,0)
  assert.deepEqual(writes,[])
  await btn('恢复上份草稿').click()
  assert.equal(await target.inputValue(),prior)
  assert.equal(await p.getByLabel('本次资料',{exact:true}).inputValue(),priorText)
  await p.goto(root+'/#/live?job='+id)
  await ask.click()
  await engine.selectOption('lab')
  await review.locator('summary').click()
  for(const width of [320,390,768,1360]){
    await p.setViewportSize({width,height:width<700?800:940})
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
    if(width===390||width===1360)await clip('studio-live-review-'+width,p.locator('.st-new'))
  }
  await action.click()
  const consent=p.getByRole('dialog',{name:'核对本次数据流向'})
  await consent.waitFor()
  assert.ok((await consent.locator('pre').last().textContent()).includes(preview.excerpt))
  assert.equal(peer.prompts.length,0)
  assert.deepEqual(writes,[])
  await btn('仅本次允许').click()
  const cite=btn('核对依据 · 本次资料').first()
  await cite.waitFor()
  assert.equal(peer.prompts.length,1)
  const prompt=JSON.parse(peer.prompts[0].messages.at(-1).content)
  assert.equal(prompt.source,'[D] '+preview.excerpt)
  assert.equal(writes.length,1)
  assert.deepEqual(writes[0].input.source,{kind:'job',id,rev:first.rev})
  assert.doesNotMatch(JSON.stringify(writes),/仅用于先前的委托|安装调试费\(元\),切换停机损失/)
  assert.equal(writes[0].input.public,undefined)
  await cite.click()
  const verified=p.getByRole('dialog').locator('blockquote')
  await verified.waitFor()
  assert.equal(await verified.textContent(),preview.excerpt)
  await p.keyboard.press('Escape')
  // A second open tab now completes a new check. An old draft cannot
  // silently switch the source under the user's confirmation.
  await p.goto(root+'/#/live?job='+id)
  await ask.click()
  await review.locator('blockquote').waitFor({state:'attached'})
  await target.fill('这轮数据能否证明应该换新？')
  await engine.selectOption('lab')
  await api('live',{op:'run',id,rev:first.rev})
  await settled(j=>j.id===id&&j.rev>first.rev)
  await api(path,undefined,409)
  await p.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')))
  await review.getByText(/已变化|已更新/).waitFor()
  assert.equal(await review.locator('blockquote').count(),0)
  assert.equal(await source.inputValue(),'')
  assert.equal(await target.inputValue(),'这轮数据能否证明应该换新？')
  assert.equal(await action.isDisabled(),true)
  assert.equal(peer.prompts.length,1)
  assert.equal(writes.length,1)
  console.log('PASS · scoped investigation → excerpt → explicit confirmation → review → original evidence, stale versions and drafts')
})}finally{await peer.close()}
