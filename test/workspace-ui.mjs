import {emptyNotices} from './fixtures/empty-notices.mjs'
// node test/workspace-ui.mjs -- no server, model, WSL or external HTTP required.
// Build in memory. Use a real DeskBrowser for JPEGs, typing and navigation.
// The two temporary browser contexts only receive locally fulfilled responses.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {chromium} from 'playwright'
import {build} from 'vite'
import {DeskBrowser} from '../server/agent/browser.ts'
import {startPage} from '../server/agent/start-page.ts'

const result=await build({configFile:false,logLevel:'silent',publicDir:false,
  define:{'process.env.NODE_ENV':JSON.stringify('production')},
  build:{lib:{entry:resolve('src/main.tsx'),name:'WorkspaceTest',formats:['iife']},write:false}})
const assets=(Array.isArray(result)?result[0]:result).output
const js=assets.find(f=>f.type==='chunk').code
const css=assets.find(f=>f.type==='asset'&&f.fileName.endsWith('.css')).source
const origin='https://nexus.invalid',start='https://start.nexus.test/'
const options={headless:true,args:['--disable-background-networking','--disable-quic','--host-resolver-rules=MAP * ~NOTFOUND',
  '--proxy-server=http://127.0.0.1:0','--proxy-bypass-list=<-loopback>']}
const browser=await chromium.launch({...options,channel:'chrome'}).catch(()=>chromium.launch(options))
try{
  const remote=await browser.newContext({viewport:{width:1120,height:720},serviceWorkers:'block',offline:true})
  const host=await browser.newContext({viewport:{width:1330,height:810},locale:'zh-CN',hasTouch:true,serviceWorkers:'block',offline:true})
  const errors=[],requests=[],messages=[],queries=[]
  let searchUrl,queryKey
  await remote.route('**/*',route=>{
    const url=new URL(route.request().url())
    if(url.href===start)return route.fulfill({contentType:'text/html;charset=utf-8',body:startPage})
    if(url.hostname==='search.bilibili.com')return route.fulfill({contentType:'text/html;charset=utf-8',
      body:'<title>机械臂检索</title><h3 class="bili-video-card__info--tit"><a href="https://example.org/1">机械臂驱动</a></h3>'+
        '<h3 class="bili-video-card__info--tit"><a href="https://example.org/2">机械臂控制</a></h3>'})
    if(url.origin+url.pathname===searchUrl){
      queries.push(url.searchParams.get(queryKey))
      return route.fulfill({contentType:'text/html',body:'<title>Query</title><p>Local fixture</p>'})
    }
    return route.abort()
  })
  const driver=new DeskBrowser(remote,{validateUrl:async url=>url,download:async()=>{},status:()=>{}})
  await driver.init(start)
  const target=remote.pages()[0]
  target.setDefaultTimeout(5000)
  searchUrl=await target.getByRole('search').getAttribute('action')
  queryKey=await target.getByRole('searchbox').getAttribute('name')
  assert.match(searchUrl,/^https:\/\//)
  assert.ok(queryKey)
  const state={id:crypto.randomUUID(),epoch:1,state:'idle',running:false,status:'就绪',terminal:'',steps:[],isolation:'测试工作区'}
  const docs=new Map([['样本.txt','<b>原始文本</b>']])
  const chat={id:'thread',rev:1,turns:[],engine:{provider:'codex',state:'ready',model:'Codex · GPT-6.1 Sol',detail:'离线测试'}}
  let owner,client,frames=0,expired=false,finishJob,pendingFrame
  let delayedFrame
  function holdNextFrame(){
    delayedFrame={captured:Promise.withResolvers(),send:Promise.withResolvers()}
    const {captured}=delayedFrame
    setTimeout(()=>captured.reject(Error('没有按时收到下一张浏览器画面')),6000).unref()
    return delayedFrame
  }
  const testPage='<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script src="/app.js"></script></body></html>'
  await host.addInitScript(()=>{window.EventSource=class extends EventTarget{close(){}}})
  await host.route('**/*',async route=>{
    const r=route.request(),url=new URL(r.url()),path=url.pathname
    const json=(value,status=200)=>route.fulfill({json:value,status})
    const body=r.method()==='POST'?r.postDataJSON():undefined
    if(url.origin!==origin){errors.push('unexpected origin '+url.origin);return route.abort()}
    if(path==='/')return route.fulfill({contentType:'text/html',body:testPage})
    if(path==='/app.js')return route.fulfill({contentType:'text/javascript',body:js})
    if(path==='/app.css')return route.fulfill({contentType:'text/css',body:css})
    if(path==='/nexus.svg')return route.fulfill({contentType:'image/svg+xml',body:readFileSync('public/nexus.svg')})
    if(path==='/v1/session')return json({actor:'director',rev:41,workers:2})
    if(r.headers()['x-session-revision']!=='41')errors.push('session revision missing')
    if(path==='/v1/chat/notices')return json(emptyNotices(r))
    if(r.method()==='GET'&&path==='/v1/live/badges')return json([])
    if(r.method()==='GET'&&['/v1/studio/count','/v1/companion/badge','/v1/live/handoffs/count'].includes(path))return json({count:0})
    if(path==='/v1/chat')return json(chat)
    if(path==='/v1/chat/start'||path==='/v1/chat/status')return json(chat.engine)
    if(path==='/v1/chat/reset'){chat.turns=[];chat.rev++;return json(chat)}
    if(path==='/v1/chat/send'){
      messages.push(body)
      if(body.text==='等待停止'){
        state.running=true
        await new Promise(resolve=>{finishJob=resolve})
        return json({message:'已中止'},499).catch(()=>{})
      }
      const turn={key:'turn'+chat.rev,text:body.text,title:'示例',model:'fixture',created:new Date().toISOString(),
        elapsed:345,steps:[{title:'核对资料',detail:'完成核对'}],refs:[{id:'W1',title:'测试出处',quote:'查看原始依据'}],
        ...body.computer?{desk:'general',kind:'answer',workspace:state.id,output:'已查看页面。'}:
          {desk:'sales',kind:'mail',output:'普通私稿。',proposal:{generation:'a',rev:1,replaces:false}}}
      if(body.text==='在 B 站搜机械臂'&&body.computer){
        turn.model='本机浏览器'
        turn.output='已在B 站搜索「机械臂」。当前可见的结果有\n1. 机械臂驱动\n2. 机械臂控制'
        turn.refs=[{id:'网页 1',title:'机械臂检索',quote:'https://search.bilibili.com/all?keyword=机械臂\n机械臂驱动 · 机械臂控制'}]
        await target.goto(turn.refs[0].quote.split('\n')[0])
        await driver.observe()
        state.webStep=crypto.randomUUID()
        const available=driver.searchResults.flatMap((result,index)=>result.ref?[index+1]:[])
        turn.steps=[{title:'已核对网页内容',detail:'机械臂检索',web:{scope:'results',state:'verified',
          epoch:state.epoch,marker:state.webStep,available}}]
      }
      chat.turns.push(turn)
      chat.rev++
      const events=[{type:'start',kind:turn.kind,title:turn.title},{type:'step',step:turn.steps[0]},
        {type:'token',text:turn.output},{type:'done',view:chat}]
      return route.fulfill({contentType:'application/x-ndjson',body:events.map(e=>JSON.stringify(e)+'\n').join('')})
    }
    const action=path.replace('/v1/workspace/','')
    if(action==='start')client=r.headers()['x-workspace-client']
    if(!client||client!==r.headers()['x-workspace-client'])errors.push('wrong client '+action)
    if(body&&action!=='start'&&(body.id!==state.id||body.epoch!==state.epoch))errors.push('stale input '+action)
    if(['frame','file'].includes(action)&&url.searchParams.get('id')!==state.id)errors.push('wrong workspace')
    if(['input','upload','command'].includes(action)&&client!==owner)errors.push('input without lease')
    if(body)requests.push([action,body])
    switch(action){
      case 'start':
        if(expired||state.state==='closed'){state.id=crypto.randomUUID();owner=undefined;state.state='idle';expired=false}
        break
      case 'state':if(expired)return json({message:'工作区已到期。'},404);break
      case 'frame':{
        frames++
        // As in Workspace.frame, share an in-flight capture. A page transition
        // can interrupt Chrome's screenshot. The UI must retry the next frame.
        pendingFrame??=driver.frame(!!owner).finally(()=>{pendingFrame=undefined})
        const jpg=await pendingFrame.catch(()=>null)
        if(!jpg)return json({message:'画面暂时不可用。'},422)
        const code=driver.viewedFrames.code(jpg)
        if(delayedFrame){
          const held=delayedFrame
          delayedFrame=undefined
          held.captured.resolve(code)
          await held.send.promise
        }
        return route.fulfill({contentType:'image/jpeg',headers:code?{'X-Nexus-Frame':code}:{},body:jpg})
      }
      case 'input':
        if(body.frame&&!await driver.acceptsFrame(body.frame,body.input))return json({message:'画面已变化，请核对后再操作。'},409)
        await driver.input(body.input)
        break
      case 'command':
        if(body.command==='blocked')return json({message:'命令超出可用范围。'},422)
        state.terminal+='$ '+body.command+'\n/work\n'
        state.steps.push({id:1,title:'执行命令',detail:'查看当前工作路径',at:Date.now()})
        break
      case 'file':return route.fulfill({contentType:'application/octet-stream',body:docs.get(url.searchParams.get('name'))})
      case 'upload':docs.set(body.name,Buffer.from(body.base64,'base64').toString());break
      case 'control':
        driver.viewedFrames.clear()
        state.epoch++
        if(body.op==='take'){owner=client;state.state='paused'}
        if(body.op==='release'){owner=undefined;state.state='idle'}
        if(body.op==='close'){owner=undefined;state.state='closed'}
        if(body.op==='stop'){state.running=false;setTimeout(()=>finishJob?.(),250)}
        break
      default:errors.push('unknown route '+path);return route.abort()
    }
    return json({...state,...await driver.viewport(),owner:owner?'human':'agent',mine:owner===client,
      files:Array.from(docs,([name,text])=>({name,size:Buffer.byteLength(text),version:name+':'+text}))})
  })
  const p=await host.newPage()
  p.on('pageerror',e=>errors.push(e.message))
  p.setDefaultTimeout(5500)
  const btn=name=>p.getByRole('button',{name,exact:true})
  const message=p.getByLabel('给管家发消息')
  const send=async text=>{await message.fill(text);await btn('发送消息').click()}
  const frame=p.locator('.ws-screen canvas')
  const interactive=()=>p.locator('.ws-screen.interactive').waitFor()
  const screen=async width=>{
    await p.setViewportSize({width,height:805})
    await p.waitForTimeout(100)
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
  }
  await p.goto(origin+'/#/assistant')
  await message.fill('不要打开 https://example.com')
  assert.equal(await btn('切换到电脑模式').count(),0)
  await send('拟回访邮件')
  await btn('编辑').click()
  await p.getByLabel('编辑文稿').fill('仅在普通对话内使用的手工修改')
  await btn('完成编辑').click()
  await p.getByLabel('选择资料来源').selectOption('meeting')
  assert.equal(requests.length,0)
  assert.equal(messages[0].computer,undefined)
  await btn('使用电脑').click()
  await btn('接管').waitFor()
  assert.match(await p.locator('#nx-codex-scope').innerText(),/页面和工具结果.*Codex.*账户额度/)
  assert.match(p.url(),/#\/assistant\?computer=1$/)
  assert.match(client,/^[0-9a-f-]{36}$/i)
  await send('读取页面')
  await p.getByText('已查看页面。').waitFor()
  assert.deepEqual(messages[1].computer,{id:state.id,client})
  assert.equal(messages[1].source,'auto')
  assert.ok(!Object.hasOwn(messages[1],'edited'))
  await p.locator('.nx-evidence summary').last().click()
  await p.getByText('查看原始依据').last().waitFor()
  await btn('新对话').click()
  await btn('清空并开始').click()
  await p.locator('.nx-examples button').first().tap()
  assert.match(await message.inputValue(),/example\.txt/)
  assert.equal(messages.length,2)
  await frame.tap()
  assert.equal(requests.filter(([k])=>k==='input').length,0)
  await btn('接管').click()
  await interactive()
  const manualAddress=p.getByLabel('网页地址')
  const beforePrivate=requests.filter(([k])=>k==='input').length
  await manualAddress.fill('https://meeting.tencent.com/dm/test?pwd=DummyOnly')
  await manualAddress.press('Enter')
  await p.getByText(/请在会议管家/).waitFor()
  assert.equal(requests.filter(([k])=>k==='input').length,beforePrivate,'meeting invite must remain outside the desk transport')
  await manualAddress.press('Escape')
  await btn('关闭工作区提示').click()
  await btn('收起工作区').click()
  await p.waitForTimeout(450)
  const before=frames
  await p.waitForTimeout(700)
  assert.equal(frames,before,'hidden browser must stop JPEG requests')
  assert.ok(await btn('发送消息').isDisabled())
  await btn('查看电脑').click()
  await interactive()
  assert.equal(requests.filter(([k])=>k==='start').length,1)
  const firstOwner=owner
  await p.reload()
  await p.getByText('其他窗口接管中',{exact:true}).waitFor()
  assert.notEqual(client,firstOwner)
  await btn('接管').click()
  await btn('在这里接管').click()
  await interactive()
  await screen(375)
  await btn('查看电脑').tap()
  await interactive()
  const local=await frame.boundingBox(),search=target.getByRole('searchbox'),box=await search.boundingBox()
  const position={x:(box.x+30)*local.width/1120,y:(box.y+box.height/2)*local.height/720}
  // Deliver a valid JPEG after the remote page has already reloaded at
  // the same URL. Hold the next one until the old gesture is checked.
  const oldFrame=holdNextFrame()
  const oldCode=await oldFrame.captured.promise
  assert.ok(oldCode)
  await target.reload()
  await target.evaluate(()=>{document.addEventListener('click',()=>{document.body.dataset.clicked='yes'})})
  const fresh=holdNextFrame()
  oldFrame.send.resolve()
  const freshCode=await fresh.captured.promise
  assert.ok(freshCode&&freshCode!==oldCode)
  try{
    const posted=p.waitForRequest(r=>r.url().endsWith('/v1/workspace/input')&&r.postDataJSON().input.type==='click')
    await frame.tap({position})
    assert.equal((await posted).postDataJSON().frame,oldCode)
    await p.getByText(/画面已变化，请核对后再操作/).waitFor()
    assert.equal(await target.evaluate(()=>document.body.dataset.clicked),undefined)
    await btn('关闭工作区提示').tap()
  }finally{fresh.send.resolve()}
  const displaying=holdNextFrame()
  await displaying.captured.promise
  // The next reload happens between mouse-down and mouse-up. Even if the
  // replacement JPEG is already visible, keep the gesture and text draft
  // with the original document. Nothing should reach the new search box.
  const typing=p.getByLabel('网页输入文字')
  await typing.fill('上一页的输入')
  const area=await frame.boundingBox()
  await p.mouse.move(area.x+position.x,area.y+position.y)
  await p.mouse.down()
  await target.reload()
  await target.evaluate(()=>document.addEventListener('click',()=>{document.body.dataset.clicked='yes'}))
  const replacement=holdNextFrame()
  displaying.send.resolve()
  const replacementCode=await replacement.captured.promise
  assert.ok(replacementCode&&replacementCode!==freshCode)
  const latest=holdNextFrame()
  replacement.send.resolve()
  await latest.captured.promise
  try{
    for(const kind of ['click','text']){
      const posted=p.waitForRequest(r=>r.url().endsWith('/v1/workspace/input')&&r.postDataJSON().input.type===kind)
      if(kind==='click')await p.mouse.up()
      else await btn('输入').tap()
      assert.equal((await posted).postDataJSON().frame,freshCode)
      await p.getByText(/画面已变化，请核对后再操作/).waitFor()
      await btn('关闭工作区提示').tap()
    }
    assert.equal(await target.evaluate(()=>document.body.dataset.clicked),undefined)
    assert.equal(await typing.inputValue(),'上一页的输入')
    assert.equal(await search.inputValue(),'')
  }finally{latest.send.resolve()}
  await frame.tap({position})
  await p.getByLabel('网页输入文字').fill('查询测试')
  await btn('输入').tap()
  await p.waitForFunction(()=>!document.querySelector('[aria-label="网页输入文字"]').value)
  assert.equal(await search.inputValue(),'查询测试')
  for(const kind of ['click','text']){
    const action=requests.findLast(([key,body])=>key==='input'&&body.input.type===kind)?.[1]
    assert.ok(action?.frame,kind+' must be sent with the viewed frame')
  }
  await btn('回车').tap()
  await target.waitForURL(url=>url.origin+url.pathname===searchUrl)
  assert.deepEqual(queries,['查询测试'])
  await btn('文件').tap()
  await p.getByText('样本.txt',{exact:true}).tap()
  await p.getByText('<b>原始文本</b>').waitFor()
  const download=p.waitForEvent('download')
  await btn('下载').tap()
  assert.equal((await download).suggestedFilename(),'样本.txt')
  await btn('返回文件列表').tap()
  await p.locator('.ws input[type=file]').setInputFiles({name:'数据.csv',mimeType:'text/csv',buffer:Buffer.from('示例,2')})
  await p.getByText('数据.csv',{exact:true}).waitFor()
  assert.equal(docs.get('数据.csv'),'示例,2')
  await btn('终端').tap()
  await p.getByLabel('输入终端命令').fill('blocked')
  await btn('执行').tap()
  await p.getByText('命令超出可用范围。').waitFor()
  await btn('关闭工作区提示').tap()
  await btn('pwd').tap()
  await btn('执行').tap()
  await p.getByText(/\/work/).waitFor()
  await btn('交还管家').tap()
  await btn('接管').waitFor()
  await btn('返回对话').tap()
  for(const width of [320,390,768,1021,1280])await screen(width)
  await send('等待停止')
  await btn('停止').waitFor()
  await btn('停止生成').click()
  await p.getByText(/已停止电脑任务/).waitFor()
  assert.equal(state.running,false)
  state.state='error'
  state.status='工作区连接中断'
  await p.getByText('暂不可用',{exact:true}).waitFor()
  await p.locator('.ws-now').click()
  await p.getByText('查看当前工作路径').waitFor()
  await btn('终端').click()
  await p.getByText(/\/work/).waitFor()
  await btn('文件').click()
  assert.ok(await btn('下载 样本.txt').isDisabled())
  expired=true
  await p.getByText('工作区尚未启动').waitFor()
  assert.ok(await btn('发送消息').isDisabled(),'stale workspace must not be submitted')
  await btn('启动工作区').click()
  await btn('接管').waitFor()
  await btn('销毁工作区').click()
  await btn('取消').click()
  assert.notEqual(state.state,'closed')
  await btn('销毁工作区').click()
  await btn('确认销毁').click()
  await p.getByText('工作区已销毁',{exact:true}).waitFor()
  assert.ok(await btn('发送消息').isDisabled())
  // The durable desktop keeps edits across panels, never a pending approval.
  state.persistent=true
  await btn('启动工作区').click()
  await btn('文件').click()
  await btn('接管').click()
  await p.getByText('样本.txt',{exact:true}).click()
  await btn('编辑').click()
  const editor=p.getByLabel('编辑文件内容')
  await editor.fill('只在这个桌面修改')
  await btn('过程').click()
  await btn('文件').click()
  assert.equal(await editor.inputValue(),'只在这个桌面修改')
  await btn('更新文件').click()
  await btn('确认更新').waitFor()
  owner='another-tab';state.epoch++
  await p.getByText('其他窗口接管中',{exact:true}).waitFor()
  assert.ok(!await btn('确认更新').isVisible())
  assert.ok(await editor.isDisabled())
  await btn('终端').click()
  docs.set('样本.txt','另一个窗口保存了新版本')
  await btn('接管').click()
  await btn('在这里接管').click()
  await btn('文件').click()
  await p.getByText('文件版本已变化，请重新打开').waitFor()
  assert.equal(await editor.inputValue(),'只在这个桌面修改')
  assert.ok(await btn('更新文件').isDisabled())
  assert.ok(!requests.some(([action])=>action==='edit'))
  await btn('返回文件列表').click()
  await btn('新建').click()
  await p.getByLabel('新文件名').fill('本地备注.txt')
  await editor.fill('尚未保存')
  await btn('浏览器').click()
  await btn('文件').click()
  assert.equal(await p.getByLabel('新文件名').inputValue(),'本地备注.txt')
  assert.equal(await editor.inputValue(),'尚未保存')
  await btn('过程').click()
  await btn('关闭临时桌面').click()
  await btn('确认关闭').click()
  await btn('启动工作区').click()
  await btn('文件').click()
  await p.getByText('我的文件',{exact:true}).waitFor()
  assert.equal(await editor.count(),0)
  assert.ok(!docs.has('本地备注.txt'))
  // A direct browser request in a paired local chat opens the same desk as
  // manual mode. Typing, negation and choosing “仅对话” must never navigate.
  await btn('切回普通对话').click()
  chat.engine.state='error' // A temporary model error does not require retry for navigation.
  await p.reload()
  await message.waitFor()
  const beforeWeb=messages.length
  const startsBefore=requests.filter(([op])=>op==='start').length
  const source=p.getByLabel('选择资料来源')
  const targetText='开网页搜bilibili'
  await message.fill('不要开网页搜bilibili')
  assert.equal(await p.locator('.nx-web-intent').count(),0)
  await source.selectOption('general')
  await message.fill(targetText)
  assert.equal(await p.locator('.nx-web-intent').count(),0)
  assert.ok(await btn('发送消息').isDisabled())
  await source.selectOption('auto')
  await p.locator('.nx-web-intent').waitFor()
  assert.match(await p.locator('.nx-web-intent').innerText(),/www\.bilibili\.com/)
  await btn('改用百度搜索').click()
  assert.equal(await message.inputValue(),'用百度搜 bilibili')
  assert.match(await p.locator('.nx-web-intent').innerText(),/通过百度搜索/)
  await message.fill(targetText)
  assert.ok(await btn('发送消息').isEnabled())
  assert.match(await p.locator('#nx-codex-scope').innerText(),/不调用 Codex/)
  assert.equal(requests.filter(([op])=>op==='start').length,startsBefore)
  assert.equal(messages.length,beforeWeb)
  await message.press('Control+Enter')
  await frame.waitFor()
  await btn('接管').waitFor()
  assert.match(p.url(),/#\/assistant\?computer=1$/)
  assert.equal(messages.length,beforeWeb+1)
  assert.equal(messages.at(-1).computer.client,client)
  assert.equal(messages.at(-1).source,'auto')
  assert.ok(!Object.hasOwn(messages.at(-1),'edited'))
  await btn('接管').click()
  await btn('交还管家').waitFor()
  await btn('切回普通对话').click()
  await message.fill(targetText)
  assert.ok(await btn('发送消息').isDisabled())
  await btn('查看工作区').click()
  await btn('交还管家').click()
  await btn('接管').waitFor()
  await btn('文件').click()
  await btn('切回普通对话').click()
  await screen(390)
  await send(targetText)
  await frame.waitFor()
  await btn('返回对话').click()
  await message.waitFor()
  assert.equal(messages.length,beforeWeb+2)
  assert.deepEqual(messages.at(-1).computer,{id:state.id,client})
  await btn('切回普通对话').click()
  await screen(1240)
  await message.fill('搜索机械臂，打开第一条并总结')
  assert.match(await p.locator('.nx-web-intent').innerText(),/第 1 条.*Codex/)
  assert.match(await p.locator('#nx-codex-scope').innerText(),/标题.*可见.*Codex/)
  assert.ok(await btn('发送消息').isDisabled(),'summary needs a working model')
  await btn('仅对话').click()
  assert.equal(await p.locator('.nx-web-intent').count(),0)
  await source.selectOption('auto')
  await message.fill('打开网页，搜bilibili，然后打开第一条并读取标题和正文')
  assert.match(await p.locator('.nx-web-intent').innerText(),/通过百度搜索.*第 1 条.*读取/)
  assert.equal(await btn('改用百度搜索').count(),0)
  assert.ok(await btn('发送消息').isEnabled())
  assert.match(await p.locator('#nx-codex-scope').innerText(),/不调用 Codex/)
  await btn('发送消息').click()
  await btn('接管').waitFor()
  await btn('切回普通对话').click()
  await message.fill('打开第二条并读取正文')
  assert.match(await p.locator('.nx-web-intent').innerText(),/第 2 条/)
  await btn('发送消息').click()
  await btn('接管').waitFor()
  assert.equal(messages.length,beforeWeb+4)
  assert.deepEqual(messages.at(-1).computer,{id:state.id,client})
  await send('在 B 站搜机械臂')
  await btn('打开第 2 条').waitFor()
  assert.equal(await btn('打开第 3 条').count(),0)
  const sent=messages.length
  await btn('打开第 1 条').click()
  assert.equal(await message.inputValue(),'打开第 1 条')
  assert.equal(messages.length,sent,'the result suggestion must not dispatch a click')
  await message.fill('再搜一下机械臂维护')
  assert.match(await p.locator('.nx-web-intent').innerText(),/B 站.*机械臂维护/)
  assert.deepEqual(errors,[])
  console.log('PASS  offline workspace UI, real JPEG and pointer control, opt-in, file drafts, takeover, stale versions, terminal, reload, stop and expiry')
}finally{
  await Promise.all(browser.contexts().map(c=>c.unrouteAll({behavior:'ignoreErrors'})))
  await browser.close()
}
