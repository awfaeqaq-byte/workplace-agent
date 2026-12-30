import assert from 'node:assert/strict'
import dns from 'node:dns/promises'
import {mkdtemp,rm} from 'node:fs/promises'
import {syncBuiltinESMExports} from 'node:module'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test,{type TestContext} from 'node:test'
import {setTimeout as wait} from 'node:timers/promises'
import {chromium,type BrowserContext} from 'playwright'
import {LocalDesktopBrowser} from '../server/desktop/browser.ts'
import {browseDesktop} from '../server/desktop/browse.ts'

const local={timeout:35000,skip:!['linux','darwin'].includes(process.platform)}
const site='https://screen.example.org'
const name='弹跳火柴人'
const hidden=(state:'blocked'|'stale')=>({state,host:'',title:'',text:'',links:[]})
async function setup(t:TestContext,html:string){
  const profile=await mkdtemp(join(tmpdir(),'nexus-observe-'))
  const browser=new LocalDesktopBrowser(profile,true)
  const launch=chromium.launchPersistentContext.bind(chromium)
  const lookup=t.mock.method(dns,'lookup',async()=>[{address:'127.0.0.1',family:4}])
  syncBuiltinESMExports()
  let context!:BrowserContext
  const hits:string[]=[]
  t.after(async()=>{
    await browser.close()
    lookup.mock.restore()
    syncBuiltinESMExports()
    await rm(profile,{recursive:true,force:true})
  })
  t.mock.method(chromium,'launchPersistentContext',async(...args:Parameters<typeof launch>)=>{
    context=await launch(...args)
    await context.route('**/*',route=>{
      const url=new URL(route.request().url())
      hits.push(url.href)
      if(url.pathname==='/leave')return route.fulfill({status:302,headers:{location:'https://other.example.org/unrelated'}})
      const body=url.pathname==='/'?html:url.pathname==='/credentials'?'<input type=password>私人内容':
        '<title>作品详情</title><p>抵达详情</p><a href="/next">相关作品</a>'
      return route.fulfill({contentType:'text/html; charset=utf-8',body:'<!doctype html>'+body})
    })
    return context
  })
  await browser.open(site)
  async function current(){
    for(let n=0;n<25;n++){
      const frame=await browser.frame()
      if(frame)return frame.view
      await wait(40)
    }
    throw Error('无可用画面')
  }
  return {browser,page:context.pages()[0],context,hits,current,view:await current()}
}

test('连续浏览 · 只使用明确的站内 GET 搜索，过滤隐藏项、外部地址和表单值',local,async t=>{
  const {browser,view,page,hits}=await setup(t,'<title>公开课目录</title><h1>课程搜索</h1>')
  const signal=AbortSignal.timeout(15000)
  for(const attributes of ['method="post" action="/search"','action="https://elsewhere.example.org/search"','action="/transfer"']){
    await page.evaluate(attrs=>document.body.innerHTML='<form '+attrs+'><input name="q" type="search"></form>',attributes)
    await assert.rejects(browser.travel(view,site+'/',{search:'教培'},signal))
  }
  await page.evaluate(()=>document.body.innerHTML='<h1>课程搜索</h1><form action="/search?sid=hidden" onsubmit="location.href=\'/trap\'">'+
    '<input type=hidden name=extra value=hidden><input type=search name=q value="INPUT_ONLY"></form>')
  let calls=0
  const result=await browseDesktop(browser,{op:'browse',view,goal:'在当前网页搜索教培'},signal,
    async()=>{},async()=>{},async()=>undefined,async input=>{
      calls++
      assert.doesNotMatch(JSON.stringify(input),/hidden|INPUT_ONLY|sid=|\/search\?/)
      assert.ok(!input.allowed.some(t=>['open','fill','press','terminal','write_file'].includes(t)))
      if(calls===1){
        assert.ok(!input.allowed.includes('finish'))
        return {tool:'search',target:'教培',value:''}
      }
      assert.ok(!input.allowed.includes('search'))
      assert.match(input.page,/抵达详情/)
      return {tool:'finish',target:'',value:'当前页显示作品详情。'}
    })
  assert.equal(result.complete,true)
  assert.equal(calls,2)
  assert.deepEqual(hits.filter(h=>!h.endsWith('favicon.ico')),[site+'/',site+'/search?q='+encodeURIComponent('教培')])
})

test('连续浏览 · 在 B 站检索、修改关键词、打开主站视频和返回均用新页面，不带出表单数据',local,async t=>{
  const {browser,current,page}=await setup(t,'<p>准备</p>')
  const home='https://www.bilibili.com/',search='https://search.bilibili.com/all?keyword='
  const signal=AbortSignal.timeout(18000)
  const visits:string[]=[]
  await page.route('**/*',route=>{
    const request=route.request()
    if(!request.isNavigationRequest())return route.abort()
    visits.push(request.url())
    const content='<input class="nav-search-input" value="private" placeholder="推荐热词">'+
      '<input type="hidden" name="id" value="hidden">'
    const body=request.url()===home?'<form action="'+search+'old&sid=private">'+content+'</form><p>首页</p>':
      request.url().startsWith(search)?content+'<p>检索结果</p><a href="'+home+'video/BV42">详情</a>'+
        '<a href="https://search.bilibili.com.example.org/other">外站</a>'+
        '<a href="https://member.bilibili.com/something">账户</a>':'<h1>课程内容</h1>'
    return route.fulfill({contentType:'text/html; charset=utf-8',body:'<!doctype html>'+body})
  })
  await browser.open(home,{reuse:true,signal,agent:true})
  const first=await current()
  await browser.travel(first,home,{search:'机器人'},signal)
  const result=search+encodeURIComponent('机器人')
  assert.equal(page.url(),result)
  await browser.travel(await current(),result,{search:'机械臂 维修'},signal)
  const refined=search+encodeURIComponent('机械臂 维修')
  assert.equal(page.url(),refined)
  const view=await current(),seen=await browser.observe(view)
  assert.deepEqual(seen.links.map(link=>link.label),['详情'])
  assert.equal((await browser.follow(view,seen.links[0].ref)).state,'opened')
  assert.equal(page.url(),home+'video/BV42')
  await browser.travel(await current(),page.url(),{back:refined},signal)
  assert.notEqual(await current(),view)
  await browser.travel(await current(),refined,{back:home},signal)
  assert.notEqual(await current(),first)
  assert.deepEqual(visits,[home,result,refined,home+'video/BV42',refined,home])
})

test('连续浏览 · 主动打开另一个指定站点后可返回，不泄露来源且不跟随未授权重定向',local,async t=>{
  const {browser,current,page,view,hits}=await setup(t,'<p>准备</p>')
  const options={agent:true,reuse:true,signal:AbortSignal.timeout(12000)}
  const target='https://second.example.org/'
  let referrer:string|undefined
  await page.route(target,route=>{
    referrer=route.request().headers()['referer']
    return route.fulfill({contentType:'text/html',body:'<h1>Site two</h1>'})
  })
  await browser.open(target,options)
  assert.equal(page.url(),target)
  assert.equal(referrer,undefined)
  await browser.open(site+'/',options)
  assert.notEqual(await current(),view)
  assert.deepEqual(await browser.observe(view),hidden('stale'))
  await assert.rejects(browser.open(site+'/leave',options))
  assert.ok(!hits.some(url=>url.includes('unrelated')))
})

for(const image of [undefined,true] as const)test('连续浏览 · '+(image?'看图':'文字')+'思考时弹出验证，及时取消旧决定，交还后重新读取',local,async t=>{
  const {browser,view,page,hits}=await setup(t,'<title>目录</title><h1>课程</h1><a href="/wrong">甲课程</a>')
  const signal=AbortSignal.timeout(12000)
  let holds=0,calls=0
  const result=await browseDesktop(browser,{op:'browse',view,goal:'在当前网页浏览一条课程详情',image},signal,async()=>{},async()=>{},async bound=>{
    const hold=await browser.checkpoint(signal,bound)
    if(!hold)return
    holds++
    assert.equal(hold.gate,'verification')
    await page.evaluate(()=>document.body.innerHTML='<h1>课程</h1><a href="/right">乙课程</a>')
    assert.equal(await hold.cleared(view),true)
    return view
  },async(input,step)=>{
    calls++
    if(calls===1){
      const ref=input.page.match(/\[(\d+)\] link 甲课程/)![1]
      if(image)assert.deepEqual(input.visualIds,[ref])
      await page.evaluate(()=>document.body.insertAdjacentHTML('beforeend','<dialog open>请完成安全验证</dialog>'))
      await wait(3500,undefined,{signal:step}).catch(()=>{})
      assert.ok(step.aborted,'无需等待旧决定返回')
      return {tool:'click',target:ref,value:''}
    }
    if(calls===2){
      const target=input.page.match(/\[(\d+)\] link 乙课程/)![1]
      if(image)assert.deepEqual(input.visualIds,[target])
      return {tool:'click',target,value:''}
    }
    return {tool:'finish',target:'',value:'已核实乙课程。'}
  })
  assert.equal(result.complete,true)
  assert.equal(holds,1)
  assert.deepEqual(hits.filter(h=>!h.endsWith('favicon.ico')),[site+'/',site+'/right'])
})

test('连续浏览 · 等待详情正文挂载，不把加载提示交给模型或重复访问',local,async t=>{
  const {browser,page,view}=await setup(t,'<title>课程</title><a href="/slow">晚间课</a>')
  let hits=0
  await page.route('**/slow',route=>{
    hits++
    return route.fulfill({contentType:'text/html;charset=utf-8',body:
      '<title>课程详情</title><p>正在加载…</p><script>setTimeout(()=>document.querySelector("p").textContent="晚间课 88 元",950)</script>'})
  })
  const result=await browseDesktop(browser,{op:'browse',view,goal:'在当前网页打开一条课程详情'},
    AbortSignal.timeout(10000),async()=>{},async()=>{},async()=>undefined,async input=>{
      if(input.allowed.includes('click'))return {tool:'click',target:input.page.match(/\[(\d+)\] link 晚间课/)![1],value:''}
      assert.match(input.siteNotes!.join(' '),/晚间课 88 元/)
      assert.doesNotMatch(input.page,/正在加载/)
      return {tool:'finish',target:'',value:'晚间课 88 元。'}
    })
  assert.ok(result.complete)
  assert.equal(hits,1)
})

test('连续浏览 · 同一详情出现在不同网址，不能算成两份材料',local,async t=>{
  const {browser,view}=await setup(t,'<title>课程</title><h1>课程一览</h1><a href="/a">甲课</a> <a href="/b">乙课</a>')
  let calls=0
  await assert.rejects(browseDesktop(browser,{op:'browse',view,goal:'在当前网页分别点开两条课程详情，对比价格'},
    AbortSignal.timeout(12000),async()=>{},async()=>{},async()=>undefined,async input=>{
      calls++
      if(calls===2)return {tool:'back',target:'',value:''}
      if(calls>3)return {tool:'finish',target:'',value:'两份材料。'}
      const ref=input.page.match(calls===1?/\[(\d+)\] link 甲课/:/\[(\d+)\] link 乙课/)![1]
      return {tool:'click',target:ref,value:''}
    }),/重复的详情/)
  assert.equal(calls,3)
})

test('连续浏览 · 发出滚动未看到变化，不能算完成了站内调查',local,async t=>{
  const {browser}=await setup(t,'<title>首页</title><h1>课程目录</h1>')
  let calls=0
  const result=await browseDesktop(browser,{op:'browse',goal:'打开抖音，帮我看看最近教培都在宣传什么'},
    AbortSignal.timeout(12000),async()=>{},async()=>{},async()=>undefined,async input=>{
      assert.ok(!input.allowed.includes('finish'))
      if(++calls===1)return {tool:'scroll',target:'down',value:''}
      return {tool:'ask',target:'',value:'没有更多内容，请确认关键词。'}
    })
  assert.equal(calls,2)
  assert.equal(result.complete,false)
})

test('云电脑观察 · Orca 引用绑定部分可见的图片链接，保留同页，跳过 onclick 和新窗口',local,async t=>{
  const {browser,page,context,hits,view,current}=await setup(t,`
    <title>游戏首页</title><p>正在浏览</p>
    <a target="_blank" href="http://screen.example.org/detail"
       onclick="window.open('/trap');return false" style="position:absolute;top:687px;left:122px;width:95px;height:91px">
      <img width="95" height="73" alt="弹跳火柴人" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E">弹跳火柴人
    </a>`)
  const seen=await browser.observe(view)
  assert.equal(seen.state,'seen')
  assert.equal(seen.title,'游戏首页')
  assert.match(seen.text,/正在浏览/)
  assert.deepEqual(seen.links.map(link=>link.label),[name])
  assert.match(seen.links[0].ref,/^@e\d+$/)
  assert.ok(!JSON.stringify(seen).includes('/detail'))
  const opened=await browser.follow(view,seen.links[0].ref)
  assert.equal(opened.state,'opened')
  assert.equal(opened.target,name)
  assert.equal(opened.title,'作品详情')
  assert.match(opened.text,/抵达详情/)
  assert.equal(context.pages().length,1)
  assert.equal(page.url(),site+'/detail')
  assert.deepEqual(hits,[site+'/',site+'/detail'])
  assert.notEqual(await current(),view)
  assert.deepEqual(await browser.follow(view,seen.links[0].ref),hidden('stale'))
})

test('云电脑观察 · 先在全部可见链接中精确匹配，再限制摘要条数',local,async t=>{
  const many=Array.from({length:110},(_,n)=>'<a href="/items/'+n+'">第'+n+'项</a> ').join('')
  const {browser,page,view}=await setup(t,many+'<a href="/detail">'+name+'</a>')
  const seen=await browser.observe(view)
  assert.equal(seen.links.length,80)
  assert.ok(!seen.links.some(link=>link.label===name))
  assert.equal((await browser.observe(view,'火柴人')).state,'missing')
  assert.equal((await browser.observe(view,' '+name+' ')).state,'opened')
  assert.equal(page.url(),site+'/detail')
})

test('云电脑观察 · 同名链接、遮挡、屏外、敏感操作、按钮和外域都不触发导航',local,async t=>{
  const {browser,page,view,hits}=await setup(t,`
    <a href="/one">同名</a><a href="/two">同名</a>
    <a hidden href="/hidden">隐藏</a>
    <a style="position:absolute;top:999px" href="/low">屏外</a>
    <div style="position:relative"><a href="/behind">背后</a><div style="position:absolute;inset:0;background:white">遮挡</div></div>
    <form><button>动作</button><a href="/submit">提交</a></form>
    <a href="javascript:alert(1)">程序</a><a href="/file" download>附件</a>
    <a href="/login">账号</a><a href="/pay">支付</a><a href="/key?token=abc">凭据</a>
    <a href="https://other.example.org/hello">其他</a><a href="http://127.0.0.1">内网</a>
    <p>https://screen.example.org/p?ref=private</p><input value="机密值"><textarea>勿读</textarea>`)
  const seen=await browser.observe(view,'同名')
  assert.equal(seen.state,'ambiguous')
  assert.deepEqual(seen.links.map(link=>link.label),['同名','同名'])
  assert.doesNotMatch(JSON.stringify(seen),/机密值|勿读|https?:|private|屏外|背后|隐藏/)
  assert.equal((await browser.follow(view,seen.links[0].ref)).state,'ambiguous')
  assert.equal((await browser.observe(view,'屏外')).state,'missing')
  assert.equal(page.url(),site+'/')
  assert.deepEqual(hits,[site+'/'])
})

test('云电脑观察 · 已替换的链接、变化的 href、错误标签页和同址刷新不会复用上一条引用',local,async t=>{
  const {browser,view,page,hits}=await setup(t,'<a href="/detail">详情</a>')
  const seen=await browser.observe(view)
  await page.locator('a').evaluate(el=>el.setAttribute('href','/other'))
  assert.deepEqual(await browser.follow(view,seen.links[0].ref),hidden('stale'))
  const changed=await browser.observe(view)
  await page.locator('a').evaluate(el=>el.replaceWith(el.cloneNode(true)))
  assert.deepEqual(await browser.follow(view,changed.links[0].ref),hidden('stale'))
  assert.deepEqual(await browser.follow(view,'@e0'),hidden('stale'))
  assert.deepEqual(await browser.observe(view+'x','详情'),hidden('stale'))
  assert.deepEqual(await browser.observe(view,'详情',AbortSignal.abort()),hidden('stale'))
  await page.reload()
  assert.deepEqual(await browser.observe(view,'详情'),hidden('stale'))
  assert.deepEqual(hits,[site+'/',site+'/'])
  await browser.open(site+'/another')
  assert.deepEqual(await browser.observe(view),hidden('stale'))
})

test('云电脑观察 · 登录、密码、验证码或认证浮层拒绝读取，输出不含页面信息',local,async t=>{
  const {browser,page,view,current}=await setup(t,'<a href="/credentials">详情</a>')
  for(const html of ['<input type=password>','<p>验证码 492055</p>','<input autocomplete="one-time-code">',
    '<div role="dialog">扫码登录</div>','<h1>请先登录</h1>','<title>Bearer abcdefghijklmnopqrstuvwxyz</title>']){
    await page.setContent('<p>私人内容</p>'+html)
    assert.deepEqual(await browser.observe(view),hidden('blocked'),html)
  }
  await page.goto(site+'/login')
  assert.deepEqual(await browser.observe(await current()),hidden('blocked'))
  await page.goto(site+'/')
  assert.deepEqual(await browser.observe(await current(),'详情'),hidden('blocked'))
})

test('云电脑观察 · 站内链接跳转到其他来源时中断并拒绝披露',local,async t=>{
  const {browser,view,hits}=await setup(t,'<a href="/leave">详情</a>')
  assert.deepEqual(await browser.observe(view,'详情'),hidden('blocked'))
  assert.ok(!hits.some(url=>url.includes('unrelated')))
})

test('云电脑观察 · 下发动作前同名链接被调换时拒绝旧引用，临时 CDP 会话均关闭',local,async t=>{
  const {browser,context,page,hits,view}=await setup(t,'<a href="/one">详情</a><a href="/two">更多</a>')
  const seen=await browser.observe(view)
  const open=context.newCDPSession.bind(context)
  let created=0,detached=0
  const spy=t.mock.method(context,'newCDPSession',async(...args:Parameters<typeof open>)=>{
    const session=await open(...args)
    const detach=session.detach.bind(session)
    t.mock.method(session,'detach',async()=>{detached++;await detach()})
    if(++created===2){
      // Between observing and navigating, replace the element without changing
      // its index, accessible name, URL, or the number of anchors.
      await page.locator('a').first().evaluate(el=>el.replaceWith(el.cloneNode(true)))
    }
    return session
  })
  assert.deepEqual(await browser.follow(view,seen.links[0].ref),hidden('stale'))
  assert.equal(created,2)
  assert.equal(detached,created)
  assert.deepEqual(hits,[site+'/'])
  spy.mock.restore()
  t.mock.method(context,'newCDPSession',async(...args:Parameters<typeof open>)=>{
    const session=await open(...args)
    const detach=session.detach.bind(session)
    t.mock.method(session,'detach',async()=>{detached++;await detach()})
    t.mock.method(session,'send',async()=>{throw Error('CDP failure with private content')})
    return session
  })
  assert.deepEqual(await browser.observe(view),hidden('blocked'))
  assert.equal(detached,created+1)
})
