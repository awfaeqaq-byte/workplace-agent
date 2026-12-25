// npm run build
// node test/companion-browser.mjs (no model, synthetic conversation fixture)
import assert from 'node:assert/strict'
import {mkdtempDisposable,access} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {chromium} from 'playwright'

await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-companion-browser-'))
process.env.NEXUS_DATA_DIR=dir.path
process.env.NEXUS_UI_DIR??='dist'
process.env.NEXUS_DISABLE_LOCAL_MODEL='1'
process.env.NEXUS_LIVE_MODEL='0'
delete process.env.NEXUS_PUBLIC_ORIGIN
delete process.env.NEXUS_INTEGRATIONS
delete process.env.NEXUS_BRIDGE_CONFIG
delete process.env.NEXUS_LOCAL_EVAL
delete process.env.NEXUS_LOCAL_REVIEW
delete process.env.NEXUS_LOCAL_BASE_URL
await access(join(process.env.NEXUS_UI_DIR,'index.html'))
const {openCluster,localRoot}=await import('../server/postgres.ts')
const {initSchema}=await import('../server/store.ts')
const {createApi}=await import('../server/api.ts')
const {companionContext}=await import('../server/companion/chat.ts')
const {readThread,storeThread}=await import('../server/chat/history.ts')
assert.equal(localRoot,dir.path)
const db=await openCluster()
assert.equal(db.reused,false)
let app,browser
try{
  await initSchema(db.pool)
  app=await createApi(db.pool,0)
  const base=await app.listen({host:'127.0.0.1',port:0})
  browser=await chromium.launch({channel:'chrome'}).catch(()=>chromium.launch())
  const ctx=await browser.newContext({permissions:[],serviceWorkers:'block',locale:'zh-CN',viewport:{width:1390,height:950}})
  const page=await ctx.newPage()
  page.setDefaultTimeout(8000)
  const errors=[],external=[]
  page.on('pageerror',e=>errors.push(e.message))
  const onlyLocal=r=>{
    const origin=new URL(r.request().url()).origin
    if(origin!==base){external.push(origin);return r.abort()}
    return r.continue()
  }
  await ctx.route('**/*',onlyLocal)
  const button=name=>page.getByRole('button',{name,exact:true})
  const checkbox=name=>page.getByRole('checkbox',{name,exact:true})
  async function api(path,method='GET',data,rev=1,status=200){
    const res=await ctx.request.fetch(base+'/v1/'+path,{method,headers:{'x-session-revision':String(rev)},data,maxRedirects:0,timeout:220_000})
    assert.equal(res.status(),status)
    return res.json()
  }
  async function act(name,op){
    const next=page.waitForResponse(r=>r.url()===base+'/v1/companion'&&r.request().method()==='POST'&&r.request().postDataJSON().op===op)
    await button(name).click()
    const res=await next
    assert.equal(res.status(),200)
    return res.json()
  }
  async function toggle(label){
    const next=page.waitForResponse(r=>r.url()===base+'/v1/companion'&&r.request().method()==='POST')
    await checkbox(label).click()
    assert.equal((await next).status(),200)
  }
  async function add(text){
    await page.getByLabel('补充本人需求').fill(text)
    return act('添加线索','add')
  }
  const responsive=async()=>assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true)
  await page.goto(base+'/#/companion')
  await button('添加线索').waitFor()
  const v=await api('companion')
  assert.equal(v.rev,0)
  assert.deepEqual(v.items,[])
  assert.ok(!v.settings.recall&&!v.settings.collect&&!v.settings.decisions)
  await responsive()
  await toggle('从新对话发现需求')
  await toggle('在新对话中引用记忆')
  await toggle('勿扰时段')
  const weak=await add('我想了解机械臂报价')
  assert.equal(weak.items[0].status,'observing')
  const strong=await add('帮我分析机械臂报价')
  assert.equal(strong.items[0].status,'pending')
  assert.equal(strong.items[0].citations.length,2)
  assert.deepEqual(await api('companion/badge'),{count:1})
  await page.locator('.cm-proof summary').click()
  await page.locator('.cm-proof blockquote').filter({hasText:'我想了解机械臂报价'}).waitFor()
  await page.setViewportSize({width:360,height:840})
  await responsive()
  await button('编辑').click()
  await page.getByLabel('调整内容').fill('机械臂替换总成本')
  await act('更新建议','edit')
  await act('起草职责','draft')
  await page.locator('#lv-goal').waitFor()
  assert.equal(await page.inputValue('#lv-goal'),'持续关注机械臂替换总成本')
  for(const id of ['#lv-query','#lv-urls','#lv-notes'])assert.equal(await page.inputValue(id),'')
  assert.deepEqual((await api('live')).jobs,[])
  await page.goto(base+'/#/companion')
  await act('记住 30 天','save')
  await page.getByRole('button',{name:/已记住.*1/}).click()
  await button('撤回记忆').click()
  const purge=page.getByRole('checkbox',{name:'同时清除引用这些记忆的历史对话'})
  assert.equal(await purge.isChecked(),false)
  await responsive()
  await act('确认撤回','withdraw')
  await page.getByRole('button',{name:/待确认.*1/}).click()
  await act('忽略','forget')
  assert.deepEqual((await api('companion')).items,[])
  await page.setViewportSize({width:1390,height:950})
  const remember='我喜欢回答先给结论再解释'
  await add(remember)
  await act('记住 30 天','save')
  const {rows:[owner]}=await db.pool.query("SELECT id AS tenant,actor,rev FROM sessions WHERE actor='director'")
  const memory=await companionContext(db.pool,owner,'我喜欢怎样的回答方式？')
  assert.equal(memory.refs[0].quote,remember)
  const thread=await readThread(db.pool,owner)
  const ordinary={key:crypto.randomUUID(),desk:'general',kind:'answer',title:'普通记录',text:'哪天归档？',
    refs:[],steps:[],output:'周五归档',model:'test-fixture',elapsed:1,created:new Date().toISOString()}
  const referenced={...ordinary,key:crypto.randomUUID(),title:'关联记录',text:'我喜欢怎样的回答方式？',refs:memory.refs,output:remember}
  await storeThread(db.pool,owner,thread,{id:thread.id,pins:{companion:memory.pin},turns:[ordinary,referenced]})
  assert.equal((await api('chat')).turns.length,2)
  await page.getByRole('button',{name:/已记住.*1/}).click()
  await page.getByRole('heading',{name:remember}).waitFor()
  await page.locator('.identity').click()
  await page.getByRole('button',{name:/林岚.*销售经办人/}).click()
  await page.getByText('林岚 · 仅本人可见').waitFor()
  assert.doesNotMatch(await page.locator('body').innerText(),/先给结论|机械臂替换/)
  await api('companion','GET',undefined,1,409)
  assert.deepEqual((await api('companion','GET',undefined,2)).items,[])
  await page.locator('.identity').click()
  await page.getByRole('button',{name:/演示员.*全流程演练/}).click()
  await page.getByText('演示员 · 仅本人可见').waitFor()
  await page.getByRole('button',{name:/已记住.*1/}).click()
  const observer=await browser.newContext({storageState:await ctx.storageState(),serviceWorkers:'block'})
  await observer.route('**/*',onlyLocal)
  const conversation=await observer.newPage()
  conversation.setDefaultTimeout(8000)
  conversation.on('pageerror',e=>errors.push(e.message))
  await conversation.goto(base+'/#/assistant')
  await conversation.getByText('周五归档',{exact:true}).waitFor()
  const oldAnswer=conversation.getByText(remember,{exact:true}).last()
  await oldAnswer.waitFor()
  assert.equal((await api('chat/status','GET',undefined,3)).state,'missing')
  await page.bringToFront()
  await button('撤回记忆').click()
  assert.equal(await purge.isChecked(),false)
  await purge.check()
  await page.getByText(/整轮提问、回答与依据/).waitFor()
  await button('取消').click()
  assert.equal((await api('chat','GET',undefined,3)).turns.length,2)
  await button('撤回记忆').click()
  assert.equal(await purge.isChecked(),false)
  await purge.check()
  assert.equal((await act('确认撤回','withdraw')).removedTurns,1)
  await page.getByText(/已清除 1 轮相关对话/).waitFor()
  assert.deepEqual((await api('chat','GET',undefined,3)).turns,[ordinary])
  await oldAnswer.waitFor({state:'detached'})
  await conversation.getByText('周五归档',{exact:true}).waitFor()
  assert.doesNotMatch(await conversation.locator('body').textContent(),/先给结论|personal-/)
  await observer.close()
  await page.locator('.cm-privacy summary').click()
  await button('清空并关闭').click()
  assert.equal(await purge.isChecked(),false)
  await purge.check()
  const cleared=await act('确认清空','clear')
  assert.ok(!cleared.settings.collect&&!cleared.settings.recall&&!cleared.items.length)
  assert.equal(cleared.removedTurns,0)
  assert.deepEqual((await api('chat','GET',undefined,3)).turns,[ordinary])
  assert.deepEqual(errors,[])
  assert.deepEqual(external,[])
  console.log('PASS 本机收件箱 · 双视口 · 线索归并 · 另一个已打开的对话窗口同步清除 · 私人权限 · 空白联网字段 · 无外发')
}finally{
  await browser?.close()
  await app?.close()
  await db.stop()
}
