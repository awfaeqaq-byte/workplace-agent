// The workbench runs against a disposable database and a fixture executable.
// Intercept every registration, so neither a scheduler nor an internet request
// can start even if the page submits a broader grant than intended.
import assert from 'node:assert/strict'
import {withTestWorkbench} from './meeting-server.mjs'

await withTestWorkbench(async({p,btn,pairHome,root,api,clip})=>{
  const writes=[]
  await p.route(root+'/v1/live',route=>{
    if(route.request().method()!=='POST')return route.continue()
    writes.push(route.request().postDataJSON().input)
    return route.fulfill({status:422,json:{message:'仅检查表单，未登记 '+writes.length}})
  })
  const create=async label=>{
    const count=writes.length+1
    await btn(label).click()
    await p.getByText('仅检查表单，未登记 '+count,{exact:true}).waitFor()
    assert.equal(writes.length,count)
    return writes.at(-1)
  }
  await pairHome()
  await btn('主动调查').click()
  const home=p.locator('.hw-thread')
  const goal=home.getByLabel('跟进目标')
  const offer=p.getByLabel('建议的公开查证范围')
  const name='请每天核对保密产线 NX-482 机械臂的最新报价'
  await goal.waitFor()
  assert.equal(await home.locator('.lws-examples,.lv-methods').count(),0)
  const methods=home.getByRole('button',{name:/专项核验/})
  await methods.click()
  const policy=home.getByRole('checkbox',{name:/逐条核对政策/})
  await policy.check()
  await home.getByLabel('需要核查的业务范围').waitFor()
  assert.equal(await methods.count(),0)
  await policy.uncheck()
  await methods.click()
  await goal.fill(name)
  await btn('使用机械臂样例').click()
  await home.getByRole('button',{name:'工作区文件'}).waitFor()
  assert.equal(await home.locator('.lv-methods').count(),0)
  await offer.waitFor()
  assert.match(await offer.innerText(),/机械臂 新机报价/)
  assert.match(await offer.innerText(),/必应/)
  assert.match(await offer.innerText(),/每轮最多 8 次请求/)
  await btn('每周').click()
  assert.match(await offer.innerText(),/随后每周复查/)
  assert.doesNotMatch(await offer.innerText(),/保密产线|NX-482|A01/)
  assert.deepEqual(writes,[])
  await clip('home-research-offer',offer)
  for(const width of [1360,950,390,320]){
    await p.setViewportSize({width,height:820})
    await p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
    assert.deepEqual(await p.locator('html,.hm-content,.hw-thread,.lv-schedule,.lv-source').evaluateAll(elements=>
      elements.filter(node=>node.scrollWidth>node.clientWidth+1).map(node=>[node.className,node.scrollWidth,node.clientWidth])),[])
  }
  const local=await create('确认开始跟进')
  assert.ok(local.notes.includes('A01'))
  assert.equal(local.research,undefined)
  assert.equal(local.query,'')
  assert.deepEqual(local.urls,[])
  const grant={confirmed:true,subject:'机械臂',topic:'equipment',budget:8,provider:'bing',domains:[]}
  const online=await create('联网查证并开始')
  assert.deepEqual(online,{...local,research:grant})
  console.log('✓ 主页支持文件和专项核验。普通提交仅核对样例，联网按钮单独确认词表和请求上限。')
  await home.getByLabel('公开搜索词').fill('公开测试词')
  await offer.waitFor({state:'detached'})
  await home.getByLabel('公开搜索词').clear()
  await goal.fill('只查本地机械臂最新报价，不联网')
  assert.equal(await offer.count(),0)
  await goal.fill('每天跟进未公开项目的新材料最新报价')
  const subject=offer.getByLabel('可公开的主题')
  assert.equal(await subject.inputValue(),'')
  await btn('联网查证并开始').click()
  await p.getByText(/请填写至少两个字的公开主题/).waitFor()
  assert.equal(writes.length,2)
  await subject.fill('工程塑料')
  const custom=await create('联网查证并开始')
  assert.deepEqual(custom.research,{...grant,topic:'public',subject:'工程塑料'})
  await p.goto(root+'/#/live')
  await p.locator('#lv-goal').fill(name)
  assert.equal(await p.locator('#lv-notes').inputValue(),'')
  assert.deepEqual((await create('联网查证并开始')).research,grant)
  assert.deepEqual((await api('live')).jobs,[])
  console.log('✓ 已填搜索词或要求只在本地时不再建议。未知主题不复制原话。侧栏同一授权生效，草稿互相独立。')
},{codex:true})
