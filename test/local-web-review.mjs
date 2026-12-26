// Render the production app with only in-memory responses. The browser and
// chat are synthetic, so a draft that dispatches any action fails this test.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {chromium} from 'playwright'
import {build} from 'vite'

const bundle=await build({logLevel:'silent',publicDir:false,build:{write:false}})
const assets=new Map((Array.isArray(bundle)?bundle[0]:bundle).output.map(a=>['/'+a.fileName,a]))
const origin='https://nexus.invalid'
const options={headless:true,args:['--disable-background-networking','--disable-quic','--host-resolver-rules=MAP * ~NOTFOUND',
  '--proxy-server=http://127.0.0.1:0','--proxy-bypass-list=<-loopback>']}
const browser=await chromium.launch(options).catch(()=>chromium.launch({...options,channel:'chrome'}))
const errors=[]
const desk={id:'local',epoch:2,webStep:'current',owner:'agent',mine:false,running:false,state:'idle',status:'就绪',
  title:'检索',url:'https://search.bilibili.com/all?keyword=arm',width:1120,height:720,activeTab:0,
  steps:[],tabs:[],files:[],terminal:'',isolation:'本机临时浏览器'}
const chat={id:'thread',rev:1,engine:{provider:'codex',state:'ready',model:'Codex · 本地测试',detail:'离线'},turns:[]}
function turn(text,output,web){
  return {key:crypto.randomUUID(),workspace:desk.id,model:'本机浏览器',kind:'answer',desk:'general',
    text,title:'',output,elapsed:450,created:'2026-01-01T12:00:00Z',
    refs:[{id:'网页 1',title:'检索',quote:desk.url+'\n只读测试'}],
    steps:[{title:web?.state==='verification'?'需要核对网页':'已核对网页内容',detail:'',web}]}
}
const list='已在B 站搜索「arm」。当前可见的结果有\n1. 机械臂维护\n2. 机械臂操作'
const metadata={scope:'results',state:'verified',available:[1,2],marker:desk.webStep,epoch:desk.epoch}
try{
  const context=await browser.newContext({serviceWorkers:'block',offline:true,locale:'zh-CN',viewport:{width:1280,height:840}})
  await context.addInitScript(()=>{window.EventSource=class extends EventTarget{close(){}}})
  const page=await context.newPage()
  page.setDefaultTimeout(6500)
  page.on('pageerror',e=>errors.push(e.message))
  const frame=await page.screenshot({type:'jpeg'})
  await context.route('**/*',route=>{
    const req=route.request(),url=new URL(req.url()),path=url.pathname
    const json=value=>route.fulfill({json:value})
    const file=(contentType,body)=>route.fulfill({contentType,body})
    if(url.origin!==origin)return route.abort()
    const asset=assets.get(path==='/'?'/index.html':path)
    if(asset)return file(asset.type==='chunk'?'text/javascript':path.endsWith('.css')?'text/css':'text/html',
      asset.type==='chunk'?asset.code:asset.source)
    if(path==='/nexus.svg')return file('image/svg+xml',readFileSync('public/nexus.svg'))
    if(path==='/workbench.webmanifest')return json({})
    if(path==='/v1/session')return json({actor:'director',rev:41,workers:2})
    if(path==='/v1/live/badges')return json([])
    if(['/v1/studio/count','/v1/companion/badge','/v1/live/handoffs/count'].includes(path))return json({count:0})
    if(path==='/v1/chat')return json(chat)
    if(['/v1/chat/start','/v1/chat/status'].includes(path))return json(chat.engine)
    if(['/v1/workspace/start','/v1/workspace/state'].includes(path))return json(desk)
    if(path==='/v1/workspace/frame')return file('image/jpeg',frame)
    errors.push(req.method()+' '+path)
    return route.abort()
  })
  const button=name=>page.getByRole('button',{name,exact:true})
  const current=page.getByLabel('网页核对与后续操作')
  const input=page.getByLabel('给管家发消息')
  const render=async(...turns)=>{
    chat.turns=turns
    chat.rev++
    if(page.url()==='about:blank')await page.goto(origin+'/#/assistant?computer=1')
    else await page.reload()
    await current.waitFor()
  }
  const capture=async name=>{
    assert.equal(await current.evaluate(el=>el.scrollWidth<=el.clientWidth+1),true)
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true)
    if(process.argv.includes('--capture'))await current.screenshot({path:'.local/web-round-'+name+'.png'})
  }
  const first=turn('在 B 站搜 arm',list,metadata)
  await render(turn('打开第二条','上一轮的手册',{...metadata,marker:'old',scope:'page'}),first)
  await button('打开第 2 条').waitFor()
  const scope=page.locator('#nx-codex-scope')
  assert.match(await scope.innerText(),/上一轮.*本机浏览器.*未调用 Codex/)
  await input.fill('总结网页内容')
  assert.match(await scope.innerText(),/可见文字.*Codex.*账户额度/)
  await input.fill('返回')
  assert.match(await scope.innerText(),/本轮不调用 Codex/)
  await input.fill('')
  assert.equal(await page.locator('.nx-turn').first().locator('.nx-reuse,.nx-web-drafts').count(),0)
  await capture('results')
  await input.fill('保留我的私人草稿')
  assert.match(await scope.innerText(),/页面和工具结果.*Codex.*账户额度/)
  await button('打开第 2 条').click()
  assert.equal(await input.inputValue(),'打开第 2 条')
  await button('撤销替换').click()
  assert.equal(await input.inputValue(),'保留我的私人草稿')
  await input.fill('')
  desk.webStep=undefined
  await button('重新读取当前页面').waitFor()
  assert.equal(await button('打开第 2 条').count(),0)
  desk.webStep='current'
  await render(turn('在 B 站搜 arm',list))
  await button('重新读取当前页面').waitFor()
  assert.equal(await button('打开第 1 条').count(),0)
  // A comparison is a local draft. Its two source addresses expand as
  // plain text without dispatching a click to either external page.
  const read={...metadata,scope:'page',selected:2,canReturn:true,canCompare:true}
  await render(turn('打开第二条','已核对第二页。',read))
  await button('对比刚才看的两条').click()
  assert.equal(await input.inputValue(),'对比刚才看的两条')
  assert.match(await page.locator('.nx-web-intent').innerText(),/并排.*已读/)
  assert.match(await scope.innerText(),/本轮不调用 Codex/)
  await input.fill('')
  const comparison=[{rank:1,kind:'video',readAt:1767286800000},{rank:2,kind:'article',readAt:1767286880000}]
  const pair=turn('对比刚才看的两条','两条可见片段。',{...read,comparison})
  pair.created=new Date(comparison[1].readAt+1000).toISOString()
  const longText='每周检查轴承磨损，观察电流变化，并记录测量温度。'.repeat(13)+'末尾核验文字。'
  pair.refs=[
    {id:'结果 1',title:'机械臂每周巡检',quote:'https://www.bilibili.com/video/BV11example1/?spm_id_from=PrivateFixture#fragment\n'+longText},
    {id:'结果 2',title:'产线保养与复核',quote:'https://example.org/handbook\n停机检查传动装置。复核控制面板与传感器读数，登记设备编号。'},
  ]
  pair.output=pair.refs.map(r=>r.title+'\n'+r.quote).join('\n\n')+'\nraw-response-only'
  let downloads=0
  page.on('download',()=>downloads++)
  await page.setViewportSize({width:1600,height:930})
  await render(pair)
  const cards=page.getByLabel('已读内容对照')
  await cards.waitFor()
  assert.equal(await cards.locator('article').count(),2)
  assert.equal(await cards.locator('a').count(),0)
  assert.match(await cards.innerText(),/视频简介/)
  assert.match(await cards.innerText(),/正文片段/)
  assert.match(await cards.innerText(),/未播放或转写/)
  assert.equal(await button('总结网页内容').count(),0)
  await input.fill('总结这两条')
  assert.match(await page.locator('.nx-web-intent').innerText(),/仅支持本机对照/)
  assert.match(await scope.innerText(),/本轮不调用 Codex/)
  await input.fill('总结当前页面')
  assert.match(await scope.innerText(),/可见文字.*Codex.*账户额度/)
  await input.fill('')
  const columns=()=>cards.locator('article').evaluateAll(items=>items.map(el=>el.getBoundingClientRect().x))
  const [left,right]=await columns()
  assert.ok(right>left,'wide chat should place verified sources alongside each other')
  const more=cards.locator('button[aria-expanded]')
  const heights=()=>cards.locator('blockquote').evaluateAll(nodes=>nodes.map(el=>el.clientHeight/parseFloat(getComputedStyle(el).lineHeight)))
  assert.equal(await more.count(),1,'short excerpts must not get a redundant toggle')
  const lines=await heights()
  assert.ok(lines[0]>=6&&lines[0]<8&&lines[1]<6)
  assert.equal(await more.getAttribute('aria-expanded'),'false')
  if(process.argv.includes('--capture'))await cards.screenshot({path:'.local/web-round-pair-wide.png'})
  await more.click()
  assert.ok((await heights())[0]>8)
  assert.equal(await more.getAttribute('aria-expanded'),'true')
  assert.match(await more.innerText(),/收起/)
  assert.equal(await cards.locator('time').count(),2)
  await more.click()
  assert.ok((await heights())[0]<8)
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.copiedPair=text}}}))
  const exportTools=page.getByRole('group',{name:'导出已读对照单'})
  await exportTools.waitFor()
  const ids=await cards.locator('.nx-web-pair-id code').allTextContents()
  assert.equal(ids.length,2)
  assert.equal(await page.getByTitle('复制这段文字').count(),0)
  assert.equal(await page.getByTitle('下载为文本文件').count(),0)
  assert.equal(downloads,0)
  if(process.argv.includes('--capture'))await exportTools.screenshot({path:'.local/web-sheet-wide.png'})
  await page.setViewportSize({width:320,height:812})
  if(process.argv.includes('--capture'))await exportTools.screenshot({path:'.local/web-sheet-phone.png'})
  await button('复制对照单').press('Enter')
  const copied=await page.evaluate(()=>window.copiedPair)
  assert.ok(copied.includes(longText),'collapse must not shorten copied evidence')
  for(const value of ['当时','未播放或转写','www.bilibili.com','BV11example1','example.org','复核控制面板',...ids])
    assert.ok(copied.includes(value),value)
  assert.doesNotMatch(copied,/https?:|spm_id|PrivateFixture|fragment|handbook|raw-response-only/)
  assert.equal(downloads,0)
  const download=page.waitForEvent('download')
  await button('下载对照单').press('Enter')
  const file=await download
  assert.match(file.suggestedFilename(),/^Nexus-网页对照-\d{8}T\d{6}Z\.txt$/)
  assert.equal(readFileSync(await file.path(),'utf8'),'\ufeff'+copied)
  await file.delete()
  assert.equal(downloads,1)
  await exportTools.getByText(/已请求下载/).waitFor()
  // Search highlighting renders the plain historical reply, but the
  // controls must still use the verified sheet and omit tracking values.
  await page.setViewportSize({width:1440,height:812})
  await button('查找当前对话').click()
  await page.getByLabel('搜索提问和回复').fill('raw-response-only')
  await page.locator('.nx-turn mark').waitFor()
  await page.evaluate(()=>{window.copiedPair=undefined})
  await button('复制对照单').press('Enter')
  assert.equal(await page.evaluate(()=>window.copiedPair),copied)
  await button('关闭查找').click()
  await cards.getByText('example.org',{exact:true}).click()
  await cards.getByText('https://example.org/handbook',{exact:true}).waitFor()
  for(const width of [320,390,900,1440]){
    await page.setViewportSize({width,height:812})
    assert.equal(await exportTools.evaluate(el=>el.scrollWidth<=el.clientWidth+1),true)
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true)
  }
  await page.setViewportSize({width:375,height:812})
  const [a,b]=await columns()
  assert.equal(a,b)
  assert.ok(await cards.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  if(process.argv.includes('--capture'))await cards.screenshot({path:'.local/web-round-pair-phone.png'})
  pair.refs[1].quote+='\n'+longText
  await render(pair)
  await more.nth(1).waitFor()
  await more.first().click()
  const [expanded,folded]=await heights()
  assert.ok(expanded>8&&folded<8)
  await more.nth(1).click()
  assert.ok((await heights()).every(n=>n>8))
  await more.first().click()
  assert.equal(await more.first().getAttribute('aria-expanded'),'false')
  assert.equal(await more.nth(1).getAttribute('aria-expanded'),'true')
  assert.equal(await cards.locator('time').count(),2)
  await button('切回普通对话').click()
  await input.fill('对比刚才看的两条')
  await button('仅对话').click()
  assert.equal(await page.locator('.nx-web-intent').count(),0)
  assert.equal(await current.getByRole('button').count(),0)
  await page.getByLabel('选择资料来源').selectOption('auto')
  await input.fill('')
  await button('使用电脑').click()
  // A readable snapshot stays portable when it is no longer the current
  // browser receipt. It cannot restore the old result numbers as actions.
  await render(pair,first)
  await exportTools.waitFor()
  assert.equal(await page.locator('.nx-turn').first().locator('.nx-web-drafts').count(),0)
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async()=>{throw Error('denied')}}}))
  await button('复制对照单').press('Space')
  await exportTools.getByText(/复制未完成/).waitFor()
  await page.evaluate(()=>{URL.createObjectURL=()=>{throw Error('unavailable')}})
  await button('下载对照单').press('Space')
  await exportTools.getByText(/下载未完成/).waitFor()
  for(const legacy of [{...pair,steps:[]},{...pair,steps:[],refs:[]},{...pair,refs:pair.refs.slice(0,1)},
    {...pair,steps:[{title:'旧步骤',detail:'',web:{...read,comparison:[null,null]}}]},
    {...pair,refs:[pair.refs[0],{...pair.refs[1],quote:pair.refs[1].quote+'\n密码：Fixture'}]}]){
    await render(legacy,first)
    const old=page.locator('.nx-turn').first()
    await old.getByText(/无法导出对照单/).waitFor()
    assert.equal(await old.locator('.nx-bottom button').count(),0)
  }
  chat.expired=true
  chat.turns=[]
  chat.rev++
  await page.reload()
  await page.locator('.nx-expired').waitFor()
  assert.equal(await cards.count(),0)
  assert.equal(await exportTools.count(),0)
  assert.equal(downloads,1)
  delete chat.expired
  await render(first,turn('打开第一条','当前可见的简介说明了设备维护方法。',
    {...metadata,scope:'video',selected:1,next:2,canReturn:true}))
  await button('看下一条').waitFor()
  await capture('video')
  assert.match(await current.innerText(),/视频简介/)
  assert.match(await current.innerText(),/未播放或转写视频/)
  await button('返回搜索结果').click()
  assert.equal(await input.inputValue(),'返回搜索结果')
  await input.fill('')
  await render(turn('打开第一条','需要验证。',{...metadata,state:'verification'}))
  await current.getByText(/亲自接管/).waitFor()
  assert.equal(await current.getByRole('button').count(),0)
  await capture('verification')
  Object.assign(desk,{owner:'human',mine:true,epoch:3,state:'paused',webStep:undefined})
  await current.getByText(/你已接管/).waitFor()
  assert.equal(await current.getByRole('button').count(),0)
  Object.assign(desk,{owner:'agent',mine:false,epoch:4,state:'idle'})
  await button('重新读取当前页面').click()
  assert.equal(await input.inputValue(),'重新读取当前页面')
  assert.equal(await current.getByRole('button').count(),1)
  await capture('handback')
  assert.deepEqual(errors,[])
  console.log('PASS  isolated production UI, draft and undo, expired markers, old records, video, verification, handback')
}finally{
  await Promise.all(browser.contexts().map(c=>c.unrouteAll({behavior:'ignoreErrors'})))
  await browser.close()
}
