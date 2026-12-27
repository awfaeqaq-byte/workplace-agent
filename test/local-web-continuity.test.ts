import test,{after,before,type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {chromium,type Browser} from 'playwright'
import {webTask,webIntent} from '../shared/web-intent.ts'
import {browseLocal} from '../server/agent/local-web.ts'
import {DeskBrowser} from '../server/agent/browser.ts'
import {FormHost} from '../server/agent/forms.ts'
import type {WorkFiles} from '../server/agent/files.ts'
import {searchEngine} from '../server/agent/start-page.ts'
import {publicAddress} from '../server/agent/network.ts'
import type {Workspace} from '../server/agent/workspace.ts'
import type {Action,WebAction} from '../shared/workspace.ts'
import type {Step} from '../shared/chat.ts'

test('连续网页 · 整条中文指令匹配，限定步骤且保留站点与原词',()=>{
  const site=webIntent('在 B 站搜 机械臂')!
  assert.deepEqual(webTask('开网页搜bilibili'),{intent:webIntent('开网页搜bilibili')})
  assert.deepEqual(webTask('打开网页，搜bilibili，然后打开第一条并读取标题和正文'),{
    intent:{kind:'search',target:'bilibili'},result:1,view:'text'})
  assert.deepEqual(webTask('打开 B 站，然后搜索机械臂，再点开第一个视频看看标题和简介。'),{
    intent:site,result:1,view:'text'})
  assert.deepEqual(webTask('在 B 站搜“机械臂”，打开第二条，帮我总结一下'),{intent:site,result:2,summarize:true})
  assert.deepEqual(webTask('帮我打开第一条并读取'),{result:1,view:'text'})
  assert.deepEqual(webTask('再看看第 3 条结果'),{result:3})
  assert.deepEqual(webTask('读取当前网页的标题'),{current:true,view:'title'})
  assert.deepEqual(webTask('往下翻一页'),{scroll:'down'})
  assert.deepEqual(webTask('向下滚动网页并读取正文'),{scroll:'down',view:'text'})
  assert.deepEqual(webTask('B站搜机械臂，点开第一条'),{intent:site,result:1})
  assert.deepEqual(webTask('用B站搜索机械臂'),{intent:site})
  assert.deepEqual(webTask('打开第一条，再帮我把标题保存为 文件.txt'),{result:1,view:'title',file:'文件.txt'})
  assert.deepEqual(webTask('读取当前网页，把摘要保存为 摘要.md'),{current:true,view:'text',summarize:true,file:'摘要.md'})
  assert.equal(webTask('搜索天气，'+' '.repeat(110)+'不支持的续问'),null)
  assert.deepEqual(webTask('打开 https://example.org，读取网页标题和正文，保存为 核验.txt'),{
    intent:webIntent('打开 https://example.org'),view:'text',file:'核验.txt'})
  assert.deepEqual(webTask('搜索 Playwright，告诉我看到了什么'),{intent:{kind:'search',target:'Playwright'},view:'text'})
  assert.deepEqual(webTask('用百度搜 B站，列出前三条结果'),{intent:{kind:'search',target:'B站'},view:'results'})
})
test('连续网页 · 不从转述、否定、机密、残缺意图或不支持的动作中截取部分命令',()=>{
  for(const text of [
    '我刚才让他打开网页搜bilibili，他怎么不会啊','不要开网页搜bilibili','只解释“打开第一条”',
    '请问你能打开第一条吗','打开第一条，发给法务','搜索猫，然后打开第一条并播放','搜天气再登录',
    '用必应搜猫，打开第一个','搜索客户合同，打开第一个','搜猫，打开第一条，保存为 ../test.txt',
    '请访问 https://example.org?token=secret，阅读标题','搜天气，然后打开第一条，别读取',
    '在B站搜机械臂，并下载第一条','打开第一条再打开第二条','搜图，翻译成中文','读取昨天第一个',
    '搜索 https://localhost/，总结','打开 https://127.0.0.1，读取正文','保存为 a.txt','打开B站，然后打开第一条',
  ])assert.equal(webTask(text),null,text)
})

let browser:Browser
before(async()=>{
  const options={headless:true,args:['--disable-background-networking','--disable-quic','--host-resolver-rules=MAP * ~NOTFOUND',
    '--proxy-server=http://127.0.0.1:0','--proxy-bypass-list=<-loopback>']}
  browser=await chromium.launch(options).catch(()=>chromium.launch({...options,channel:'chrome'}))
})
after(async()=>{await browser?.close()})

async function setup(t:TestContext,delay=0,includeForms=false,sameTab=false){
  const context=await browser.newContext({viewport:{width:1120,height:720},offline:true,javaScriptEnabled:false,serviceWorkers:'block'})
  t.after(()=>context.close())
  const requests:string[]=[]
  let gate=false
  await context.route('**/*',route=>{
    const u=new URL(route.request().url())
    requests.push(u.href)
    const titles=['机械臂维护手册','三维仿真','行业观察']
    const cards=titles.map((title,i)=>'<div class="result"><h3 class="bili-video-card__info--tit"><a '+(sameTab?'':'target="_blank" ')+'href="https://example.org/p'+i+'"><span>'+title+'</span></a></h3></div>').join('')
    const search=u.origin+u.pathname===searchEngine.url||u.hostname==='search.bilibili.com'
    if(u.href==='https://www.bilibili.com/')return route.fulfill({contentType:'text/html;charset=utf-8',body:'<title>哔哩哔哩</title><p>公开首页</p>'})
    if(!search&&u.hostname!=='example.org')return route.abort()
    const html=search?'<title>机械臂 - 检索</title><a href="https://example.org/wrong">导航菜单</a><div id="content_left">'+cards+'</div>':
      gate?'<title>安全验证</title><p>请完成以下验证</p>':
      '<title>文章 '+u.pathname+'</title><nav>站点导航栏</nav><article><h1>机械臂每周巡检</h1><p>先检查轴承，再观察电流。完成后请记录巡检日期和设备编号。</p></article><div style="height:780px"></div><p>第二屏</p>'
    if(delay&&!search)return new Promise<void>(resolve=>setTimeout(resolve,delay))
      .then(()=>route.fulfill({contentType:'text/html;charset=utf-8',body:html})).catch(()=>{})
    return route.fulfill({contentType:'text/html;charset=utf-8',body:html})
  })
  if(includeForms){
    const origin='https://forms.nexus.test'
    const files={lastForm:async()=>undefined} as unknown as WorkFiles
    const forms=new FormHost({origin,view:{offline:true,name:'测试工单',landing:origin+'/',rules:origin+'/rules',source:origin+'/new',destination:origin+'/tickets'}},files)
    await forms.attach(context)
  }
  const driver=new DeskBrowser(context,{validateUrl:async url=>publicAddress(url),status:()=>{},download:async()=>{throw Error('不允许下载')}})
  await driver.init('about:blank')
  const calls:Action[]=[],notes:string[]=[],steps:Step[]=[],stop=new AbortController()
  let version=1,lease=new AbortController()
  const desk={
    get version(){return version},
    get documentKey(){return driver.documentKey},
    hasDocument:(key:symbol,url:string)=>driver.hasDocument(key,url),
    get pageVersion(){return driver.pageVersion},
    get pageExcerpt(){return driver.pageExcerpt},
    get comparisonExcerpt(){return driver.comparisonExcerpt},
    get searchResults(){return driver.searchResults},
    acquire:async(signal:AbortSignal)=>({epoch:version,signal:AbortSignal.any([signal,lease.signal])}),
    act:async(a:Action,epoch:number,signal:AbortSignal)=>{
      assert.equal(epoch,version)
      calls.push(a)
      if(a.tool==='write_file')return '已写入并读回 '+a.target
      if(a.tool==='click')await driver.describe(a.target)
      return driver.act(a.tool==='search'?{tool:'open',target:searchEngine.url+'?'+searchEngine.param+'='+encodeURIComponent(a.target),value:''}:a as WebAction,signal)
    },
    inspect:async()=>driver.observe(),
    note:(title:string,detail='',web?:Step['web'])=>{notes.push(title);steps.push({title,detail,web})},
  } as unknown as Workspace
  let previous:string|undefined
  let counter=0
  const run=async(text:string,id='thread',summarize?:(evidence:{title:string;text:string},signal:AbortSignal)=>Promise<string>)=>{
    const plan=webTask(text)
    assert.ok(plan,text)
    const turn=String(++counter)
    const answer=await browseLocal(desk,plan,stop.signal,async()=>{},{id,previous,turn},summarize)
    previous=turn
    return answer
  }
  const handoff=()=>{version++;lease.abort();lease=new AbortController()}
  return {run,context,driver,desk,requests,calls,notes,steps,stop,handoff,showGate:()=>{gate=true}}
}
const searchCard=(title:string,path:string,attrs='')=>
  '<h3 class="bili-video-card__info--tit"><a '+attrs+' href="https://example.org/'+path+'">'+title+'</a></h3>'
const recommendation='<section class="recommend"><h2>猜你喜欢</h2>'+searchCard('晚餐做法','food')+'</section>'
test('搜索匹配 · 站内搜索无结果时禁止误点推荐，用户主动换词才能重新搜索',async t=>{
  const {run,context,steps,driver,calls}=await setup(t)
  await context.route('https://search.bilibili.com/**',route=>{
    if(new URL(route.request().url()).searchParams.get('keyword')==='机械臂')return route.fallback()
    return route.fulfill({contentType:'text/html;charset=utf-8',body:'<title>机械壁 搜索</title>'+
      '<div class="search-empty">抱歉，没有找到与 <em>机械壁</em> 相关的视频</div>'+recommendation+searchCard('热门话题','hot')})
  })
  assert.equal((await run('打开浏览器搜bilibili')).question,false)
  let sent=false
  const summarize=async()=>{sent=true;return '不允许发送'}
  const answer=await run('在里面搜机械壁，打开第一条，概括并保存为 复核.md','thread',summarize)
  assert.equal(answer.question,true,answer.text)
  assert.match(answer.text,/没有匹配/)
  assert.doesNotMatch(answer.text,/晚餐|热门|example\.org/)
  assert.deepEqual(answer.refs,[])
  assert.deepEqual(driver.searchResults,[])
  assert.equal(steps.at(-1)?.web?.state,'empty')
  assert.equal(steps.at(-1)?.web?.searchSite,'B 站')
  assert.equal((await run('打开第一条')).question,true)
  assert.equal((await run('重新读取当前页面')).question,true)
  assert.equal((await run('总结当前页面','thread',summarize)).question,true)
  assert.equal(sent,false)
  assert.deepEqual(calls.map(c=>c.tool),['open','open'])
  const corrected=await run('改搜机械臂，打开第一条')
  assert.equal(corrected.question,false,corrected.text)
  assert.match(corrected.text,/机械臂维护手册/)
  assert.deepEqual(calls.map(c=>c.tool),['open','open','open','click'])
})
test('搜索匹配 · 过滤侧栏、推广、推荐与占位卡，局部登录和空评论不影响有效结果及视频简介',async t=>{
  const {run,context,driver,steps}=await setup(t)
  await context.route('https://search.bilibili.com/**',route=>route.fulfill({contentType:'text/html;charset=utf-8',
    body:'<title>检索</title><aside>'+searchCard('音乐','aside')+'</aside>'+
      '<div class="sponsored">'+searchCard('商业赞助','ad')+'</div>'+searchCard('合作推广','ads','rel="sponsored"')+
      '<div aria-busy="true">'+searchCard('加载中','wait')+'</div>'+recommendation+
      '<div class="search-empty" style="display:none">没有找到相关视频</div>'+
      '<div class="comment">暂无相关内容</div><p>请登录后发表评论</p><button>请先登录</button>'+
      '<h3 class="bili-video-card__info--tit"><a href="https://www.bilibili.com/video/manual">真实机械臂案例</a></h3>'+
      searchCard('没有找到相关视频','p1')}))
  await context.route('https://www.bilibili.com/video/manual',route=>route.fulfill({contentType:'text/html;charset=utf-8',
    body:'<title>机械臂视频</title><div id="v_desc">本期视频介绍机械臂的日常维护工作和定期更换零件的注意事项。</div>'+
      '<div class="search-empty">没有找到相关视频</div><div>请登录后发表评论</div><aside>暂无相关内容</aside>'}))
  const search=await run('在 B 站搜机械臂')
  assert.equal(search.question,false,search.text)
  assert.deepEqual(driver.searchResults.map(r=>r.title),['真实机械臂案例','没有找到相关视频'])
  assert.doesNotMatch(JSON.stringify(search),/音乐|商业赞助|合作推广|加载中|晚餐做法|发表评论/)
  const detail=await run('打开第一条并读取简介')
  assert.equal(detail.question,false,detail.text)
  assert.equal(steps.at(-1)?.web?.scope,'video')
  assert.match(detail.text,/定期更换零件/)
  assert.doesNotMatch(detail.text+detail.refs.at(-1)?.quote,/发表评论|没有找到|暂无相关内容/)
})
test('搜索匹配 · B 站视频列表跳过直播间和卡片内的推广，序号与实际打开的视频一致',async t=>{
  const {run,context,driver,requests}=await setup(t)
  const card=(name:string,url:string,marker='')=>'<div class="bili-video-card"><div class="bili-video-card__wrap">'+
    '<div>'+marker+'</div><div><a href="'+url+'"><h3 class="bili-video-card__info--tit">'+name+'</h3></a></div></div></div>'
  const video='https://www.bilibili.com/video/'
  await context.route('https://search.bilibili.com/**',route=>route.fulfill({contentType:'text/html;charset=utf-8',
    body:'<title>机械臂 - 检索</title>'+
      card('升降桌直播间','https://live.bilibili.com/12345')+
      card('赞助短片',video+'promo','<span class="bili-video-card__stats--ad"></span>')+
      card('其他广告',video+'ad','<i class="ad-feedback-entry"></i>')+
      card('商品落地页','https://example.org/store')+
      card('机械臂的直播调试回放',video+'robot')+card('广告机机械臂维护',video+'maintenance')}))
  await context.route(video+'robot',route=>route.fulfill({contentType:'text/html;charset=utf-8',
    body:'<title>机械臂的直播调试回放</title><div id="v_desc">演示机械臂零位校准和抓取工件的完整操作。</div>'}))
  const list=await run('在 B 站搜机械臂')
  assert.equal(list.question,false,list.text)
  assert.deepEqual(driver.searchResults.map(item=>item.title),['机械臂的直播调试回放','广告机机械臂维护'])
  assert.doesNotMatch(JSON.stringify(list),/升降桌|赞助短片|其他广告|商品落地页/)
  const detail=await run('打开第一条并读取简介')
  assert.equal(detail.question,false,detail.text)
  assert.match(detail.text,/零位校准/)
  assert.ok(detail.refs.at(-1)?.quote.startsWith(video+'robot'))
  assert.ok(!requests.some(url=>url.includes('live.bilibili.com')||url.includes('example.org/store')))
})
test('搜索匹配 · B 站视频出现推广标识后旧序号不再可用',async t=>{
  const {run,context,driver,calls}=await setup(t)
  await context.route('https://search.bilibili.com/**',route=>route.fulfill({contentType:'text/html;charset=utf-8',
    body:'<title>视频检索</title><div class="bili-video-card"><h3 class="bili-video-card__info--tit">'+
      '<a href="https://www.bilibili.com/video/robot">装配流程</a></h3></div>'}))
  assert.equal((await run('在 B 站搜机械臂')).question,false)
  const ref=driver.searchResults[0].ref
  assert.ok(ref)
  await context.pages()[0].locator('.bili-video-card').evaluate(el=>{
    el.insertAdjacentHTML('beforeend','<span class="bili-video-card__stats--ad"></span>')
  })
  await assert.rejects(driver.describe(ref))
  const changed=await run('打开第一条')
  assert.equal(changed.question,true)
  assert.deepEqual(calls.map(c=>c.tool),['open'])
})
test('搜索匹配 · 登录墙后不提供序号，遇到同页空态停下，换词不跨接管',async t=>{
  const {run,context,calls,steps,handoff,driver}=await setup(t)
  await run('在 B 站搜机械臂')
  const page=context.pages()[0]
  await page.locator('body').evaluate(el=>el.insertAdjacentHTML('afterbegin','<div role="dialog">请先登录后查看搜索结果</div>'))
  const login=await run('打开第一条')
  assert.equal(login.question,true,login.text)
  assert.match(login.text,/登录/)
  assert.deepEqual(driver.searchResults,[])
  assert.equal(steps.at(-1)?.web?.state,'login')
  assert.equal((await run('改搜机械臂维护')).question,true)
  await page.locator('[role=dialog]').evaluate(el=>{
    el.innerHTML='<button>关闭</button>请先<a href="https://example.org/login">登录</a>后查看搜索结果'
  })
  const split=await run('重新读取当前页面')
  assert.equal(split.question,true,split.text)
  assert.equal(steps.at(-1)?.web?.state,'login')
  assert.deepEqual(driver.searchResults,[])
  await page.locator('[role=dialog]').evaluate(el=>el.outerHTML='<div class="search-empty">抱歉，没有找到相关视频</div>')
  assert.equal((await run('重新读取当前页面')).question,true)
  assert.equal(steps.at(-1)?.web?.state,'empty')
  handoff()
  assert.equal((await run('改搜机械臂维护')).question,true)
  assert.equal(steps.at(-1)?.web?.state,'changed')
  assert.deepEqual(calls.map(c=>c.tool),['open'])
})
test('搜索匹配 · 通用搜索明确无匹配时不下滚追推荐，也不将占位标题作为依据',async t=>{
  const {run,context,calls,driver,steps}=await setup(t)
  await context.route(searchEngine.url+'**',route=>route.fulfill({contentType:'text/html;charset=utf-8',body:
    '<title>机械壁 检索</title><div role="status">未找到相关结果</div><div class="result">'+searchCard('热搜','hot')+'</div>'}))
  const answer=await run('搜索机械壁，打开第一条')
  assert.equal(answer.question,true,answer.text)
  assert.deepEqual(driver.searchResults,[])
  assert.deepEqual(answer.refs,[])
  assert.equal(steps.at(-1)?.web?.state,'empty')
  assert.deepEqual(calls.map(c=>c.tool),['search'])
})
test('搜索匹配 · 原列表被空态替换后不能凭旧的第几条操作，恢复后需先重读',async t=>{
  const {run,context,driver,calls,steps}=await setup(t)
  await run('在 B 站搜机械臂')
  const ref=driver.searchResults[0].ref
  assert.ok(ref)
  const page=context.pages()[0]
  await page.locator('body').evaluate(el=>el.insertAdjacentHTML('beforeend','<div class="no-result">搜索结果为空，请换个关键词试试</div>'))
  await assert.rejects(driver.describe(ref))
  const empty=await run('打开第一条')
  assert.equal(empty.question,true,empty.text)
  assert.equal(steps.at(-1)?.web?.state,'empty')
  await page.locator('.no-result').evaluate(el=>el.remove())
  const old=await run('打开第一条')
  assert.equal(old.question,true)
  assert.equal(steps.at(-1)?.web?.state,'changed')
  assert.deepEqual(calls.map(c=>c.tool),['open'])
  assert.equal((await run('重新读取当前页面')).question,false)
  assert.equal((await run('打开第一条')).question,false)
  assert.deepEqual(calls.map(c=>c.tool),['open','click'])
})
test('搜索匹配 · 搜索结果跳到另一个无匹配的检索页时不向模型提供兜底推荐',async t=>{
  const {run,context,calls}=await setup(t)
  await context.route('https://search.bilibili.com/**',route=>{
    const initial=new URL(route.request().url()).searchParams.get('keyword')==='机械臂'
    const body=initial?'<h3 class="bili-video-card__info--tit"><a href="https://search.bilibili.com/all?keyword=arm">相关检索</a></h3>':
      '<div class="no-results">没有找到相关视频</div>'+recommendation
    return route.fulfill({contentType:'text/html;charset=utf-8',body:'<title>检索</title>'+body})
  })
  let sent=false
  const answer=await run('在 B 站搜机械臂，打开第一条，概括并保存为 复核.md','thread',async()=>{sent=true;return '不能发送'})
  assert.equal(answer.question,true,answer.text)
  assert.equal(sent,false)
  assert.doesNotMatch(JSON.stringify(answer),/晚餐/)
  assert.deepEqual(calls.map(c=>c.tool),['open','click'])
})
test('已读对照 · 同一批最近两个不同详情页并排，保留原列表，不联网、不调用模型、不写文件',async t=>{
  const {run,steps,calls,requests,context}=await setup(t)
  const current=()=>steps.at(-1)?.web
  await run('在 B 站搜机械臂')
  const titlesOnly=await run('对比刚才看的两条')
  assert.equal(titlesOnly.question,true)
  assert.equal(current()?.canCompare,undefined)
  await run('打开第一条')
  assert.equal(current()?.canCompare,undefined)
  const onlyOne=await run('对比刚才看的两条')
  assert.equal(onlyOne.question,true)
  assert.equal(current()?.canCompare,undefined)
  await run('打开第三条')
  assert.equal(current()?.canCompare,true)
  const before={requests:requests.slice(),calls:calls.slice(),tabs:context.pages().length}
  let sent=false
  const summarize=async()=>{sent=true;return '不能外发'}
  const pair=await run('对比刚才看的两条','thread',summarize)
  assert.equal(pair.question,false,pair.text)
  assert.deepEqual(pair.refs.map(r=>r.title),['文章 /p0','文章 /p2'])
  assert.deepEqual(current()?.comparison?.map(r=>r.rank),[1,3])
  assert.ok(current()?.comparison?.every(r=>r.kind==='article'&&r.readAt>0))
  assert.ok(pair.refs.every(r=>r.quote.includes('检查轴承')&&!r.quote.includes('站点导航栏')))
  assert.match(pair.text,/example\.org\/p0/)
  assert.match(pair.text,/example\.org\/p2/)
  assert.equal((await run('总结一下','thread',summarize)).question,true)
  assert.equal((await run('对比刚才看的两条，保存为 核验.txt','thread',summarize)).question,true)
  assert.equal(sent,false)
  assert.deepEqual({requests,calls,tabs:context.pages().length},before)
  assert.equal((await run('返回搜索结果')).question,false)
  assert.equal(current()?.canCompare,true)
  assert.equal((await run('把刚才看的两条并排对比一下')).question,false)
  await run('打开第二条')
  assert.equal((await run('对比刚才看的两条')).question,false)
  assert.deepEqual(current()?.comparison?.map(r=>r.rank),[3,2])
  assert.equal(requests.filter(u=>u.includes('search.bilibili.com')).length,1)
})
test('已读对照 · 标题、单独打开的网址和新一轮搜索不能凑成两篇正文',async t=>{
  const {run,steps}=await setup(t)
  await run('在 B 站搜机械臂，打开第一条，读取标题')
  await run('打开第二条')
  assert.equal((await run('对比刚才看的两条')).question,true)
  assert.equal(steps.at(-1)?.web?.comparison,undefined)
  await run('在 B 站搜保养，打开第一条')
  assert.equal((await run('对比刚才看的两条')).question,true)
  await run('打开 https://example.org/p2')
  const stopped=await run('对比刚才看的两条')
  assert.equal(stopped.question,true)
  assert.equal(stopped.refs.length,0)
})
test('已读对照 · 只有长标题和推荐链接的详情页也不计入正文',async t=>{
  const {run,context,steps}=await setup(t)
  await context.route('https://example.org/p1',route=>route.fulfill({contentType:'text/html;charset=utf-8',
    body:'<title>产品手册</title><main><h1>本页面只有标题和三个未打开的推荐链接，不包含任何实际的设备说明。</h1>'+
      '<a href="https://example.org/p2">推荐文章标题可以很长，但不能当作已经读到的正文。</a></main>'}))
  await run('在 B 站搜机械臂，打开第一条')
  await run('打开第二条')
  assert.equal(steps.at(-1)?.web?.canCompare,undefined)
  const answer=await run('对比刚才看的两条')
  assert.equal(answer.question,true)
  assert.doesNotMatch(answer.text,/推荐文章标题/)
})
test('已读对照 · 长正文保留已读原文前缀，不能因截断新增的省略号遗失整条',async t=>{
  const {run,context}=await setup(t)
  const text='复核控制器读数后，核对轴承温度并填写巡检周期。'.repeat(42)
  await context.route('https://example.org/p1',route=>route.fulfill({contentType:'text/html;charset=utf-8',
    body:'<title>长手册</title><article><h1>巡检方案</h1><p>'+text+'</p></article>'}))
  await run('在 B 站搜机械臂，打开第一条')
  await run('打开第二条')
  const answer=await run('对比刚才看的两条')
  assert.equal(answer.question,false,answer.text)
  assert.equal(answer.refs[1].quote.split('\n')[1],text.slice(0,360))
})
for(const change of ['first-closed','first-reloaded','list-reloaded','takeover','thread'] as const)
test('已读对照 · 旧依据不跨越页面或身份变化 '+change,async t=>{
  const {run,context,calls,requests,handoff,steps}=await setup(t)
  await run('在 B 站搜机械臂，打开第一条')
  await run('打开第二条')
  if(change==='first-closed')await context.pages()[1].close()
  if(change==='first-reloaded')await context.pages()[1].reload()
  if(change==='list-reloaded')await context.pages()[0].reload()
  if(change==='takeover')handoff()
  const before=[calls.length,requests.length]
  const answer=await run('对比刚才看的两条',change==='thread'?'another':'thread')
  assert.equal(answer.question,true)
  assert.deepEqual(answer.refs,[])
  assert.doesNotMatch(answer.text,/轴承|example\.org/)
  assert.equal(steps.at(-1)?.web?.comparison,undefined)
  assert.deepEqual([calls.length,requests.length],before)
})
test('网页回执 · 只保留实际核对的范围和有公开链接的序号，换页后先复核',async t=>{
  const {run,steps,handoff,calls}=await setup(t)
  const current=()=>steps.at(-1)?.web
  await run('在 B 站搜机械臂')
  assert.equal(current()?.scope,'results')
  assert.equal(current()?.state,'verified')
  assert.deepEqual(current()?.available,[1,2,3])
  assert.doesNotMatch(JSON.stringify(current()),/https:|机械臂|bilibili|维护手册/)
  await run('换一个')
  assert.equal(current()?.state,'choose')
  assert.deepEqual(current()?.available,[1,2,3])
  await run('打开第一条')
  assert.equal(current()?.scope,'page')
  assert.equal(current()?.canReturn,true)
  assert.equal(current()?.selected,1)
  assert.equal(current()?.available,undefined)
  await run('换一个')
  assert.equal(current()?.state,'choose')
  assert.equal(current()?.canReturn,true)
  handoff()
  await run('看下一条')
  assert.equal(current()?.state,'changed')
  assert.equal(current()?.available,undefined)
  assert.equal(current()?.canReturn,undefined)
  assert.equal(calls.filter(c=>c.tool==='click').length,1)
  await run('重新读取当前页面')
  handoff()
  let summarized=false
  const stopped=await run('总结网页内容','thread',async()=>{summarized=true;return '不应生成摘要'})
  assert.ok(stopped.question)
  assert.equal(current()?.state,'changed')
  assert.equal(summarized,false)
})
test('网页回执 · 直接打开搜索网址时也要核对真实标题，空列表不能送去总结',async t=>{
  const {run,steps,context}=await setup(t)
  const url=searchEngine.url+'?'+searchEngine.param+'=arm'
  const direct=await run('打开 '+url)
  assert.equal(direct.question,false,direct.text)
  assert.match(direct.text,/1\. 机械臂维护手册/)
  assert.deepEqual(steps.map(s=>s.title),['已核对网页内容'])
  await context.route(url,route=>route.fulfill({contentType:'text/html;charset=utf-8',body:'<title>arm 检索</title><nav>菜单</nav>'}))
  let sent=false
  const result=await run('打开 '+url+'，然后总结','thread',async()=>{sent=true;return '不应生成摘要'})
  assert.equal(result.question,true)
  assert.match(result.text,/没有可核对的结果标题/)
  assert.deepEqual(steps.slice(1).map(s=>s.title),['需要核对网页'])
  assert.equal(steps.at(-1)?.web?.scope,'unread')
  assert.equal(sent,false)
})
test('网页回执 · 视频页存在并不代表读到了简介',async t=>{
  const {run,steps,context}=await setup(t)
  await context.route('https://www.bilibili.com/video/**',route=>{
    const desc=route.request().url().includes('with-desc')?'<div id="v_desc">这段视频简介介绍了机械臂轴承检测和日常维护的详细操作。</div>':''
    return route.fulfill({contentType:'text/html;charset=utf-8',body:'<title>维护演示</title><nav>无关推荐链接</nav>'+desc})
  })
  const plain=await run('打开 https://www.bilibili.com/video/empty')
  assert.equal(plain.question,false,plain.text)
  assert.equal(steps.at(-1)?.web?.scope,'videoPage')
  assert.doesNotMatch(JSON.stringify(plain),/无关推荐/)
  const missing=await run('读取当前网页正文')
  assert.match(missing.text,/未读到可用的简介/)
  assert.doesNotMatch(JSON.stringify(missing),/无关推荐/)
  let sent=false
  const stopped=await run('总结当前页面','thread',async()=>{sent=true;return '伪摘要'})
  assert.ok(stopped.question)
  assert.match(stopped.text,/未读到可用的简介/)
  assert.equal(sent,false)
  const detail=await run('打开 https://www.bilibili.com/video/with-desc，读取正文')
  assert.match(detail.text,/日常维护/)
  assert.doesNotMatch(detail.text,/无关推荐/)
  assert.equal(steps.at(-1)?.web?.scope,'video')
  const summary=await run('总结当前页面','thread',async({text})=>{
    assert.match(text,/日常维护/)
    assert.doesNotMatch(text,/无关推荐/)
    return '核对轴承。'
  })
  assert.match(summary.text,/视频简介.*未播放或转写/)
})
test('网页回执 · 视频页先显示推荐栏后显示简介，只等待同页，避免重开或错读推荐',async t=>{
  const {run,steps,context,calls,desk}=await setup(t)
  const url='https://www.bilibili.com/video/slow'
  let visits=0
  await context.route(url,route=>{
    visits++
    return route.fulfill({contentType:'text/html;charset=utf-8',
      body:'<title>机械臂现场</title><nav>这是推荐栏</nav><p>其他热门视频随便看</p>'})
  })
  const inspect=desk.inspect.bind(desk)
  let observed=0
  desk.inspect=async signal=>{
    const result=await inspect(signal)
    if(++observed===1)await context.pages().at(-1)!.evaluate(()=>{
      const desc=document.createElement('div')
      desc.id='v_desc'
      desc.textContent='装配线先关闭停机报警，随后进行机械臂的轴承检测及维护，演示时间约五分钟。'
      document.body.append(desc)
    })
    return result
  }
  const detail=await run('打开 '+url+'，读取正文')
  assert.equal(detail.question,false,detail.text)
  assert.match(detail.text,/轴承检测及维护/)
  assert.doesNotMatch(JSON.stringify(detail),/推荐栏|热门视频/)
  assert.equal(steps.at(-1)?.web?.scope,'video')
  assert.equal(calls.filter(a=>a.tool==='open').length,1)
  assert.equal(visits,1)
})
test('连续网页 · 带工单的工作区也能打开新标签，已授权表单之外的链接仍经公开网络校验',async t=>{
  const {run,calls,requests}=await setup(t,0,true)
  const next=await run('在 B 站搜机械臂，打开第一条并读取正文')
  assert.equal(next.question,false,next.text)
  assert.match(next.text,/检查轴承/)
  assert.equal(requests.filter(url=>url==='https://example.org/p0').length,1)
  assert.equal(calls.filter(c=>c.tool==='click').length,1)
})
test('连续网页 · 新标签首个文档响应慢时只读等待，不重复点击',async t=>{
  const {run,calls,requests}=await setup(t,5100)
  const first=await run('在 B 站搜机械臂')
  assert.equal(first.question,false)
  const next=await run('打开第一条并读取标题和正文')
  assert.equal(next.question,false,next.text)
  assert.match(next.text,/检查轴承/)
  assert.equal(calls.filter(c=>c.tool==='click').length,1)
  assert.equal(requests.filter(u=>u==='https://example.org/p0').length,1)
})
test('连续网页 · 搜索后按序号打开真实标题链接，读回新标签，按明确文件名保存',async t=>{
  const {run,calls,requests}=await setup(t)
  const first=await run('在 B 站搜 机械臂')
  assert.equal(first.question,false,first.text)
  assert.match(first.text,/1. 机械臂维护手册/)
  const opened=await run('点开第二条并读取正文，保存为 巡检.txt')
  assert.equal(opened.question,false,opened.text)
  assert.match(opened.text,/检查轴承/)
  assert.doesNotMatch(opened.text,/站点导航栏/)
  assert.match(opened.text,/巡检.txt/)
  assert.ok(opened.refs.some(r=>r.quote.includes('https://example.org/p1')))
  assert.deepEqual(calls.map(a=>a.tool),['open','click','write_file'])
  assert.match(calls[2].value,/检查轴承/)
  assert.deepEqual(requests.filter(x=>x.includes('example.org')),['https://example.org/p1'])
  assert.match((await run('向下滚动一屏')).text,/第二屏/)
})
test('连续网页 · 同一条指令完成搜索、点击与无工具摘要，只传资料给模型',async t=>{
  const {run,calls}=await setup(t)
  let summaries=0
  const answer=await run('搜索机械臂，打开第一条并总结','thread',async evidence=>{
    summaries++
    assert.match(evidence.text,/检查轴承/)
    assert.doesNotMatch(JSON.stringify(evidence),/https?:|导航菜单|站点导航栏/)
    return '先查轴承和电流。'
  })
  assert.equal(answer.question,false,answer.text)
  assert.match(answer.text,/先查轴承和电流/)
  assert.equal(answer.refs.length,2)
  assert.equal(summaries,1)
  assert.deepEqual(calls.map(a=>a.tool),['search','click'])
})
test('连续网页 · 会话变化、接管、同址重载、同名换链接一律作废原序号',async t=>{
  const {run,calls,context,handoff}=await setup(t)
  assert.ok((await run('打开第一条')).question)
  for(const change of ['thread','handoff','reload','link']){
    assert.equal((await run('在 B 站搜机械臂')).question,false)
    const page=context.pages()[0]
    if(change==='handoff')handoff()
    if(change==='reload')await page.reload()
    if(change==='link')await page.locator('h3 a').first().evaluate(node=>node.setAttribute('href','https://example.org/changed'))
    const answer=await run('打开第一条',change==='thread'?'other':'thread')
    assert.ok(answer.question,change+' '+answer.text)
    assert.doesNotMatch(answer.text,/已打开/)
    assert.equal(calls.filter(a=>a.tool==='click').length,0)
  }
})
test('连续网页 · 交接后仅核对当前页面，阻止重复步骤和额外文件操作',async t=>{
  const {run,calls,handoff}=await setup(t)
  const answer=await run('打开 https://example.org/，总结并保存为 摘要.txt','thread',async()=>{
    handoff()
    return '不应写入'
  })
  assert.ok(answer.question)
  assert.match(answer.text,/交还|接管/)
  assert.doesNotMatch(answer.text,/不应写入/)
  assert.deepEqual(calls.map(a=>a.tool),['open'])
})
test('连续网页 · 验证页停下，只报告已核对的搜索结果，不触发摘要或保存',async t=>{
  const {run,calls,showGate,steps}=await setup(t)
  showGate()
  const answer=await run('在 B 站搜机械臂，打开第一个，概括并保存为 备注.txt')
  assert.ok(answer.question)
  assert.match(answer.text,/验证/)
  assert.equal(steps.at(-1)?.web?.state,'verification')
  assert.equal(steps.at(-1)?.web?.scope,'results')
  assert.equal(steps.at(-1)?.web?.available,undefined)
  assert.deepEqual(calls.map(a=>a.tool),['open','click'])
})

test('连续网页 · 站内追搜仅从上一轮已核对的站点发起，不能猜站点或发送敏感词',async t=>{
  const {run,calls,handoff}=await setup(t)
  for(const line of ['再搜一下客户名单','换个词搜 内部预算','再搜 机械臂，然后发给同事'])
    assert.equal(webTask(line),null,line)
  assert.ok((await run('再搜机械臂')).question)
  assert.equal(calls.length,0)
  assert.equal((await run('在 B 站搜机械臂')).question,false)
  const refined=await run('再搜一下机械臂维护，列出前三条结果')
  assert.equal(refined.question,false,refined.text)
  assert.deepEqual(calls.map(c=>c.tool),['open','open'])
  assert.equal(new URL(calls[1].target).searchParams.get('keyword'),'机械臂维护')
  assert.equal(new URL(calls[1].target).hostname,'search.bilibili.com')
  handoff()
  assert.ok((await run('站内搜机械臂')).question)
  assert.equal(calls.length,2)
  assert.equal((await run('重新读取当前页面')).question,false)
  assert.equal((await run('改搜 机械臂维修，点开第一条并读取标题')).question,false)
  assert.deepEqual(calls.map(c=>c.tool),['open','open','open','click'])
  assert.ok((await run('再搜机械臂')).question,'不能把来源站点之外的页面默认当成百度')
  assert.equal(calls.length,4)
})
test('连续网页 · 站点拦截、无链接与摘要失败均保留前一步证据',async t=>{
  const {run,context,calls,steps}=await setup(t)
  assert.equal((await run('在 B 站搜机械臂')).question,false)
  const missing=await run('打开第三条并总结','thread',async()=>{throw Error('模型本次未返回摘要。')})
  assert.ok(missing.question)
  assert.match(missing.text,/模型|摘要/)
  assert.ok(missing.refs.some(r=>r.title==='文章 /p2'))
  assert.equal(steps.at(-1)?.web?.state,'incomplete')
  assert.equal(steps.at(-1)?.web?.scope,'page')
  assert.equal(steps.at(-1)?.web?.canReturn,undefined)
  assert.equal((await run('在 B 站搜机械臂')).question,false)
  await context.pages().at(-1)!.locator('h3 a').first().evaluate(a=>a.removeAttribute('href'))
  const unavailable=await run('点开第一条')
  assert.ok(unavailable.question)
  assert.match(unavailable.text,/可用公开链接|变化/)
  assert.equal(calls.filter(c=>c.tool==='click').length,1)
})

test('连续网页 · 强制停止在摘要返回后仍然生效，不会建立文件或继续下一轮',async t=>{
  const {run,calls,stop}=await setup(t)
  const task=run('在 B 站搜机械臂，打开第一条，概括并保存为 复核.md','thread',async(_,signal)=>{
    stop.abort()
    assert.equal(signal.aborted,true)
    return '已停止任务的迟到答复'
  })
  await assert.rejects(task,{name:'AbortError'})
  assert.deepEqual(calls.map(c=>c.tool),['open','click'])
})
test('连续网页 · 结果锚点换成会议邀请后停止，引用和步骤不带准入口令',async t=>{
  const {run,calls,context,notes}=await setup(t)
  await run('在 B 站搜机械臂')
  await context.pages()[0].locator('h3 a').first().evaluate(a=>a.setAttribute('href','https://meeting.tencent.com/dm/fake?pwd=NoOutbound'))
  const answer=await run('打开第一条')
  assert.equal(answer.question,true)
  assert.deepEqual(calls.map(c=>c.tool),['open'])
  assert.doesNotMatch(JSON.stringify({answer,notes}),/NoOutbound|meeting\.tencent/)
})

test('连续网页 · 交还时本人已打开指定网址，直接读取现场且不重放导航',async t=>{
  const {run,context,calls,handoff}=await setup(t)
  context.pages()[0].once('domcontentloaded',handoff)
  const answer=await run('打开 https://example.org/p1，读取标题和正文')
  assert.equal(answer.question,false,answer.text)
  assert.match(answer.text,/交还/)
  assert.match(answer.text,/轴承/)
  assert.deepEqual(calls.map(c=>c.tool),['open'])
  assert.match((await run('读取标题')).text,/文章 \/p1/)
})

for(const sameTab of [false,true])test('连续网页 · 口语追搜、返回、换一条和摘要，保持原列表且不重复查询 '+(sameTab?'普通链接':'弹窗链接'),async t=>{
  const {run,context,calls,requests}=await setup(t,0,false,sameTab)
  const home=await run('打开浏览器搜bilibili')
  assert.equal(home.question,false,home.text)
  const search=await run('在里面搜机械臂')
  assert.match(search.text,/2. 三维仿真/)
  const second=await run('帮我再看看第二条')
  assert.equal(second.question,false,second.text)
  assert.match(second.text,/文章 \/p1/)
  assert.equal(context.pages().length,2)
  const repeated=await run('再看一下第二条')
  assert.match(repeated.text,/文章 \/p1/)
  const answer=await run('读完以后总结这个页面','thread',async({title,text})=>{
    assert.match(title,/文章 \/p1/)
    assert.match(text,/轴承/)
    assert.doesNotMatch(text,/三维仿真|导航栏|example\.org|搜索结果/)
    return '检查轴承。'
  })
  assert.equal(answer.question,false,answer.text)
  const returned=await run('返回')
  assert.match(returned.text,/搜索列表/)
  assert.match(returned.text,/3. 行业观察/)
  const clarify=await run('换一个')
  assert.equal(clarify.question,true)
  assert.match(clarify.text,/第 3 条/)
  assert.equal(calls.filter(a=>a.tool==='click').length,1)
  const third=await run('看下一条')
  assert.equal(third.question,false,third.text)
  assert.match(third.text,/文章 \/p2/)
  assert.match((await run('换下一个视频')).text,/最后一条/)
  assert.match((await run('帮我再看看第一条')).text,/文章 \/p0/)
  assert.equal(calls.filter(a=>a.tool==='click').length,3)
  assert.equal(requests.filter(url=>url.includes('search.bilibili.com')).length,1)
  assert.deepEqual(requests.filter(url=>url.includes('example.org')),['https://example.org/p1','https://example.org/p2','https://example.org/p0'])
})

test('连续网页 · 没有授权、来源或连续收据时不浏览历史、不外发检索和摘要',async t=>{
  const {run,desk,calls,requests}=await setup(t)
  for(const line of ['在里面搜机械臂','返回','换一个','看下一条','帮我再看看第二条']){
    const answer=await run(line)
    assert.ok(answer.question,line)
  }
  let callsToSummary=0
  for(const line of ['打开浏览器搜bilibili','在里面搜机械臂','帮我再看看第二条','读完以后总结这个页面','返回','换一个']){
    const denied=Object.assign(Error('没有访问权限'),{statusCode:403})
    await assert.rejects(browseLocal(desk,webTask(line)!,new AbortController().signal,
      async()=>{throw denied},{id:'forbidden',turn:'no-access'},async()=>{callsToSummary++;return '不应调用'}),{statusCode:403})
  }
  assert.equal(callsToSummary,0)
  assert.equal(calls.length,0)
  assert.equal(requests.length,0)
  await run('打开 https://example.org/p0')
  assert.ok((await run('返回')).question)
  assert.deepEqual(calls.map(x=>x.tool),['open'])
})
for(const change of ['reload','closed','reordered','hidden-url','handoff','thread']){
  test('连续网页 · 结果页关联失效时终止，不能沿用旧列表打开下一条 '+change,async t=>{
    const {run,context,calls,requests,handoff,notes}=await setup(t)
    assert.equal((await run('在 B 站搜机械臂，打开第一条')).question,false)
    const [source]=context.pages()
    if(change==='reload')await source.reload()
    if(change==='closed')await source.close()
    if(change==='reordered')await source.locator('h3 a').last().evaluate(a=>{a.textContent='已经替换了标题'})
    if(change==='hidden-url')await source.locator('h3 a').first().evaluate(a=>a.setAttribute('href','https://meeting.tencent.com/dm/demo?pwd=NeverShare'))
    if(change==='handoff')handoff()
    let summarized=false
    const seen=requests.length
    const answer=await run('看下一条并总结，保存为 摘要.txt',change==='thread'?'other':'thread',async()=>{summarized=true;return '不可发送'})
    assert.equal(answer.question,true,answer.text)
    assert.doesNotMatch(JSON.stringify({answer,notes}),/NeverShare|meeting\.tencent|不可发送/)
    assert.equal(summarized,false)
    assert.equal(calls.filter(x=>x.tool==='click').length,1)
    assert.equal(calls.filter(x=>x.tool==='write_file').length,0)
    assert.equal(requests.length,seen)
  })
}
test('连续网页 · 返回列表时交由本人控制，交还后不重放下一次点击',async t=>{
  const {run,desk,calls,requests,handoff}=await setup(t)
  await run('在 B 站搜机械臂，打开第一条')
  const act=desk.act.bind(desk)
  t.mock.method(desk,'act',async(...args:Parameters<Workspace['act']>)=>{
    const value=await act(...args)
    if(args[0].tool==='back')handoff()
    return value
  })
  const answer=await run('看下一条')
  assert.equal(answer.question,true)
  assert.match(answer.text,/接管|交还/)
  assert.deepEqual(calls.map(x=>x.tool),['open','click','back'])
  assert.equal(requests.length,2)
})
