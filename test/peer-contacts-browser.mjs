// Disposable local hub, isolated workbench and real clients. No user profiles,
// models, microphone access, public endpoints or team messages.
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {randomBytes,randomUUID} from 'node:crypto'
import {mkdir,mkdtempDisposable,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {chromium} from 'playwright'
import {openHub} from '../server/peers/hub.ts'
import {peerClient} from '../server/peers/client.ts'

await using root=await mkdtempDisposable(join(tmpdir(),'nexus-rail-'))
const hub=openHub(join(root.path,'hub'))
hub.server.listen(0,'127.0.0.1')
await once(hub.server,'listening')
const origin='http://127.0.0.1:'+hub.server.address().port
for(const k of Object.keys(process.env))if(k.startsWith('NEXUS_')&&k!=='NEXUS_UI_DIR')delete process.env[k]
const fixture=join(root.path,'login.cjs')
await writeFile(fixture,'#!'+process.execPath+"\nprocess.exit(process.argv[2]==='login'?0:2)\n",{mode:0o700})
Object.assign(process.env,{NEXUS_UI_DIR:process.env.NEXUS_UI_DIR??'dist',NEXUS_CODEX_CHAT:'1',NEXUS_CODEX_BIN:fixture,
  NEXUS_PEER_ORIGIN:origin,NEXUS_DATA_DIR:join(root.path,'db'),NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LIVE_MODEL:'0'})
const {openCluster,localRoot}=await import('../server/postgres.ts')
const {initSchema}=await import('../server/store.ts')
const {createApi}=await import('../server/api.ts')
const clients=[]
const user={tenant:'fixture',actor:'director',rev:1}
async function joinPeer(name){
  const dir=join(root.path,name)
  await mkdir(dir)
  const client=peerClient(dir,origin,async()=>true)
  clients.push(client)
  await client.invoke(user,{op:'join',code:hub.invite(name)})
  return client
}
const ask=(to,question)=>({op:'ask',id:randomUUID(),to,question})
let db,app,browser
try{
  db=await openCluster()
  await initSchema(db.pool)
  app=await createApi(db.pool,0)
  const base=await app.listen({host:'127.0.0.1',port:0})
  browser=await chromium.launch({channel:'chrome'}).catch(()=>chromium.launch())
  const ctx=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN',timezoneId:'Asia/Shanghai',permissions:[],serviceWorkers:'block'})
  const p=await ctx.newPage(),errors=[],posts=[]
  p.setDefaultTimeout(8000)
  p.on('pageerror',e=>errors.push(e.message))
  const endpoint='/v1/chat/peers'
  await ctx.route('**/*',route=>{
    const req=route.request(),url=new URL(req.url())
    if(url.origin!==base){errors.push('external request');return route.abort()}
    if(req.method()==='POST'&&url.pathname!=='/v1/chat/start')posts.push(url.pathname)
    return route.continue()
  })
  const btn=name=>p.getByRole('button',{name,exact:true})
  const row=name=>p.locator('.pr-row[title^="'+name+' ·"]')
  const shot=name=>p.screenshot({path:'.local/contacts-'+name+'.png',animations:'disabled'})
  const snapshot=async()=>{
    const overflow=await p.locator('html,.side-body,.pr-contacts,.pc-thread,.pc-log,.pc-compose').evaluateAll(els=>
      els.filter(e=>e.scrollWidth>e.clientWidth+1).map(e=>[e.className,e.scrollWidth,e.clientWidth]))
    assert.deepEqual(overflow,[])
  }
  const {rev}=await (await ctx.request.get(base+'/v1/session')).json()
  const headers={'x-session-revision':String(rev)}
  const pair=randomBytes(24).toString('hex')
  await writeFile(join(localRoot,'.codex-pair-'+pair),'',{mode:0o600,flag:'wx'})
  assert.equal((await ctx.request.get(base+'/codex-pair/'+pair,{maxRedirects:0})).status(),303)
  const send=async data=>{
    const res=await ctx.request.post(base+endpoint,{headers,data})
    assert.equal(res.status(),200)
    const state=await res.json()
    headers['x-peer-binding']=state.peerBinding
    return state
  }
  await send({op:'join',code:hub.invite('runtime')})
  const harness=await joinPeer('harness')
  const product=await joinPeer('product')
  await joinPeer('design')
  await joinPeer('research')
  const delegated=ask('harness','【委托】请核对一下，会议转写接口现在可以联调了吗？')
  await send(delegated)
  await harness.invoke(user,{op:'reply',id:delegated.id,answer:'接口已就绪，支持分段字幕，缺失时间戳时会返回提示。'})
  await send(ask('design','请核对新增按钮的间距。'))
  await product.invoke(user,ask('runtime','请核对明天的演示安排。'))
  await harness.invoke(user,ask('runtime','我可以用一份脱敏的会议记录做联调。你这边下午几点方便？'))
  await p.goto(base+'/#/home')
  await row('harness').waitFor()
  await p.locator('.nx-engine.ready').waitFor()
  const rail=p.locator('.pr-contacts')
  assert.equal(await rail.locator('.pr-row').count(),3)
  assert(!/脱敏|字幕|演示安排|按钮的间距|runtime/.test(await rail.innerText()))
  await snapshot()
  await shot('home')
  const input=p.getByLabel('给管家发消息')
  await input.fill('个人草稿只留在自己的主页')
  await row('harness').click()
  await p.getByLabel('发给 harness').waitFor()
  assert.match(await p.locator('.pc-log').innerText(),/分段字幕/)
  assert.doesNotMatch(await p.locator('.pc-log').innerText(),/演示安排|按钮的间距|个人草稿/)
  assert.equal(await row('harness').getAttribute('aria-current'),'true')
  await p.getByLabel('发给 harness').fill('等我确认时间后告诉你。')
  await shot('chat')
  await row('product').click()
  assert.equal(await p.getByLabel('发给 product').inputValue(),'')
  assert.doesNotMatch(await p.locator('.pc-log').innerText(),/分段字幕/)
  await btn('返回我的管家').click()
  assert.equal(await input.inputValue(),'个人草稿只留在自己的主页')
  await btn('查找管家').click()
  await p.getByLabel('搜索管家代号').fill('RESE')
  assert.equal(await rail.locator('.pr-row').count(),1)
  await row('research').click()
  await p.getByLabel('发给 research').waitFor()
  await btn('关闭搜索').click()
  await row('harness').click()
  assert.equal(await p.getByLabel('发给 harness').inputValue(),'等我确认时间后告诉你。')
  await btn('答复').click()
  await p.getByLabel('发给 harness').fill('下午三点方便，先用脱敏记录跑一轮。')
  await btn('预览发送').click()
  await btn('确认发送答复').waitFor()
  assert.deepEqual(posts,[])
  await btn('确认发送答复').click()
  await row('harness').filter({hasText:'已答复'}).waitFor()
  assert((await harness.invoke(user)).tickets.some(t=>t.answer?.includes('下午三点')))
  assert(!(await product.invoke(user)).tickets.some(t=>t.answer?.includes('下午三点')))
  assert.equal(await p.getByLabel('发给 harness').inputValue(),'等我确认时间后告诉你。')
  await btn('收起侧栏').click()
  await snapshot()
  await row('design').click()
  await p.getByLabel('发给 design').waitFor()
  await btn('委托').click()
  await p.getByLabel('发给 design').fill('整理界面反馈')
  await btn('预览发送').click()
  await btn('确认发送委托').click()
  await p.locator('.pc-log').getByText('【委托】整理界面反馈').waitFor()
  assert.deepEqual(posts,[endpoint,endpoint])
  console.log('✓ 最近联系人、只读摘要、按代号查找、折叠侧栏、草稿隔离、来信答复和指定对象委托')
  await p.setViewportSize({width:390,height:844})
  await btn('展开导航').click()
  await row('harness').waitFor()
  await snapshot()
  await shot('mobile-rail')
  await row('harness').click()
  await p.getByLabel('发给 harness').waitFor()
  await btn('关闭导航').waitFor({state:'hidden'})
  await snapshot()
  await shot('mobile-chat')
  await p.setViewportSize({width:320,height:700})
  await snapshot()
  await p.setViewportSize({width:1360,height:900})
  await btn('展开侧栏').click()
  await p.locator('.identity').click()
  await p.locator('.actor-list button').filter({hasText:'林岚'}).click()
  await btn('切换到原身份查看').waitFor()
  assert.equal(await rail.locator('.pr-row').count(),0)
  assert.equal(await p.locator('.pc-thread').count(),0)
  assert(!p.url().includes('harness'))
  await btn('切换到原身份查看').click()
  await p.getByRole('dialog',{name:'切换身份'}).waitFor()
  await p.keyboard.press('Escape')
  assert.deepEqual(errors,[])
  console.log('✓ 窄屏访问会话、切换岗位清除往来，原身份选择器可用')
}finally{
  await browser?.close()
  await app?.close()
  await db?.stop()
  for(const client of clients)await client.close()
  await hub.close()
}
