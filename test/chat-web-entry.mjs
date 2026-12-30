// Starts only disposable local services. Codex fixture supports login status only.
import {access,mkdir,mkdtempDisposable,writeFile,readFile} from 'node:fs/promises'
import {currentSource,openChatMenu,selectSource} from './chat-menu.mjs'
import {createServer} from 'node:net'
import {once} from 'node:events'
import {spawn} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {resolve} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {chromium} from 'playwright'
import assert from 'node:assert/strict'
import {useLegacyDesktopSession} from './fixtures/legacy-desktop-session.mjs'

async function isolated(codex,run){
  const out='.local/research-check'
  await mkdir(out,{recursive:true})
  const build=process.env.NEXUS_UI_DIR ?? 'dist'
  await access(build+'/index.html')
  await using dir=await mkdtempDisposable('.local/join-browser-')
  const bin=resolve(dir.path,'login-check.cjs'),calls=resolve(dir.path,'calls')
  const install=()=>writeFile(bin,'#!'+process.execPath+'\n'+
    "require('node:fs').appendFileSync(__dirname+'/calls',process.argv.slice(2).join(' ')+'\\n')\n"+
    "process.exit(process.argv.slice(2).join(' ')==='login status'?0:1)\n",{mode:0o700,flag:'wx'})
  const reserve=createServer()
  reserve.listen(0,'127.0.0.1')
  await once(reserve,'listening')
  const port=reserve.address().port
  await new Promise(resolve=>reserve.close(resolve))
  assert(![4321,4322,4332,17880,17881].includes(port))
  const root='http://127.0.0.1:'+port
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.startsWith('NEXUS_')))
  const service=spawn(process.execPath,['server/main.ts'],{stdio:['ignore','inherit','inherit'],env:{
    ...env,NEXUS_PORT:String(port),NEXUS_UI_DIR:build,NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_DATA_DIR:dir.path,NEXUS_LIVE_MODEL:'0',
    NEXUS_CODEX_CHAT:codex?'1':'0',NEXUS_CODEX_BIN:bin
  }})
  const closed=once(service,'exit')
  let browser
  try{
    for(let i=0;i<180;i++){
      if(service.exitCode!==null)throw Error('Test service exited.')
      if(await access(dir.path+'/service.json').then(()=>true,()=>false))break
      await wait(250)
    }
    const instance=JSON.parse(await readFile(dir.path+'/service.json','utf8'))
    assert.equal(instance.pid,service.pid)
    browser=await chromium.launch({channel:'chrome'}).catch(()=>chromium.launch())
    const ctx=await browser.newContext({locale:'zh-CN',timezoneId:'Asia/Shanghai',viewport:{width:1350,height:880},permissions:[],serviceWorkers:'block'})
    const p=await ctx.newPage(),errors=[],posts=[]
    p.setDefaultTimeout(8500)
    p.on('pageerror',e=>errors.push(e.message))
    let fileOnly=false,startFail=false,stateFail=0,denyProbe=false,failedSend
    const badAddress='https://example.org/broken-link'
    const holdFailure=()=>{
      const gate=Promise.withResolvers()
      failedSend=async route=>{
        await gate.promise
        await route.fulfill({status:503,json:{message:'网页测试任务未完成。'}}).catch(()=>{})
      }
      return gate.resolve
    }
    await ctx.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url())
      if(url.origin!==root){errors.push('External request');return route.abort()}
      if(req.method()==='POST')posts.push(url.pathname)
      // Reject only this deliberately edited address, before the service
      // can navigate. No other workspace input may leave this test page.
      if(url.pathname==='/v1/workspace/input'&&req.postDataJSON()?.input?.type==='navigate'&&
        req.postDataJSON().input.url===badAddress)
        return route.fulfill({status:422,json:{message:'无法核对目标地址，请检查网址。'}})
      if(url.pathname==='/v1/chat/send'&&failedSend){
        const simulate=failedSend
        failedSend=undefined
        return simulate(route)
      }
      // Only deliberate, genuinely unpaired requests may reach /send.
      // No real browser task, model request, or outbound navigation.
      if(url.pathname==='/v1/chat/send'&&(!codex||!denyProbe||(await ctx.cookies(req.url())).some(c=>c.name.startsWith('nexus_chat_')))||
        /^\/v1\/workspace\/(task|input|form)$/.test(url.pathname)){
        errors.push('Unexpected task')
        return route.abort()
      }
      if(url.pathname==='/v1/chat/send')denyProbe=false
      if(url.pathname==='/v1/workspace/start'&&startFail)return route.fulfill({status:503,json:{message:'测试启动失败'}})
      if(url.pathname==='/v1/workspace/state'&&stateFail)return route.fulfill({status:stateFail,json:{message:'暂时无法读取测试工作区。'}})
      if(fileOnly&&/^\/v1\/workspace\/(start|state)$/.test(url.pathname)){
        const response=await route.fetch()
        if(response.ok()){
          const data=await response.json()
          Object.assign(data,{fileOnly:true,isolation:'本机独立工作区 · 持久文件 · 浏览器未连接'})
          return route.fulfill({response,json:data})
        }
        return route.fulfill({response})
      }
      return route.continue()
    })
    // Paired cases exercise the old /chat/send + autoBrowser contract.
    if(codex)await useLegacyDesktopSession(ctx,root)
    const pair=async()=>{
      const ticket=randomBytes(24).toString('hex')
      await writeFile(resolve(dir.path,'.codex-pair-'+instance.instance+'-'+ticket),'',{mode:0o600,flag:'wx'})
      // A new tab (the launcher) renews the cookie in this browser, without
      // navigating away from the original tab or copying the user's prompt.
      const opened=await ctx.newPage()
      try{
        await opened.goto(root+'/codex-pair/'+ticket)
        await opened.waitForURL(root+'/#/assistant')
        await opened.getByLabel('给管家发消息',{exact:true}).waitFor()
        assert.equal((await ctx.request.get(root+'/codex-pair/'+ticket,{maxRedirects:0})).status(),404)
      }finally{await opened.close()}
      assert.equal((await ctx.cookies(root+'/v1/chat')).filter(c=>c.name.startsWith('nexus_chat_')).length,1)
    }
    const btn=name=>p.getByRole('button',{name,exact:true})
    const field=p.getByLabel('给管家发消息',{exact:true})
    const go=async(path='assistant')=>{await p.goto(root+'/#/'+path);await field.waitFor()}
    const fit=async(name,width=1350)=>{
      await p.setViewportSize({width,height:width<640?620:880})
      await p.screenshot({path:out+'/chat-entry-'+name+'.png',animations:'disabled'})
      assert.deepEqual(await p.evaluate(()=>[document.documentElement,...document.querySelectorAll('.nx-chat,.nx-editor,.nx-model-issue,.nx-web-intent,.nx-toolbar,.nx-box,.nx-controls,.ws,.live-page')]
        .filter(n=>n.scrollWidth>n.clientWidth+1).map(n=>n.className)),[],name+' overflow')
    }
    const expire=async()=>{
      await ctx.clearCookies({name:/^nexus_chat_/})
      assert.equal((await ctx.cookies(root+'/v1/chat/send')).filter(c=>c.name.startsWith('nexus_chat_')).length,0)
      denyProbe=true
    }
    await run({p,pair,btn,field,posts,go,fit,install,expire,badAddress,holdFailure,stateFail:value=>{stateFail=value},
      fileOnly:value=>{fileOnly=value},startFail:value=>{startFail=value}})
    assert.deepEqual(errors,[])
    if(codex)assert.equal(await readFile(calls,'utf8'),'login status\n')
  }finally{
    await browser?.close()
    if(service.exitCode===null)service.kill('SIGTERM')
    await closed
  }
}

const text='打开网页搜 bilibili'
const home='https://www.bilibili.com/'
const sent=posts=>posts.filter(p=>p==='/v1/chat/send').length
await isolated(false,async({p,btn,field,go,fit,fileOnly,posts})=>{
  await go()
  await field.fill(text)
  assert(await btn('发送消息').isDisabled())
  await field.press('Control+Enter')
  assert.match(await p.locator('.nx-foot').innerText(),/仅带入网址.*开始核阅.*网站/)
  await fit('ordinary',320)
  await btn('转到网页核阅').press('Enter')
  assert.equal(await p.locator('#desk-address').inputValue(),home)
  await btn('开始核阅').waitFor()
  // Even a fully authorized standalone reviewer cannot use an absent browser.
  fileOnly(true)
  const unavailable=btn('浏览器暂不可用')
  await unavailable.waitFor()
  assert(await unavailable.isDisabled())
  assert.equal(await p.locator('#desk-address').inputValue(),home)
  await fit('ordinary-files',375)
  assert.equal(sent(posts),0)
})
await isolated(true,async({p,pair,btn,field,go,fit,install,posts,fileOnly,startFail,expire,badAddress,stateFail,holdFailure})=>{
  const send=btn('发送消息'),intent=p.locator('.nx-web-intent'),issue=p.locator('.nx-model-issue')
  const verify=btn('重新检查'),review=btn('转到网页核阅'),status=p.locator('.nx-engine')
  const direct=async()=>{
    await intent.getByText(/发送后直接打开 www\.bilibili\.com/).waitFor()
    assert(await send.isEnabled())
    assert.match(await p.locator('#nx-codex-scope').innerText(),/不调用 Codex/)
    assert.equal(await field.inputValue(),text)
  }
  await go()
  await field.fill(text)
  await status.getByText('此浏览器未配对').waitFor()
  assert(await send.isDisabled())
  await review.waitFor()
  // Never open the host's default browser. An accepted request does not
  // authorize this tab until the new browser actually redeems the ticket.
  let pairingRequest
  await p.route('**/v1/chat/pair-local',route=>{
    pairingRequest=route.request()
    return route.fulfill({json:{opened:true}})
  })
  await btn('在本机重新配对').click()
  await issue.getByText(/请查看默认浏览器/).waitFor()
  assert.equal(pairingRequest.method(),'POST')
  assert.equal((await pairingRequest.allHeaders()).origin,new URL(p.url()).origin)
  assert.deepEqual(pairingRequest.postDataJSON(),{to:'assistant'})
  assert.doesNotMatch(await issue.innerText(),/npm run|\.command/)
  assert(await send.isDisabled())
  assert.equal(await field.inputValue(),text)
  await fit('unpaired',320)
  await field.fill('用百度搜 bilibili')
  assert.equal(await intent.count(),0,'no promise or partial handoff while unpaired')
  assert(await send.isDisabled())
  await fit('unpaired-baidu',320)
  await field.fill(text)

  // Pairing succeeds even when the separate CLI executable is missing.
  await pair()
  await verify.click()
  await issue.getByText(/请检查本机 Codex 是否已安装并登录/).waitFor()
  assert.equal(await field.inputValue(),text)
  await review.waitFor()
  await fit('missing-cli',320)
  await install()
  await verify.click()
  await status.getByText('联网就绪').waitFor()
  await direct()
  await fit('paired',320)
  await btn('改用百度搜索').click()
  assert.equal(await field.inputValue(),'用百度搜 bilibili')
  assert.match(await intent.innerText(),/通过百度搜索/)
  await field.fill(text)
  await selectSource(p,'general')
  assert.equal(await intent.count(),0)
  await selectSource(p,'auto')
  await direct()
  assert(!posts.includes('/v1/workspace/start'))
  assert.equal(sent(posts),0)

  // Revoke between preview and send, then verify the real 403, recovery,
  // exact text retention and no replay under the renewed grant.
  await expire()
  const denied=p.waitForResponse(r=>r.url().endsWith('/v1/chat/send'))
  await send.click()
  assert.equal((await denied).status(),403)
  await status.getByText('此浏览器未配对').waitFor()
  await review.waitFor()
  assert.equal(await field.inputValue(),text)
  assert(await send.isDisabled())
  assert.equal(await btn('改用百度搜索').count(),0)
  assert.doesNotMatch(await p.locator('.nx-chat').innerText(),/发送后直接打开|Codex 未配置/)
  await fit('expired',320)
  await fit('expired-desktop')
  await pair()
  await verify.click()
  await direct()
  assert.equal(sent(posts),1)
  // Drafts belong to the current handover, even on mobile where switching
  // back to chat necessarily hides the live browser and its frames.
  const address=p.getByLabel('网页地址',{exact:true}),typing=p.getByLabel('网页输入文字',{exact:true})
  const manual=()=>posts.filter(path=>path==='/v1/workspace/input').length
  await btn('接管').click()
  await btn('交还管家').waitFor()
  assert.ok(await send.isDisabled())
  await typing.fill('尚未发送的文字')
  await address.fill(badAddress)
  await btn('打开网址').click()
  await p.locator('.ws-notice').getByText(/请检查网址/).waitFor()
  assert.equal(await address.inputValue(),badAddress)
  await btn('重新读取工作区').click()
  await p.setViewportSize({width:390,height:720})
  await btn('查看工作区').waitFor()
  assert.equal(await field.inputValue(),text)
  assert.equal(await intent.count(),0)
  await btn('查看工作区').click()
  await p.locator('.ws-screen.interactive').waitFor()
  await fit('handover',390)
  await btn('返回对话').click()
  await btn('查看工作区').click()
  await p.locator('.ws-screen.interactive').waitFor()
  assert.equal(await typing.inputValue(),'尚未发送的文字')
  assert.equal(await address.inputValue(),badAddress)
  await btn('过程').click()
  await btn('浏览器').click()
  assert.equal(await typing.inputValue(),'尚未发送的文字')
  assert.equal(await address.inputValue(),badAddress)
  assert.equal(manual(),1)
  await btn('交还管家').click()
  await btn('接管').click()
  await typing.waitFor()
  assert.equal(await typing.inputValue(),'')
  assert.notEqual(await address.inputValue(),badAddress)
  await btn('交还管家').click()
  await btn('接管').waitFor()
  await btn('返回对话').click()
  await direct()
  // Losing the local heartbeat must also retire the hidden desk controls.
  // An identical later snapshot can make the preview usable, never replay it.
  stateFail(503)
  await p.locator('.nx-alert').getByText(/工作区状态.*重连/).waitFor()
  assert.ok(await send.isDisabled())
  assert.equal(await intent.count(),0)
  await field.press('Control+Enter')
  assert.equal(sent(posts),1)
  await fit('offline',320)
  await btn('切回普通对话').click()
  await selectSource(p,'general')
  assert.ok(await send.isEnabled(),'plain chat remains independent of the workspace')
  assert.equal(await p.locator('.nx-alert').count(),0)
  assert.equal(await field.inputValue(),text)
  await selectSource(p,'auto')
  assert.ok(await send.isDisabled())
  stateFail(0)
  await direct()
  // When a separate desktop is available, this opens the web workspace.
  const entry=await btn('云电脑').count()?'网页工作区':'使用电脑'
  if(entry==='网页工作区')await openChatMenu(p)
  await btn(entry).click()
  await p.setViewportSize({width:1350,height:880})
  await btn('接管').waitFor()
  assert.equal(manual(),1)
  assert.equal(sent(posts),1)
  // Inject only the missing-browser flag on top of the real local state.
  // File commands stay available. Restarts always require a user gesture.
  fileOnly(true)
  await p.locator('.ws').getByText('浏览器暂不可用',{exact:true}).waitFor()
  assert.match(await p.locator('.ws-empty').innerText(),/Chrome|Chromium/)
  assert(await send.isDisabled())
  assert.equal(await intent.count(),0)
  await fit('no-browser')
  await field.fill('在终端运行 calc 125*8')
  assert(await send.isEnabled())
  await field.fill(text)
  await field.press('Control+Enter')
  assert.equal(sent(posts),1)
  await btn('关闭桌面').click()
  await btn('取消').click()
  assert.equal(await field.inputValue(),text)
  assert.equal(sent(posts),1)
  await btn('关闭临时桌面').click()
  await btn('确认关闭').click()
  await btn('启动工作区').waitFor()
  fileOnly(false)
  assert(await send.isDisabled())
  assert.equal(await field.inputValue(),text)
  startFail(true)
  await btn('启动工作区').click()
  await p.locator('.nx-alert').getByText(/未连接工作区/).waitFor()
  await fit('failed',320)
  assert(await send.isDisabled())
  await btn('查看工作区').click()
  startFail(false)
  await btn('启动工作区').click()
  await btn('接管').waitFor()
  await btn('返回对话').click()
  await direct()
  await fit('restored',320)
  assert.equal(sent(posts),1)
  // A closed/expired desk needs an explicit start. Neither state polling
  // nor another chat message may silently create a replacement session.
  const starts=()=>posts.filter(path=>path==='/v1/workspace/start').length
  const previous=starts()
  await btn('查看电脑').click()
  await btn('接管').click()
  await typing.fill('会话失效后必须清除')
  await address.fill(badAddress)
  await btn('返回对话').click()
  stateFail(404)
  await p.locator('.nx-alert').getByText(/未连接工作区/).waitFor()
  assert.ok(await send.isDisabled())
  assert.equal(await field.inputValue(),text)
  await btn('查看工作区').click()
  await btn('启动工作区').waitFor()
  assert.equal(starts(),previous)
  stateFail(0)
  await btn('启动工作区').click()
  // The fixture exposes the original same-id workspace again, which must
  // not resurrect drafts discarded on the intervening 404.
  await typing.waitFor()
  assert.equal(await typing.inputValue(),'')
  assert.notEqual(await address.inputValue(),badAddress)
  await btn('交还管家').click()
  await btn('接管').waitFor()
  await btn('返回对话').click()
  await direct()
  assert.equal(starts(),previous+1)
  assert.equal(sent(posts),1)
  // A manual retry and a stop each preserve the intended message. A
  // pending response must never replace the user's newer draft.
  await p.setViewportSize({width:1350,height:880})
  const fail=holdFailure()
  const failed=p.waitForRequest(r=>r.url().endsWith('/v1/chat/send'))
  await send.click()
  await failed
  await btn('停止生成').waitFor()
  await field.fill('另一条尚未提交的消息')
  fail()
  await btn('核对记录').click()
  await p.getByText(/暂时没有更新/).waitFor()
  assert.equal(await field.inputValue(),'另一条尚未提交的消息')
  assert.equal(sent(posts),2)
  await btn('恢复上条提问').click()
  await direct()
  await btn('撤销替换').click()
  assert.equal(await field.inputValue(),'另一条尚未提交的消息')
  await btn('恢复上条提问').click()
  const release=holdFailure()
  const retry=p.waitForRequest(r=>r.url().endsWith('/v1/chat/send'))
  await send.click()
  await retry
  await field.fill('停止时仍要保留的草稿')
  await btn('停止生成').click()
  release()
  await p.getByText(/已停止电脑任务/).waitFor()
  assert.equal(await field.inputValue(),'停止时仍要保留的草稿')
  await btn('恢复上条提问').click()
  await btn('核对记录').click()
  await p.getByText(/暂时没有更新/).waitFor()
  await btn('撤销替换').click()
  assert.equal(await field.inputValue(),'停止时仍要保留的草稿')
  await btn('恢复上条提问').click()
  assert.equal(sent(posts),3)
  assert.equal(manual(),1)
  await direct()
  await expire()
  const stale=p.waitForResponse(r=>r.url().endsWith('/v1/chat/send'))
  await send.press('Enter')
  assert.equal((await stale).status(),403)
  await review.click()
  assert.equal(await p.locator('#desk-address').inputValue(),home)
  assert.equal(sent(posts),4)
})
await isolated(true,async({p,pair,btn,field,go,fit,install,posts})=>{
  await install()
  await pair()
  await go()
  await p.locator('.nx-engine').getByText('联网就绪').waitFor()
  const prompt='帮我看看小红书上教培的信息'
  const scope=p.locator('#nx-codex-scope')
  await field.fill('在小红书搜教培')
  assert.match(await p.locator('.nx-web-intent').innerText(),/小红书搜索「教培」/)
  await field.fill(prompt)
  assert.match(await scope.innerText(),/按需.*搜索词/)
  await fit('auto-search',320)
  await p.setViewportSize({width:1350,height:880})
  // Simulate a model that first answers directly, then selects the public
  // browser. Never make an actual model request or visit a public site.
  const requests=[],turns=[]
  await p.route('**/v1/chat/send',route=>{
    const body=route.request().postDataJSON()
    const chat={id:body.id,rev:body.rev+1,turns,engine:{provider:'codex',state:'ready',model:'Codex · 测试',detail:''}}
    requests.push(body)
    const browser=body.text===prompt&&!!body.autoBrowser
    const steps=browser?[{title:'需要核对网页',detail:'需要登录',web:{
      scope:'unread',state:'login',summary:'skipped',automatic:true,
    }}]:[]
    chat.turns.push({key:crypto.randomUUID(),text:body.text,steps,refs:[],desk:'general',kind:'answer',title:'',
      workspace:browser?'fixture':undefined,elapsed:200,model:chat.engine.model,created:new Date().toISOString(),
      output:browser?'需要登录后查看结果。':'本轮没有访问网站。'})
    const data=[...(browser?[{type:'browser'}]:[]),{type:'done',view:chat}]
    return route.fulfill({contentType:'application/x-ndjson',body:data.map(e=>JSON.stringify(e)).join('\n')})
  })
  await selectSource(p,'general')
  await btn('发送消息').click()
  await p.getByText('本轮没有访问网站。',{exact:true}).waitFor()
  assert.equal(requests[0].autoBrowser,undefined)
  assert.equal(await currentSource(p),'auto','手动限制只应影响本次提问')
  await field.fill('你好')
  await btn('发送消息').click()
  await p.getByText('本轮没有访问网站。',{exact:true}).nth(1).waitFor()
  assert.ok(requests[1].autoBrowser?.client)
  assert(!posts.includes('/v1/workspace/start'))
  await field.fill(prompt)
  await btn('发送消息').click()
  await btn('接管').waitFor()
  assert.equal(new URL(p.url()).hash,'#/assistant')
  assert.equal(await currentSource(p),'auto')
  await p.setViewportSize({width:390,height:780})
  await p.getByText('需要登录后查看结果。',{exact:true}).waitFor()
  assert.ok(requests[2].autoBrowser?.client)
  assert.equal(requests[2].computer,undefined)
  assert.equal(posts.filter(x=>x==='/v1/workspace/start').length,1)
  assert.match(await p.locator('.nx-web-status').innerText(),/Codex.*未.*摘要/)
  assert.doesNotMatch(await p.locator('.nx-web-status').innerText(),/未调用 Codex/)
})
console.log('PASS  ordinary, unpaired, missing CLI, actual 403, reconnect, browser unavailable, explicit restart, mobile takeover drafts, offline and expired desk, failed task, manual retry and stop')
