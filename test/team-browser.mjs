// npm run build && node test/team-browser.mjs
// Synthetic browser contexts only. Neither credentials nor screenshots are persisted.
import assert from 'node:assert/strict'
import {mkdtempDisposable,access} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {chromium} from 'playwright'
import {nxSelectOption} from './nexus-select.mjs'


await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-team-browser-'))
process.env.NEXUS_DATA_DIR=dir.path
process.env.NEXUS_UI_DIR??='dist'
process.env.NEXUS_DISABLE_LOCAL_MODEL='1'
process.env.NEXUS_LIVE_MODEL='0'
delete process.env.NEXUS_INTEGRATIONS
delete process.env.NEXUS_BRIDGE_CONFIG
delete process.env.NEXUS_LOCAL_EVAL
delete process.env.NEXUS_LOCAL_REVIEW
delete process.env.NEXUS_PUBLIC_ORIGIN
await access(join(process.env.NEXUS_UI_DIR,'index.html'))
const {openCluster,localRoot}=await import('../server/postgres.ts')
const {initSchema}=await import('../server/store.ts')
const {createApi}=await import('../server/api.ts')
assert.equal(localRoot,dir.path)
const db=await openCluster()
assert.equal(db.reused,false)
let app,browser
try{
  await initSchema(db.pool)
  app=await createApi(db.pool,0)
  const base=await app.listen({host:'127.0.0.1',port:0})
  browser=await chromium.launch({channel:'chrome'}).catch(()=>chromium.launch())
  const errors=[],external=[]
  async function device(width){
    const ctx=await browser.newContext({permissions:[],serviceWorkers:'block',locale:'zh-CN',viewport:{width,height:930}})
    const page=await ctx.newPage()
    page.setDefaultTimeout(12_000)
    page.on('pageerror',()=>errors.push('page error'))
    await ctx.route('**/*',r=>{
      const u=new URL(r.request().url())
      if(u.origin!==base||/N[XR]-[A-F0-9]{5}/.test(u.href)){external.push(u.origin);return r.abort()}
      return r.continue()
    })
    const btn=name=>page.getByRole('button',{name,exact:true})
    const fit=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth))
    const current=async()=>await (await ctx.request.get(base+'/v1/session')).json()
    async function join(code,label){
      await btn('使用凭证加入').click()
      await page.getByLabel('邀请码、配对码或管理员恢复码').fill(code)
      await page.getByLabel('本设备名称').fill(label)
      await btn('验证并加入').click()
      await page.locator('.tm-device').filter({hasText:label}).waitFor()
      await fit()
    }
    async function grant(button){
      await btn(button).click()
      const raw=await page.locator('output[aria-label="一次性凭证"]').textContent()
      assert.ok(/^N[XR]-/.test(raw))
      assert.ok(!page.url().includes(raw)&&!JSON.stringify(await ctx.storageState()).includes(raw))
      assert.ok(await page.evaluate(value=>!JSON.stringify(sessionStorage).includes(value),raw))
      await fit()
      await btn('隐藏凭证').click()
      return raw
    }
    await page.goto(base+'/#/team')
    await btn('创建并进入').waitFor()
    await fit()
    async function checkSizes(widths){
      const initial=page.viewportSize()
      for(const width of widths){
        await page.setViewportSize({width,height:width>700?930:844})
        await page.evaluate(()=>document.fonts.ready)
        await fit()
      }
      await page.setViewportSize(initial)
    }
    return {ctx,page,btn,fit,join,current,grant,checkSizes}
  }

  const owner=await device(1440),sales=await device(1200),mobile=await device(360)
  await owner.checkSizes([1440,971,768,390,320])
  await owner.btn('使用凭证加入').click()
  const loginCode=owner.page.getByLabel('邀请码、配对码或管理员恢复码')
  assert.equal(await loginCode.getAttribute('type'),'password')
  await loginCode.fill('NR-未提交')
  await owner.page.getByText(/消耗此恢复码/).waitFor()
  await owner.btn('新建工作区').click()
  await owner.btn('使用凭证加入').click()
  assert.equal(await loginCode.inputValue(),'')
  await owner.btn('新建工作区').click()
  await owner.page.getByLabel('工作区名称').fill('合成数据制造部')
  await owner.page.getByLabel('本设备名称').fill('主控台')
  await owner.btn('创建并进入').click()
  await owner.btn('生成邀请码').waitFor()
  assert.equal((await owner.current()).team.owner,true)
  assert.equal(await owner.page.locator('.identity').count(),0)
  assert.ok(await owner.btn('生成邀请码').isDisabled())
  await owner.btn('退出本设备').click()
  await owner.btn('仍要退出并失去管理权').waitFor()
  await owner.btn('取消').click()
  // A second administrator tab may still have an old selection when a
  // member joins. Refresh must clear it instead of targeting another role.
  const sibling=await owner.ctx.newPage()
  sibling.setDefaultTimeout(12000)
  sibling.on('pageerror',()=>errors.push('secondary page error'))
  await sibling.goto(base+'/#/team')
  await nxSelectOption(sibling.getByLabel('分配岗位'),'lin')
  await owner.page.bringToFront()
  await nxSelectOption(owner.page.getByLabel('分配岗位'),'lin')
  const code=await owner.grant('生成邀请码')
  await sales.join(code,'销售电脑')
  assert.equal((await sales.current()).actor,'lin')
  assert.equal(await sales.btn('生成邀请码').count(),0)
  assert.equal(await sales.btn('生成离线恢复码').count(),0)
  assert.equal(await sales.page.locator('.tm-id').count(),0)
  await sibling.bringToFront()
  await sibling.getByRole('button',{name:'刷新设备'}).click()
  await sibling.locator('.tm-device').filter({hasText:'销售电脑'}).waitFor()
  assert.equal(await sibling.getByLabel('分配岗位').getAttribute('data-value'),'')
  assert.ok(await sibling.getByRole('button',{name:'生成邀请码'}).isDisabled())
  await sibling.close()
  await owner.page.bringToFront()
  await nxSelectOption(owner.page.getByLabel('分配岗位'),'legal')
  await owner.btn('生成邀请码').click()
  const secret=owner.page.locator('output[aria-label="一次性凭证"]')
  await secret.waitFor()
  await owner.checkSizes([390,320,1440])
  await owner.btn('隐藏凭证').focus()
  await owner.page.keyboard.press('Escape')
  await secret.waitFor({state:'detached'})
  assert.ok(await owner.page.getByLabel('分配岗位').evaluate(el=>el===document.activeElement))
  await owner.btn('取消凭证').click()
  await owner.btn('取消凭证').waitFor({state:'detached'})
  // A lost list read must remove the stale roster. A fresh, authenticated
  // read clears its retry state without regenerating any credential.
  let lost=0,writes=0
  const block=async route=>{
    if(route.request().method()==='GET'){lost++;return route.abort()}
    writes++;return route.fallback()
  }
  await owner.page.route('**/v1/team',block)
  await owner.page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')))
  await owner.btn('重试').waitFor()
  assert.equal(await owner.page.locator('.tm-device').count(),0)
  await owner.page.unroute('**/v1/team',block)
  await owner.btn('重试').click()
  await owner.page.locator('.tm-device').filter({hasText:'主控台'}).waitFor()
  assert.equal(await owner.page.getByRole('alert').count(),0)
  assert.ok(lost>0&&writes===0)
  const pair=await sales.grant('生成配对码')
  await mobile.join(pair,'第二台设备')
  assert.equal((await mobile.current()).actor,'lin')
  await mobile.checkSizes([320,360,390,768,1440])
  await owner.btn('刷新设备').click()
  await owner.page.locator('.tm-device').filter({hasText:'第二台设备'}).waitFor()
  await owner.page.getByText(/2 个在用岗位 · 3 台已登录设备/).waitFor()
  assert.match(await owner.page.locator('.tm-device').first().innerText(),/主控台/)
  await owner.checkSizes([320,390,620,768,971,1440])
  const filter=owner.page.getByLabel('查找设备')
  await filter.fill('销售 第二台')
  assert.equal(await owner.page.locator('.tm-device').count(),1)
  assert.match(await owner.page.locator('.tm-device').first().innerText(),/第二台设备/)
  await filter.fill('不存在的设备')
  await owner.page.getByText(/没找到匹配的设备/).waitFor()
  await filter.press('Escape')
  assert.equal(await owner.page.locator('.tm-device').count(),3)
  assert.ok(!decodeURIComponent(owner.page.url()).includes('设备'))
  assert.ok(await owner.page.evaluate(()=>[localStorage,sessionStorage].every(s=>!JSON.stringify(s).includes('不存在的设备'))))
  await mobile.page.goto(base+'/#/companion')
  await mobile.page.getByLabel('补充本人需求').fill('我需要复核销售台账')
  await mobile.btn('添加线索').click()
  await mobile.page.getByRole('heading',{name:'我需要复核销售台账'}).waitFor()
  await sales.page.getByRole('link',{name:'打开工作台',exact:true}).click()
  await sales.page.locator('.td-board').waitFor()
  assert.ok(sales.page.url().endsWith('#/today'))
  await sales.page.goto(base+'/#/companion')
  await sales.page.getByRole('heading',{name:'我需要复核销售台账'}).waitFor()
  await owner.page.goto(base+'/#/companion')
  await owner.page.getByText('没有待确认的建议').waitFor()
  assert.doesNotMatch(await owner.page.locator('main').innerText(),/复核销售台账/)
  await owner.page.getByRole('checkbox',{name:'从新对话发现需求'}).waitFor()
  await owner.page.goto(base+'/#/team')
  const target=owner.page.locator('.tm-device').filter({hasText:'第二台设备'})
  await target.getByRole('button',{name:'撤销设备'}).click()
  await target.getByRole('button',{name:'确认撤销'}).click()
  await mobile.btn('清除失效登录并返回本机演示').waitFor()
  assert.equal((await mobile.current()).team,null)
  assert.doesNotMatch(await mobile.page.locator('main').innerText(),/销售台账/)
  assert.equal((await sales.current()).actor,'lin')
  await mobile.btn('清除失效登录并返回本机演示').click()
  await mobile.btn('使用凭证加入').waitFor()
  // A retired role requires fresh, role-specific verification.
  const original=owner.page.locator('.tm-device').filter({hasText:'销售电脑'})
  await original.getByRole('button',{name:'撤销设备'}).click()
  await original.getByRole('button',{name:'确认撤销'}).click()
  await original.waitFor({state:'detached'})
  const targetRole=owner.page.getByLabel('分配岗位')
  await nxSelectOption(targetRole,'lin')
  const verified=owner.page.getByRole('checkbox',{name:/已核实为原成员/})
  assert.ok(await owner.btn('生成邀请码').isDisabled())
  await verified.check()
  assert.ok(await owner.btn('生成邀请码').isEnabled())
  await nxSelectOption(targetRole,'legal')
  await nxSelectOption(targetRole,'lin')
  assert.ok(!await verified.isChecked())
  assert.ok(await owner.btn('生成邀请码').isDisabled())
  const recovery=await owner.grant('生成离线恢复码')
  await owner.btn('更换恢复码').click()
  await owner.btn('确认更换').waitFor()
  await owner.btn('取消').click()
  await owner.btn('退出本设备').click()
  await owner.btn('确认退出').click()
  await owner.btn('创建并进入').waitFor()
  await mobile.join(recovery,'接替主控台')
  assert.equal((await mobile.current()).team.owner,true)
  await mobile.fit()
  assert.deepEqual(errors,[])
  assert.deepEqual(external,[])
  console.log('PASS 独立工作区 · 三个隔离浏览器 · 岗位绑定 · 设备配对 · 撤销即时移除旧页面 · 退出及恢复 · 跨窗口锁定岗位 · 设备搜索 · 320–1440px')
}finally{
  await browser?.close()
  await app?.close()
  await db.stop()
}
