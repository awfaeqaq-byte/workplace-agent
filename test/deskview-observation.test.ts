import assert from 'node:assert/strict'
import dns from 'node:dns/promises'
import {once} from 'node:events'
import {mkdtempDisposable} from 'node:fs/promises'
import {createServer} from 'node:http'
import {syncBuiltinESMExports} from 'node:module'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test,{type TestContext} from 'node:test'
import {chromium,type BrowserContext} from 'playwright'
import {LocalDesktopBrowser} from '../server/desktop/browser.ts'
import {guardCapture,type DesktopVisualFrame} from '../server/desktop/visual-frame.ts'

const local={timeout:30000,skip:!['linux','darwin'].includes(process.platform)}
const site='https://books.example.org/'
async function fixture(t:TestContext,body:string){
  const profile=await mkdtempDisposable(join(tmpdir(),'nexus-deskview-'))
  const browser=new LocalDesktopBrowser(profile.path,true)
  const launch=chromium.launchPersistentContext.bind(chromium)
  const lookup=t.mock.method(dns,'lookup',async()=>[{address:'127.0.0.1',family:4}])
  syncBuiltinESMExports()
  t.after(async()=>{
    await browser.close()
    lookup.mock.restore()
    syncBuiltinESMExports()
    await profile.remove()
  })
  let context!:BrowserContext
  t.mock.method(chromium,'launchPersistentContext',async(...args:Parameters<typeof launch>)=>{
    context=await launch(...args)
    await context.route('**/*',route=>route.request().isNavigationRequest()?
      route.fulfill({contentType:'text/html;charset=utf-8',body:'<!doctype html>'+body}):route.abort())
    return context
  })
  await browser.open(site)
  const first=await browser.frame()
  assert.ok(first)
  return {browser,context,page:context.pages()[0],view:first.view}
}

// Trigger a real page update between Chromium's response and the observer's
// next step without timing assumptions about browser startup or frame rate.
function afterCommand(t:TestContext,context:BrowserContext,command:string,change:()=>Promise<void>,fallback=false){
  const open=context.newCDPSession.bind(context)
  t.mock.method(context,'newCDPSession',async(...args:Parameters<typeof open>)=>{
    const session=await open(...args),send=session.send.bind(session)
    t.mock.method(session,'send',async(...args:Parameters<typeof send>)=>{
      if(fallback&&args[0]==='Page.startScreencast')throw Error('使用单帧读取')
      const result=await send(...args)
      if(args[0]===command)await change()
      return result
    })
    return session
  })
}

test('云电脑 · 搜索结果标题内的可见链接能按编号打开，隐藏和名称不符的仍排除',local,async t=>{
  const {browser,page,view}=await fixture(t,`
    <h2><a href="/book">入门<span>教程</span></a></h2>
    <div role="heading"><a href="/news">本周新书</a></div>
    <h3><a href="/other" aria-label="其他">报名</a></h3>
    <h3 hidden><a href="/hidden">不可见</a></h3>
    <h3><a href="https://somewhere.example.org/">外站</a></h3>`)
  const seen=await browser.observe(view)
  assert.deepEqual(seen.links.map(l=>l.label),['入门教程','本周新书'])
  assert.equal((await browser.follow(view,seen.links[0].ref)).state,'opened')
  assert.equal(page.url(),site+'book')
})

test('云电脑 · 长文本节点滚到底部后仍能读到可见行和后续链接',local,async t=>{
  const {browser,page,view}=await fixture(t,'<pre style="line-height:22px">开头不可见\n'+
    '上一章节的公开内容\n'.repeat(2600)+'第九章结尾 📚</pre><a href="/next">下一章</a>')
  await page.evaluate(()=>scrollTo(0,document.documentElement.scrollHeight))
  const seen=await browser.observe(view)
  assert.match(seen.text,/第九章结尾 📚/)
  assert.doesNotMatch(seen.text,/开头不可见/)
  assert.deepEqual(seen.links.map(l=>l.label),['下一章'])
  assert.equal((await browser.read()).text,seen.text)
})

test('云电脑 · 获取无障碍树时重绘只读新结果，遇到验证浮层不返回旧内容',local,async t=>{
  const {browser,page,context,view}=await fixture(t,'<p>旧结果</p><a href="/old">旧链接</a>')
  let update='<p>新结果</p><a href="/new">新链接</a>'
  afterCommand(t,context,'Accessibility.getFullAXTree',async()=>{
    if(!update)return
    await page.evaluate(html=>document.body.innerHTML=html,update)
    update=''
  })
  const seen=await browser.observe(view)
  assert.match(seen.text,/新结果/)
  assert.doesNotMatch(JSON.stringify(seen),/旧/)
  assert.deepEqual(seen.links.map(l=>l.label),['新链接'])
  update='<dialog open>请完成安全验证</dialog>'
  assert.deepEqual(await browser.observe(view),{state:'blocked',host:'',title:'',text:'',links:[]})
  assert.equal(browser.destinationFor(view,seen.links[0].ref),undefined)
  await assert.rejects(browser.read())
  await page.evaluate(()=>document.body.innerHTML='<p>恢复阅读</p>')
  assert.equal((await browser.read()).text,'恢复阅读')
})

test('云电脑 · 列表持续换地址时仅保留稳定项目，取消后不再重查',local,async t=>{
  const {browser,page,context,view}=await fixture(t,'<a href="/old">轮播</a><a href="/list">目录</a>')
  const controller=new AbortController()
  let reads=0
  afterCommand(t,context,'Accessibility.getFullAXTree',async()=>{
    await page.evaluate(n=>document.querySelector('a')!.href='/change/'+n,++reads)
    if(reads===3)controller.abort()
  })
  const seen=await browser.observe(view)
  assert.deepEqual(seen.links.map(link=>link.label),['目录'])
  assert.equal(reads,2)
  assert.equal((await browser.observe(view,undefined,controller.signal)).state,'stale')
  assert.equal(reads,3)
})

test('云电脑 · 截图间隙内滚动并恢复的内嵌列表也会使原图失效',local,async t=>{
  const {page}=await fixture(t,'<main style="overflow:auto;height:40px"><p style="height:400px">内容</p></main>')
  const session=await page.context().newCDPSession(page)
  try{
    const ok=await guardCapture(session)
    await page.evaluate(async()=>{
      const list=document.querySelector('main')!
      for(const value of [100,0]){
        list.scrollTop=value
        await new Promise(requestAnimationFrame)
      }
    })
    assert.equal(await ok(),false)
  }finally{await session.detach()}
})

test('云电脑 · 截图返回前切换到另一个标签时丢弃旧页面的帧和输入权限',local,async t=>{
  const {browser,page,context}=await fixture(t,'<p>公开页面</p>')
  await browser.open('https://other.example.org/')
  let switched=false
  afterCommand(t,context,'Page.captureScreenshot',async()=>{
    if(switched)return
    switched=true
    await page.bringToFront()
  },true)
  assert.equal((await browser.frame())?.view,undefined)
  assert.ok(switched)
  assert.equal((await browser.frame())?.host,'books.example.org')
})

test('云电脑 · 本机视觉定位拒绝被遮住的链接和位置相同但图像已改变的目标',local,async t=>{
  const {browser,view,page}=await fixture(t,`<style>
    a{position:absolute;left:500px;top:300px;width:200px;height:160px;background:blue;color:white}
    aside{position:absolute;left:550px;top:310px;width:42px;height:32px;background:black;pointer-events:none}
    </style><a href="/book">查看教材</a><aside></aside>`)
  let mode='covered',requests=0
  const repaint=()=>page.evaluate(()=>document.querySelector('a')!.style.backgroundColor='red')
  const server=createServer(async(req,res)=>{
    req.resume()
    requests++
    if(mode==='repaint')await repaint()
    const content=JSON.stringify({bbox_2d:[450,450,550,550]})
    res.end(JSON.stringify({choices:[{index:0,message:{role:'assistant',content},finish_reason:'stop'}]}))
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const address=server.address()
  assert.ok(address&&typeof address==='object')
  const port=process.env.NEXUS_DESKTOP_VISION_PORT,model=process.env.NEXUS_DESKTOP_VISION_MODEL
  t.after(()=>{
    if(port===undefined)delete process.env.NEXUS_DESKTOP_VISION_PORT
    else process.env.NEXUS_DESKTOP_VISION_PORT=port
    if(model===undefined)delete process.env.NEXUS_DESKTOP_VISION_MODEL
    else process.env.NEXUS_DESKTOP_VISION_MODEL=model
    server.closeAllConnections()
    server.close()
  })
  process.env.NEXUS_DESKTOP_VISION_PORT=String(address.port)
  process.env.NEXUS_DESKTOP_VISION_MODEL='fixture-vision'
  const signal=AbortSignal.timeout(15000)
  const run=async()=>{
    await browser.observe(view,undefined,signal)
    return browser.locate(view,'蓝色教材',signal,async()=>{})
  }
  await assert.rejects(run())
  assert.equal(requests,0)
  await page.evaluate(()=>document.querySelector('aside')!.remove())
  mode='repaint'
  await assert.rejects(run())
  assert.equal(requests,1)
  assert.equal(page.url(),site)

  // A transient change during the initial capture can be retried without
  // invoking the model twice. A change after it decides invalidates the click.
  mode='ok'
  await page.evaluate(()=>{
    document.querySelector('a')!.style.backgroundColor='blue'
    document.body.insertAdjacentHTML('beforeend','<div>页面提示</div>')
  })
  let shots=0
  afterCommand(t,page.context(),'Page.captureScreenshot',async()=>{
    if(++shots===1)await page.evaluate(()=>document.body.appendChild(document.createElement('div')).remove())
  })
  await browser.observe(view,undefined,signal)
  let bound:DesktopVisualFrame|undefined
  const ref=await browser.locate(view,'蓝色教材',signal,async()=>{},frame=>{bound=frame})
  assert.ok(bound)
  assert.equal(requests,2)
  await page.evaluate(()=>document.querySelector('div')!.style.backgroundColor='pink')
  await bound.recheck()
  await repaint()
  assert.equal((await bound.follow(ref,signal)).state,'stale')
  assert.equal(page.url(),site)
})
