// Starts only disposable local services. Codex fixture supports login status only.
import {access,mkdir,mkdtempDisposable,writeFile,readFile} from 'node:fs/promises'
import {createServer} from 'node:net'
import {once} from 'node:events'
import {spawn} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {resolve} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {chromium} from 'playwright'
import assert from 'node:assert/strict'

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
    let fileOnly=false,startFail=false,denyProbe=false
    await ctx.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url())
      if(url.origin!==root){errors.push('External request');return route.abort()}
      if(req.method()==='POST')posts.push(url.pathname)
      // Only the single deliberate, genuinely unpaired request may reach
      // /send. No real browser task, model request, or outbound navigation.
      if(url.pathname==='/v1/chat/send'&&(!codex||!denyProbe||(await ctx.cookies(req.url())).some(c=>c.name.startsWith('nexus_chat_')))||
        /^\/v1\/workspace\/(task|input|form)$/.test(url.pathname)){
        errors.push('Unexpected task')
        return route.abort()
      }
      if(url.pathname==='/v1/chat/send')denyProbe=false
      if(url.pathname==='/v1/workspace/start'&&startFail)return route.fulfill({status:503,json:{message:'测试启动失败'}})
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
    await run({p,pair,btn,field,posts,go,fit,install,expire,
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
await isolated(true,async({p,pair,btn,field,go,fit,install,posts,fileOnly,startFail,expire})=>{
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
  await issue.locator('summary').click()
  assert.match(await issue.innerText(),/原工作区.*一次性链接 90 秒/s)
  const preview=(await p.title()).includes('独立预览')
  assert.equal(await issue.locator('code').innerText(),preview?'NEXUS_PREVIEW_PORT='+new URL(p.url()).port+' npm run codex:preview':'npm run codex')
  await fit('unpaired',320)
  await issue.locator('summary').click()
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
  await btn('仅对话').click()
  assert.equal(await intent.count(),0)
  await p.getByLabel('选择资料来源').selectOption('auto')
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
  // Inject only the missing-browser flag on top of the real local state.
  // File commands stay available. Restarts always require a user gesture.
  fileOnly(true)
  await p.locator('.ws').getByText('浏览器暂不可用',{exact:true}).waitFor()
  assert(await send.isDisabled())
  assert.equal(await intent.count(),0)
  await fit('no-browser')
  await field.fill('在终端运行 calc 125*8')
  assert(await send.isEnabled())
  await field.fill(text)
  await field.press('Control+Enter')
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
  await expire()
  const stale=p.waitForResponse(r=>r.url().endsWith('/v1/chat/send'))
  await send.press('Enter')
  assert.equal((await stale).status(),403)
  await review.click()
  assert.equal(await p.locator('#desk-address').inputValue(),home)
  assert.equal(sent(posts),2)
})
console.log('PASS  ordinary, unpaired, missing CLI, paired preview, actual 403, reconnect, browser unavailable, explicit workspace restart, draft and mobile review')
