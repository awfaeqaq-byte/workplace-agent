// npm run build && node test/team-browser.mjs
// Synthetic browser contexts only. Neither credentials nor screenshots are persisted.
import assert from 'node:assert/strict'
import {mkdtempDisposable,access} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {chromium} from 'playwright'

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
      await fit()
      await btn('隐藏凭证').click()
      return raw
    }
    await page.goto(base+'/#/team')
    await btn('创建并进入').waitFor()
    await fit()
    return {ctx,page,btn,fit,join,current,grant}
  }

  const owner=await device(1360),sales=await device(1200),mobile=await device(360)
  await owner.page.getByLabel('工作区名称').fill('合成数据制造部')
  await owner.page.getByLabel('本设备名称').fill('主控台')
  await owner.btn('创建并进入').click()
  await owner.btn('生成邀请码').waitFor()
  assert.equal((await owner.current()).team.owner,true)
  assert.equal(await owner.page.locator('.identity').count(),0)
  await owner.page.getByLabel('分配岗位').selectOption('lin')
  const code=await owner.grant('生成邀请码')
  await sales.join(code,'销售电脑')
  assert.equal((await sales.current()).actor,'lin')
  assert.equal(await sales.btn('生成邀请码').count(),0)
  const pair=await sales.grant('生成配对码')
  await mobile.join(pair,'第二台设备')
  assert.equal((await mobile.current()).actor,'lin')
  await mobile.page.goto(base+'/#/companion')
  await mobile.page.getByLabel('补充本人需求').fill('我需要复核销售台账')
  await mobile.btn('添加线索').click()
  await mobile.page.getByRole('heading',{name:'我需要复核销售台账'}).waitFor()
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
  const recovery=await owner.grant('生成离线恢复码')
  await owner.btn('退出本设备').click()
  await owner.btn('确认退出').click()
  await owner.btn('创建并进入').waitFor()
  await mobile.join(recovery,'接替主控台')
  assert.equal((await mobile.current()).team.owner,true)
  await mobile.fit()
  assert.deepEqual(errors,[])
  assert.deepEqual(external,[])
  console.log('PASS 独立工作区 · 三个隔离浏览器 · 岗位绑定 · 设备配对 · 撤销即时移除旧页面 · 退出及恢复 · 360px')
}finally{
  await browser?.close()
  await app?.close()
  await db.stop()
}
