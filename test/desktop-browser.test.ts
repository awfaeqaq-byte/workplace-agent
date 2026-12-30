import test,{type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm,stat,symlink,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {once} from 'node:events'
import {syncBuiltinESMExports} from 'node:module'
import dns from 'node:dns/promises'
import net from 'node:net'
import {createServer} from 'node:http'
import {chromium,type BrowserContext} from 'playwright'
import {LocalDesktopBrowser} from '../server/desktop/browser.ts'
import {browseDesktop} from '../server/desktop/browse.ts'
import {runBrowserAgent} from '../server/desktop/agent-browser.ts'

async function setup(t:TestContext){
  const profile=await mkdtemp(join(tmpdir(),'nexus-browser-test-'))
  const browser=new LocalDesktopBrowser(profile,true)
  t.after(async()=>{
    await browser.close()
    await rm(profile,{force:true,recursive:true})
  })
  return {browser,profile}
}

test('专属浏览器 · 拒绝私有地址、凭证、文件、其他协议和已有的个人资料目录',async t=>{
  const {browser,profile}=await setup(t)
  const launch=t.mock.method(chromium,'launchPersistentContext',()=>assert.fail('不应启动'))
  for(const raw of ['file:///etc/hosts','data:text/html,hidden','javascript:alert(1)','chrome://settings',
    '127.0.0.1','192.168.1.1/path','printer.local','domain.internal','localhost','//example.org',
    'https:///example.org','example.org:3000','user:pass@example.org','example.org/?access_token=abc',
    'example.org\\other.com','example.org/a\\.b','example.org\\@other.com','www\\.127.0.0.1',
    'not a URL','http://localhost/','http://[::1]/','http://2130706433/','http://0x7f.1/',
    'http://10.1.1.1/','https://169.254.169.254/','http://printer.local/','http://domain.internal/',
    'https://a:b@example.org/','https://example.org/?access_token=abc','https://example.org:3000/']){
    await assert.rejects(browser.open(raw),/公开网页/,raw)
  }
  await assert.rejects(browser.open('不是一个网址'),/网址格式/)
  await assert.rejects(browser.open('10.1.1.1'),/私网/)
  await assert.rejects(browser.open('example.org/?ticket=private'),/凭证/)
  assert.equal(browser.connected,false)
  await assert.rejects(browser.read())
  await writeFile(join(profile,'Local State'),'已有个人资料')
  await assert.rejects(browser.open(''),/专属/)
  if(process.platform!=='win32'){
    await symlink(profile,join(profile,'link'),'dir')
    await assert.rejects(new LocalDesktopBrowser(join(profile,'link'),true).open(''),/专属/)
  }
  assert.equal(launch.mock.callCount(),0)
})

test('专属浏览器 · 默认有头启动，启动失败时隐藏底层错误并释放代理',async t=>{
  const {profile}=await setup(t)
  const browser=new LocalDesktopBrowser(profile)
  const launch=t.mock.method(chromium,'launchPersistentContext',async()=>{throw Error('敏感调试信息')})
  await assert.rejects(browser.open(''),e=>e instanceof Error&&/启动失败/.test(e.message)&&!e.message.includes('调试'))
  const [dir,options]=launch.mock.calls[0].arguments
  assert.equal(dir,profile)
  assert.equal(options?.headless,false)
  assert.equal(options?.chromiumSandbox,true)
  assert.equal(options?.serviceWorkers,'block')
  const proxy=new URL(options!.proxy!.server)
  const socket=net.connect(Number(proxy.port),proxy.hostname)
  await assert.rejects(once(socket,'connect'),{code:'ECONNREFUSED'})
  assert.equal(browser.connected,false)
})

// Exercise real Chromium, including its SOCKS handshake and redirects. Both
// DNS and the outbound dial are local fakes. Only the fixture can be reached.
const site='http://shop.example.org'
const local={timeout:35000,skip:!['linux','darwin'].includes(process.platform)}
async function fixture(t:TestContext){
  const instance=await setup(t)
  const hits:string[]=[],dials:string[]=[],lookups:string[]=[]
  const sessions:boolean[]=[]
  let html='<title>页面</title><p>内容</p>'
  const server=createServer((req,res)=>{
    hits.push(req.url!)
    if(req.url?.startsWith('/items')){
      sessions.push(req.headers.cookie==='seen=yes')
      res.setHeader('set-cookie','seen=yes; Max-Age=3600; HttpOnly; SameSite=Lax')
    }
    if(req.url==='/redirect'){
      res.writeHead(302,{location:'http://inside.example.org/private'}).end()
      return
    }
    if(req.url==='/home'){
      res.writeHead(302,{location:'/items'}).end()
      return
    }
    if(req.url==='/file'){
      res.writeHead(200,{'content-disposition':'attachment; filename="report.txt"'}).end('report')
      return
    }
    res.setHeader('content-type','text/html; charset=utf-8')
    res.end(html)
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const bound=server.address() as net.AddressInfo
  const lookup=t.mock.method(dns,'lookup',async(host:string)=>{
    lookups.push(host)
    if(host==='shop.example.org')return [{address:'93.184.216.34',family:4}]
    if(host==='inside.example.org')return [{address:'93.184.216.34',family:4},{address:'10.1.1.1',family:4}]
    return [{address:'127.0.0.1',family:4}]
  })
  const dial=t.mock.method(net,'createConnection',(options:{host:string;port:number})=>{
    dials.push(options.host+':'+options.port)
    if(options.host==='93.184.216.35'){
      const socket=new net.Socket()
      queueMicrotask(()=>socket.destroy(new Error('fixture unavailable')))
      return socket
    }
    if(options.host!=='93.184.216.34'||options.port!==80)throw Error('禁止外部网络')
    return net.connect(bound.port,'127.0.0.1')
  })
  syncBuiltinESMExports()
  t.after(()=>{
    lookup.mock.restore()
    dial.mock.restore()
    syncBuiltinESMExports()
    server.closeAllConnections()
    server.close()
  })
  const launch=chromium.launchPersistentContext.bind(chromium)
  let context:BrowserContext
  t.mock.method(chromium,'launchPersistentContext',async(...args:Parameters<typeof launch>)=>{
    assert.equal(args[1]?.headless,true)
    assert.equal(args[1]?.acceptDownloads,false)
    context=await launch(...args)
    return context
  })
  return {...instance,hits,dials,lookups,sessions,port:bound.port,show:(body:string)=>{html=body},context:()=>context}
}

test('专属浏览器 · 管家打开公开地址允许本站跳转和页面锚点，不跟随跳到其他站点的响应',local,async t=>{
  const {browser,lookups,context,hits}=await fixture(t)
  const options={agent:true,reuse:true,signal:AbortSignal.timeout(12000)}
  await browser.open(site+'/home',options)
  const page=context().pages()[0]
  assert.equal(page.url(),site+'/items')
  await browser.open(site+'/catalog#intro',options)
  assert.equal(page.url(),site+'/catalog#intro')
  await browser.open(site+'/another-tab')
  const visible=context().pages()[1]
  await browser.open(site+'/news',options)
  assert.equal(visible.url(),site+'/news')
  assert.equal(page.url(),site+'/catalog#intro')
  await assert.rejects(browser.open(site+'/redirect',options))
  assert.ok(hits.includes('/redirect'))
  assert.ok(!lookups.includes('inside.example.org'))
})

test('专属浏览器 · 地址栏补全域名且仅处理主机名中的转义点',local,async t=>{
  const {browser,context}=await fixture(t)
  await browser.open('')
  const pages:string[]=[]
  await context().route('**/*',route=>{
    if(route.request().isNavigationRequest())pages.push(route.request().url())
    return route.fulfill({contentType:'text/html',body:'<title>本地测试</title>'})
  })
  for(const value of ['www.baidu.com','www\\.baidu.com','https://www\\.baidu.com/','  example.tech/news?q=a%20b  ','http://example.org/path'])
    await browser.open(value)
  assert.deepEqual(pages,['https://www.baidu.com/','https://www.baidu.com/','https://www.baidu.com/',
    'https://example.tech/news?q=a%20b','http://example.org/path'])
})

test('专属浏览器 · 运行脚本、重启后保留登录状态、只读当前标签可见文字',local,async t=>{
  const {browser,profile,show,context,sessions}=await fixture(t)
  show(`<title>商品清单</title><h1 id="welcome"></h1>
    <p style="display:none">不可见</p><p style="opacity:0">不可见</p>
    <input value="私有字段"><textarea>私有字段</textarea><div contenteditable>私有字段</div>
    <div style="position:absolute;top:5000px">屏幕外</div>
    <script>
      welcome.textContent=localStorage.getItem('seen')==='1'?'已登录':'首次访问';
      localStorage.setItem('seen','1');
      Object.defineProperty(document,'hasFocus',{value:()=>true})
    </script>`)
  await browser.open(site+'/items?q=example#fragment')
  assert.equal(browser.connected,true)
  assert.equal((await stat(profile)).mode&0o077,0)
  assert.deepEqual(await browser.read(),{title:'商品清单',url:site+'/items',text:'首次访问'})
  const first=context().pages()[0]
  await browser.open('')
  assert.equal(context().pages().length,2)
  await assert.rejects(browser.read())
  await first.bringToFront()
  assert.equal((await browser.read()).text,'首次访问')
  await browser.close()
  assert.equal(browser.connected,false)
  await browser.open(site+'/items')
  assert.equal((await browser.read()).text,'已登录')
  assert.deepEqual(sessions,[false,true])
  await context().pages()[0].close()
  assert.equal(browser.connected,false)
  await browser.open('')
  assert.equal(browser.connected,true)
  await context().close()
  assert.equal(browser.connected,false)
  await browser.close()
})

test('专属浏览器 · 登录可手动操作，拒绝读取密码、验证码、敏感网址和浏览器内部页面',local,async t=>{
  const {browser,show,context}=await fixture(t)
  await browser.open(site+'/login')
  await assert.rejects(browser.read())
  const page=context().pages()[0]
  await page.goto(site+'/news')
  for(const html of ['<input type=password>','<input autocomplete="one-time-code">','<p>验证码 492055</p>',
    '<p>登录密码 492055</p>','<p>https://example.org/?ticket=fixture</p>',
    '<title>token=fixture</title>','<p>Bearer abcdefghijklmnopqrstuvwxyz</p>']){
    await page.setContent('<p>私人内容</p>'+html)
    await assert.rejects(browser.read(),e=>e instanceof Error&&!/私人内容|492055|fixture/.test(e.message))
  }
  await page.goto(site+'/news?ticket=test')
  await assert.rejects(browser.read())
  await page.goto(site+'/news#/login')
  await assert.rejects(browser.read())
  await page.goto('data:text/html,<title>private</title>secret')
  await assert.rejects(browser.read())
  show('<p>'+'长'.repeat(10000)+'</p>')
  await page.goto(site+'/news')
  const result=await browser.read()
  assert.ok(result.text.length>0&&result.text.length<=4000)
})

test('专属浏览器 · 遮挡内容与同一文本节点里滚动区域以外的文字不可读取',local,async t=>{
  const {browser,show,context}=await fixture(t)
  show(`<div style="height:24px;line-height:24px;white-space:pre;overflow:hidden">首行\n未滚动至此</div>
    <p style="color:transparent">透明文字</p>
    <div style="position:relative">被遮挡<span style="position:absolute;inset:0;background:white">可见</span></div>
    <button onclick="window.open('/popup')">打开弹窗</button><input type="file">`)
  await browser.open(site)
  const page=context().pages()[0]
  assert.equal((await browser.read()).text,'首行\n可见\n打开弹窗')
  const popup=page.waitForEvent('popup',{timeout:3000})
  await page.getByRole('button',{name:'打开弹窗'}).click()
  const other=await popup
  if(!other.isClosed())await other.waitForEvent('close',{timeout:3000})
  assert.equal(context().pages().length,1)
  await page.locator('input').click()
  assert.equal(await page.locator('input').inputValue(),'')
})

test('专属浏览器 · 所有连接锁定在已核验的公网 IP，拦截内网子资源、跳转和下载',local,async t=>{
  const {browser,hits,dials,lookups,show,context,port}=await fixture(t)
  show(`<p>公开内容</p><img src="http://inside.example.org/private">
    <img src="http://127.0.0.1:${port}/blocked"><script>window.open('/popup')</script>`)
  await browser.open(site+'/main')
  const page=context().pages()[0]
  await page.waitForLoadState()
  assert.equal(context().pages().length,1)
  assert.ok(lookups.includes('inside.example.org'))
  await assert.rejects(browser.open(site+'/redirect'))
  assert.ok(hits.includes('/redirect'))
  assert.ok(!hits.includes('/private')&&!hits.includes('/blocked')&&!hits.includes('/popup'))
  assert.deepEqual([...new Set(dials)],['93.184.216.34:80'])
  const download=context().waitForEvent('page').then(next=>next.waitForEvent('download',{timeout:3000}))
  await assert.rejects(browser.open(site+'/file'))
  assert.ok(await (await download).failure())
  await assert.rejects(browser.open('https://93.184.216.35/'),/网页无法打开/)
  assert.ok(dials.includes('93.184.216.35:443'))
})

// All pages and videos are generated locally. The fixture's DNS and socket
// guards remain in force even if Chromium attempts background traffic.
async function feedFixture(t:TestContext,entry='https://www.douyin.com/?recommend=1'){
  const {browser,context}=await fixture(t)
  await browser.open('')
  await context().route('**/*',r=>r.fulfill({contentType:'text/html; charset=utf-8',body:`
    <!doctype html><style>body{margin:0} video{width:100vw;height:100vh}</style>
    <video muted autoplay playsinline></video><p style="position:fixed;left:2em;bottom:0;color:white"></p>
    <script>
      const video=document.querySelector('video')
      const canvas=document.createElement('canvas')
      const pen=canvas.getContext('2d')
      setInterval(()=>{pen.fillStyle='rgb('+Date.now()%255+',30,60)';pen.fillRect(0,0,300,150)},33)
      const streams=[canvas.captureStream(25),canvas.captureStream(25)]
      const show=index=>{
        document.querySelector('p').innerText=index?'乙讲师 · 实验班秋季课程':'甲讲师 · 体验课春季招生'
        if(location.hostname==='www.douyin.com')video.dataset.awemeId=String(130000+index)
        video.srcObject=streams[index]
        video.play()
      }
      show(0)
      window.moves=[]
      addEventListener('wheel',e=>{
        moves.push(Math.sign(e.deltaY))
        if(window.stuck)video.dataset.awemeId='987654'
        else show(e.deltaY>0?1:0)
      })
      Object.defineProperty(document,'hasFocus',{value:()=>false})
      Object.defineProperty(HTMLMediaElement.prototype,'currentTime',{get:()=>0})
    </script>`}))
  const page=context().pages()[0]
  await page.goto(entry)
  await page.waitForFunction(()=>document.querySelector('video')!.readyState>=2)
  const moves=()=>page.evaluate('window.moves')
  return {page,browser,moves}
}

test('通用视频 · 已绑定页面可前后切换单个可见播放器，不把页面滚动当成换片',local,async t=>{
  const {browser,moves,page}=await feedFixture(t,'https://clips.example.org/highlights')
  const view=(await browser.frame())!.view
  const signal=AbortSignal.timeout(12000)
  assert.equal((await browser.feed('next',signal,undefined,view)).state,'wrongPage')
  assert.equal((await browser.feed('next',signal,undefined,undefined,true)).state,'wrongPage')
  assert.equal((await browser.feed('next',signal,undefined,view+'stale',true)).state,'wrongPage')
  assert.deepEqual(await moves(),[])
  const move=(action:'next'|'previous')=>browser.feed(action,signal,undefined,view,true)
  assert.deepEqual(await move('next'),{state:'playing',changed:true})
  assert.deepEqual(await move('previous'),{state:'playing',changed:true})
  await page.evaluate('window.stuck=true')
  assert.deepEqual(await move('next'),{state:'unchanged',changed:false})
  assert.deepEqual(await moves(),[1,-1,1])
})

test('通用视频 · 确认切换后沿用站点的新地址，重新绑定画面并读取新视频',local,async t=>{
  const {browser,moves,page}=await feedFixture(t,'https://clips.example.org/item1')
  const view=(await browser.frame())!.view
  await page.evaluate(()=>addEventListener('wheel',()=>history.pushState(null,'','/item2'),{once:true}))
  const ok=async()=>undefined
  const result=await runBrowserAgent(browser,{goal:'看下一条',view,first:{action:'next',target:''}},
    AbortSignal.timeout(10000),ok,ok,ok,async({page,feed})=>{
      assert.deepEqual(feed,{state:'playing',changed:true})
      assert.match(page.text,/乙讲师/)
      assert.doesNotMatch(page.text,/甲讲师/)
      return {action:'finish',target:'第二条由乙讲师介绍。'}
    })
  assert.equal(result.complete,true)
  assert.equal(page.url(),'https://clips.example.org/item2')
  assert.notEqual((await browser.frame())!.view,view)
  assert.deepEqual(await moves(),[1])
})

test('通用视频 · 验证时等待交还，单次操作不重复，没有明确播放器时不滚动',local,async t=>{
  const {browser,moves,page}=await feedFixture(t,'https://player.example.net/discover')
  const view=(await browser.frame())!.view
  const signal=AbortSignal.timeout(12000)
  await page.evaluate(()=>addEventListener('wheel',()=>document.body.insertAdjacentHTML('beforeend',
    '<dialog open>请完成安全验证</dialog>'),{once:true}))
  let holds=0
  const resumed=await browser.feed('next',signal,async()=>{
    holds++
    const gate=await browser.checkpoint(signal,view)
    assert.equal(gate?.gate,'verification')
    await page.evaluate(()=>document.querySelector('dialog')!.remove())
    return view
  },view,true)
  assert.deepEqual(resumed,{state:'playing',changed:true})
  assert.equal(holds,1)
  for(const extra of ['<input type="password">','<dialog open>操作确认</dialog>',
    '<style>video{height:100px}</style>','<style>video{width:48%}</style><video></video>']){
    await page.evaluate(html=>{
      document.querySelector('#extra')?.remove()
      document.body.insertAdjacentHTML('beforeend','<span id="extra">'+html+'</span>')
    },extra)
    assert.equal((await browser.feed('next',signal,undefined,view,true)).changed,false)
  }
  await page.evaluate(()=>{document.body.innerHTML='<p>仅有文字与链接</p>'})
  assert.deepEqual(await browser.feed('next',signal,undefined,view,true),{state:'unavailable',changed:false})
  assert.deepEqual(await moves(),[1])
})

test('抖音 · 连续浏览时先核对播放器和文案，达到指定条数才可总结',local,async t=>{
  const {browser,moves}=await feedFixture(t)
  let decisions=0
  const result=await browseDesktop(browser,{op:'browse',goal:'在抖音连续看两条视频，总结文案'},AbortSignal.timeout(10000),
    async()=>{},async()=>{},async()=>undefined,async input=>{
      decisions++
      assert.ok(!input.allowed.includes('search')&&!input.allowed.includes('click'))
      if(decisions===1){
        assert.match(input.page,/体验课/)
        assert.ok(!input.allowed.includes('finish')&&input.allowed.includes('scroll'))
        return {tool:'scroll',target:'down',value:''}
      }
      assert.match(input.page,/实验班/)
      assert.match(input.siteNotes!.join(' '),/体验课.*实验班/)
      assert.ok(input.allowed.includes('finish')&&!input.allowed.includes('scroll'))
      return {tool:'finish',target:'',value:'第一条推广春季体验课，第二条介绍秋季实验班。'}
    })
  assert.equal(result.complete,true)
  assert.match(result.reply,/2 条视频/)
  assert.equal(result.feed?.state,'playing','原对话可以继续用“下一条”')
  assert.deepEqual(await moves(),[1])
})

test('抖音 · 切换途中弹出验证，手动交还后只核对新视频，不重复滚动',local,async t=>{
  const {browser,page,moves}=await feedFixture(t)
  const signal=AbortSignal.timeout(10000)
  let holds=0
  const result=await browseDesktop(browser,{op:'browse',goal:'在抖音连续看两条视频，总结文案'},signal,
    async()=>{},async()=>{},async bound=>{
      const checkpoint=await browser.checkpoint(signal,bound)
      if(!checkpoint)return
      holds++
      assert.equal(checkpoint.gate,'verification')
      await page.evaluate(()=>document.querySelector('dialog')!.remove())
      const view=(await browser.frame())!.view
      assert.ok(await checkpoint.cleared(view))
      return view
    },async input=>{
      if(input.allowed.includes('scroll')){
        await page.evaluate(()=>addEventListener('wheel',()=>document.body.insertAdjacentHTML('beforeend',
          '<dialog open>请完成安全验证</dialog>'),{once:true}))
        return {tool:'scroll',target:'down',value:''}
      }
      assert.match(input.siteNotes!.join(' '),/体验课.*实验班/)
      return {tool:'finish',target:'',value:'已核实两条视频的可见文字。'}
    })
  assert.equal(holds,1)
  assert.equal(result.complete,true)
  assert.deepEqual(await moves(),[1])
})

test('抖音 · 真实静音视频只滚动一条，核对播放、暂停和未切换',local,async t=>{
  const {page,browser,moves}=await feedFixture(t)
  await page.evaluate(`video.srcObject=null;setTimeout(()=>show(0),280)`)
  assert.deepEqual(await browser.feed('inspect'),{state:'playing',changed:false})
  assert.deepEqual(await moves(),[])
  assert.deepEqual(await browser.feed('next'),{state:'playing',changed:true})
  assert.deepEqual(await browser.feed('previous'),{state:'playing',changed:true})
  await page.evaluate('window.stuck=true')
  assert.deepEqual(await browser.feed('next'),{state:'unchanged',changed:false})
  await page.locator('video').evaluate(v=>(v as HTMLVideoElement).pause())
  assert.deepEqual(await browser.feed('inspect'),{state:'paused',changed:false})
  assert.deepEqual(await moves(),[1,-1,1])
})

test('抖音 · 表单、弹层、其他标签或非推荐页面不滚动，不返回页面内容',local,async t=>{
  const {page,browser,moves}=await feedFixture(t)
  for(const [html,state] of [
    ['<div role="dialog">请完成安全验证 123456</div>','verification'],
    ['<dialog open>扫码登录</dialog>','login'],
    ['<div class="login-popup">请先登录后继续</div>','login'],
    ['<input type="password">','login'],
    ['<div role="dialog">未授权内容</div>','unavailable'],
    ['<input type="search" value="私有字段">','unavailable'],
    ['<div style="position:fixed;inset:0;background:white">遮挡</div>','unavailable'],
  ]){
    await page.evaluate(content=>{
      document.querySelector('#extra')?.remove()
      const extra=document.createElement('div')
      extra.id='extra'
      extra.style.cssText='position:fixed;top:5px;left:5px'
      extra.innerHTML=content
      document.body.append(extra)
      extra.querySelector('input')?.focus()
    },html)
    assert.deepEqual(await browser.feed('next'),{state,changed:false})
  }
  assert.deepEqual(await moves(),[])
  for(const url of ['https://www.douyin.com/user/123','https://www.douyin.com/?ticket=private',
    'https://www.douyin.com/#/login','https://www.douyin.com.evil.org/','http://www.douyin.com/']){
    await page.goto(url)
    assert.deepEqual(await browser.feed('next'),{state:'wrongPage',changed:false})
    assert.deepEqual(await moves(),[])
  }
  await page.goto('https://www.douyin.com/video/1234567')
  await page.waitForFunction(()=>document.querySelector('video')!.readyState>=2)
  assert.deepEqual(await browser.feed('inspect'),{state:'playing',changed:false})
  await browser.open('https://example.org/')
  assert.deepEqual(await browser.feed('next'),{state:'wrongPage',changed:false})
  assert.deepEqual(await moves(),[])
})
