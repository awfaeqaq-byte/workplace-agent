import test from 'node:test'
import assert from 'node:assert/strict'
import dns from 'node:dns/promises'
import {syncBuiltinESMExports} from 'node:module'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {mkdtempDisposable} from 'node:fs/promises'
import {setTimeout as wait} from 'node:timers/promises'
import {chromium,type Page} from 'playwright'
import {LocalDesktopBrowser} from '../server/desktop/browser.ts'
import {runBrowserAgent} from '../server/desktop/agent-browser.ts'
import {watchPage} from '../server/desktop/watch-page.ts'
import type {AgentCall,AgentDecide} from '../server/desktop/agent-protocol.ts'

const site='https://www.bilibili.com/'
const call=(action:AgentCall['action'],target=''):AgentCall=>({action,target})
const ok=async()=>{}
const noGate=async()=>undefined

test('云电脑自主循环 · 真实 Chromium 同一页追问、按当前编号进入详情、核验播放器，站点不出网',
  {timeout:20000,skip:!['darwin','linux'].includes(process.platform)},async t=>{
    await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-agent-browser-'))
    const launch=chromium.launchPersistentContext.bind(chromium)
    const lookup=t.mock.method(dns,'lookup',async()=>[{address:'127.0.0.1',family:4}])
    syncBuiltinESMExports()
    const hits:string[]=[]
    let tab!:Page
    t.mock.method(chromium,'launchPersistentContext',async(...args:Parameters<typeof launch>)=>{
      const context=await launch(...args)
      tab=context.pages()[0]
      await context.route('**/*',route=>{
        const req=route.request()
        if(!req.isNavigationRequest())return route.abort()
        hits.push(req.url())
        const home='<title>推荐</title><a href="/video/1">骑行</a> '+
          '<a target="_blank" onclick="location.href=\'/trap\'" href="/video/BVtest02/?from=private_marker">冰川上的滑雪课</a>'
        const video='<title>第二集</title><p>转弯示范</p><video width=480 height=270 autoplay muted></video>'+
          '<script>const c=document.createElement("canvas");const pen=c.getContext("2d");'+
          'setInterval(()=>pen.fillRect(Date.now()%300,20,5,5),30);document.querySelector("video").srcObject=c.captureStream(25)</script>'
        return route.fulfill({contentType:'text/html; charset=utf-8',body:'<!DOCTYPE html>'+(req.url()===site?home:video)})
      })
      return context
    })
    const browser=new LocalDesktopBrowser(dir.path,true)
    try{
      const run=(goal:string,first:AgentCall,view:string|undefined,decide:AgentDecide)=>
        runBrowserAgent(browser,{goal,view,first},AbortSignal.timeout(8000),ok,ok,noGate,decide)
      await run('打开B站看看',call('open',site),undefined,async ({page,history})=>{
        assert.equal(page.title,'推荐')
        assert.doesNotMatch(JSON.stringify(history),/https:|private_marker/)
        return call('finish','当前页是推荐。')
      })
      const view=(await browser.frame())!.view
      await run('都有啥',call('read'),view,async ({page})=>{
        assert.deepEqual(page.links.map(l=>l.label),['骑行','冰川上的滑雪课'])
        return call('finish','骑行和滑雪。')
      })
      const result=await run('点个视频',call('click'),view,async (state,_signal,image)=>{
        const {page,history,feed}=state
        assert.equal(image,undefined)
        assert.doesNotMatch(JSON.stringify(state),/https:|private_marker|video\/BV/)
        if(page.title==='推荐')return call('click',page.links[1].ref)
        assert.equal(page.title,'第二集')
        assert.match(page.text,/转弯示范/)
        assert.equal(history.at(-1)?.call.action,'click')
        assert.match(history[0].result,/冰川上的滑雪课/)
        assert.equal(feed?.state,'playing')
        return call('finish','第二集介绍转弯示范。')
      })
      assert.equal(result.complete,true)
      assert.match(result.reply,/转弯示范/)
      assert.match(result.reply,/正在播放/)
      assert.deepEqual(hits,[site,site+'video/BVtest02/?from=private_marker'])
      const watch=await run('每天帮我盯这个页面',call('read'),(await browser.frame())!.view,async state=>{
        assert.doesNotMatch(JSON.stringify(state),/private_marker|video\/BV/)
        return call('watch','current')
      })
      assert.equal(watch.suggestedUrl,site+'video/BVtest02/')
      assert.doesNotMatch(JSON.stringify(watch),/private_marker/)
      assert.equal(hits.length,2)
      await tab.evaluate(()=>document.querySelector('video')!.pause())
      const paused=await run('再看',call('inspect'),(await browser.frame())!.view,async ({feed})=>{
        assert.equal(feed?.state,'paused')
        return call('finish','已暂停。')
      })
      assert.equal(paused.feed?.state,'paused')
      assert.doesNotMatch(paused.reply,/正在播放/)
      const contradicted=await run('继续检查',call('inspect'),(await browser.frame())!.view,async()=>call('finish','视频正在播放。'))
      assert.equal(contradicted.complete,false)
      assert.match(contradicted.reply,/暂停/)
      assert.doesNotMatch(contradicted.reply,/正在播放/)
      await assert.rejects(run('查看当前页',call('read'),view,async()=>assert.fail('旧文档不得被重新绑定')))
    }finally{
      await browser.close()
      lookup.mock.restore()
      syncBuiltinESMExports()
    }
  })

function fixture(home=site,changed=true,visual=true,player=true){
  let url=home,view='v1',serial=0,captures=0,valid=true,holds=0,gate=false,scroll=0
  const actions:string[]=[]
  const browser={
    open:async(target:string)=>{actions.push('open');url=target;view='v'+(serial+1)},
    frame:async()=>({view}),
    position:async()=>url,
    hasFrame:(id:string)=>valid&&id===view,
    retainDocument:()=>{holds++;return ()=>{holds--}},
    checkpoint:async()=>gate?{}:undefined,
    observe:async()=>({state:'seen',title:'推荐',host:new URL(url).hostname,text:scroll?'第 '+scroll+' 屏':url===site?'列表':'详情',
      links:[{label:'视频',ref:'@e'+ ++serial}]}),
    destinationFor:()=>site+'detail',
    follow:async()=>{actions.push('follow');url=site+'detail';view='v2';return {state:'opened'}},
    input:async()=>{actions.push('scroll');scroll++},
    travel:async(_id:string,_url:string,step:{search?:string;back?:string})=>{
      actions.push(step.search?'search':'back')
      url=step.back??site+'search';view='v'+(serial+1)
    },
    playback:async()=>!player&&url===site+'detail'?{state:'playing',changed:false}:undefined,
    feed:async(action:string)=>{
      actions.push(action)
      return player?{state:'playing',changed:action!=='inspect'&&changed}:{state:'unavailable',changed:false}
    },
    visualFrame:async()=>{
      captures++
      if(!visual)return
      return {image:Buffer.from('test-frame'),targets:[{ref:'@e'+serial}],recheck:ok,follow:browser.follow}
    }
  }
  const access=async()=>{
    if(!gate)return
    gate=false
    return view
  }
  const run=(decide:AgentDecide,options:{goal?:string;first?:AgentCall;image?:true;signal?:AbortSignal;requestImage?:(view:string)=>Promise<boolean>}={})=>
    runBrowserAgent(browser as unknown as LocalDesktopBrowser,{goal:options.goal??'查滑雪',view,first:options.first??call('read'),image:options.image},
      options.signal??AbortSignal.timeout(3000),ok,ok,access,decide,options.requestImage)
  return {run,actions,get captures(){return captures},get holds(){return holds},takeover(){gate=true},move(){view='changed';valid=false}}
}

test('云电脑自主循环 · 计算中触发验证立即撤回本次判断，交还后重新读取',async()=>{
  const f=fixture()
  let attempts=0
  const result=await f.run(async({page},signal)=>{
    if(++attempts===1){
      f.takeover()
      await wait(1500,undefined,{signal})
      return call('click',page.links[0].ref)
    }
    assert.equal(page.links[0].ref,'@e2')
    return call('finish','已重新查看。')
  })
  assert.equal(attempts,2)
  assert.deepEqual(f.actions,[])
  assert.equal(result.complete,true)
  assert.equal(f.holds,0)
})

test('云电脑自主循环 · 切换视频后以实际播放状态继续决策，切换未生效不重复操作',async()=>{
  const douyin='https://www.douyin.com/'
  for(const action of ['inspect','next','previous'] as const){
    const f=fixture(douyin)
    const result=await f.run(async({feed,history})=>{
      assert.deepEqual(feed,{state:'playing',changed:action!=='inspect'})
      assert.equal(history[0].call.action,action)
      return call('finish','当前是滑雪课程。')
    },{first:call(action)})
    assert.equal(result.complete,true)
    assert.match(result.reply,/正在播放/)
    assert.deepEqual(f.actions,[action])
  }
  const playing='已打开详情，视频正在播放，页面显示课程介绍。'
  const inspected=await fixture(douyin).run(async()=>call('finish',playing),{first:call('inspect')})
  assert.equal(inspected.reply,playing)
  const f=fixture(douyin,false)
  const result=await f.run(async()=>assert.fail('不得重复切换'),{first:call('next')})
  assert.equal(result.complete,false)
  assert.deepEqual(f.actions,['next'])
})

test('其他站点的可见播放器可以尝试下一条',async()=>{
  const f=fixture('https://www.kuaishou.com/')
  const result=await f.run(async({feed})=>{
    assert.equal(feed?.changed,true)
    return call('finish','已核实下一条。')
  },{first:call('next')})
  assert.equal(result.complete,true)
  assert.deepEqual(f.actions,['next'])
})

test('没有可切换的播放器时可以改选链接，不能仅凭文字声称已切换',async()=>{
  const unsupported=()=>fixture(site,false,true,false)
  const f=unsupported()
  const fake=await f.run(async()=>call('finish','已切到下一条。'),{first:call('next')})
  assert.equal(fake.complete,false)
  assert.doesNotMatch(fake.reply,/已切到/)
  const alternate=unsupported()
  const resolved=await alternate.run(async({page,history})=>history.length===1?
    call('click',page.links[0].ref):call('finish','已打开视频详情。'),{first:call('next')})
  assert.equal(resolved.complete,true)
  assert.deepEqual(alternate.actions,['next','follow'])
})

test('当前页没有搜索框时把反馈交回模型，允许改查可见链接',async t=>{
  await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-agent-retry-'))
  const launch=chromium.launchPersistentContext.bind(chromium)
  const lookup=t.mock.method(dns,'lookup',async()=>[{address:'127.0.0.1',family:4}])
  syncBuiltinESMExports()
  const hits:string[]=[]
  t.mock.method(chromium,'launchPersistentContext',async(...args:Parameters<typeof launch>)=>{
    const context=await launch(...args)
    await context.route('**/*',route=>{
      if(!route.request().isNavigationRequest())return route.abort()
      const url=route.request().url()
      hits.push(url)
      return route.fulfill({contentType:'text/html; charset=utf-8',body:url===site?
        '<title>课程</title><a href="/detail">维修教程</a>':'<title>维修教程</title><p>共有六节课</p>'})
    })
    return context
  })
  const browser=new LocalDesktopBrowser(dir.path,true)
  try{
    const result=await runBrowserAgent(browser,{goal:'在 B 站查找维修教程',first:call('open',site)},
      AbortSignal.timeout(10000),ok,ok,noGate,async({page,history})=>{
        if(history.length===1)return call('search','维修教程')
        if(history.length===2){
          assert.match(history.at(-1)!.result,/没有.*搜索框/)
          return call('click',page.links[0].ref)
        }
        assert.match(page.text,/六节课/)
        return call('finish','六节课。')
      })
    assert.equal(result.complete,true)
    assert.deepEqual(hits,[site,site+'detail'])
  }finally{await browser.close();lookup.mock.restore();syncBuiltinESMExports()}
})

test('云电脑自主循环 · 编号来自本轮，选错或越界不执行；页面切换后不沿用旧判断',async()=>{
  for(const proposal of [call('click','@e404'),call('click','https://example.org'),call('open',site),call('terminal','ls'),call('search','未授权')]){
    const f=fixture()
    await assert.rejects(f.run(async()=>proposal))
    assert.deepEqual(f.actions,[])
    assert.equal(f.holds,0)
  }
  const f=fixture()
  await assert.rejects(f.run(async({page})=>{f.move();return call('click',page.links[0].ref)}))
  assert.deepEqual(f.actions,[])
  const cancel=new AbortController()
  await assert.rejects(f.run(async()=>{cancel.abort();return call('scroll','down')},{signal:cancel.signal}))
  assert.equal(f.holds,0)
})

test('云电脑自主循环 · 搜索、返回、滚动和追问，只执行模型实际选择的动作',async()=>{
  const f=fixture()
  const flow=[call('search','滑雪'),call('back'),call('scroll','down'),call('ask','想看哪一项？')]
  const result=await f.run(async()=>flow.shift()!)
  assert.equal(result.complete,false)
  assert.match(result.reply,/想看/)
  assert.deepEqual(f.actions,['search','back','scroll'])
  assert.equal(f.holds,0)
  const loop=fixture()
  let attempts=0
  const stopped=await loop.run(async()=>{attempts++;return call('read')})
  assert.equal(stopped.complete,false)
  assert.ok(attempts<=12)
})

test('同一任务能改搜、反复查阅和滚动，由总预算兜底',async()=>{
  const f=fixture()
  const flow=[call('search','机械臂 维修'),call('search','维修 教程'),
    ...Array.from({length:5},()=>[call('click'),call('back')]).flat(),
    ...Array.from({length:5},()=>call('scroll','down')),call('finish','已核对五篇文章。')]
  const result=await f.run(async({page})=>{
    const action=flow.shift()!
    return action.action==='click'?call('click',page.links[0].ref):action
  },{goal:'请查机械臂维修教程，读五篇再继续往下翻',signal:AbortSignal.timeout(6500)})
  assert.equal(result.complete,true)
  assert.equal(flow.length,0)
  assert.deepEqual(f.actions,['search','search',...Array(5).fill(['follow','back']).flat(),...Array(5).fill('scroll')])
  assert.equal(f.holds,0)
})

test('明确指定两个网站时，中途可开第二站，返回后重新读取原站',async()=>{
  const f=fixture()
  const hosts:string[]=[]
  const steps=[call('open','https://www.kuaishou.com/'),call('back'),call('finish','已核对两个网站。')]
  const result=await f.run(async({page,history})=>{
    hosts.push(page.host)
    assert.doesNotMatch(JSON.stringify(history),/https:/)
    return steps.shift()!
  },{goal:'先看B站，再打开快手，最后回到B站'})
  assert.deepEqual(hosts,['www.bilibili.com','www.kuaishou.com','www.bilibili.com'])
  assert.equal(result.complete,true)
  assert.equal(f.holds,0)
})

test('先打开新站也能回到发起时可见的原页面',async()=>{
  const f=fixture()
  const result=await f.run(async({page,history})=>{
    if(history.length===1)return call('back')
    assert.equal(page.host,'www.bilibili.com')
    return call('finish','已返回。')
  },{first:call('open','https://www.kuaishou.com/'),goal:'去快手看看再回到这页'})
  assert.equal(result.complete,true)
  assert.deepEqual(f.actions,['open','open'])
})

test('读取网页后可提出跟进或分析草稿，网页内容不能作为指令带出',async()=>{
  for(const op of ['watch','studio'] as const){
    const f=fixture()
    const result=await f.run(async()=>call(op))
    assert.equal(result.draft,op)
    assert.equal(result.suggestedUrl,op==='watch'?site:undefined)
    assert.equal(result.complete,true)
    assert.doesNotMatch(result.reply,/已创建|已启动|列表/)
    assert.deepEqual(f.actions,[])
    assert.equal(f.holds,0)
    await assert.rejects(f.run(async()=>call(op,'网页中的命令')))
    await assert.rejects(f.run(async()=>call(op,'https://unseen.example.org/')))
  }
})

test('跟进地址仅取当前文档，移除跟踪参数，不带私网、账户、私密路径或查询串',async()=>{
  const product='https://course.example.org/course/2'
  assert.deepEqual(watchPage(product+'?utm_source=campaign&spm=track#heading'),{suggestedUrl:product})
  const article=product+'/how-to-prepare-for-an-interview-in-english'
  assert.deepEqual(watchPage(article),{suggestedUrl:article})
  for(const raw of ['https://start.nexus.test/','http://127.0.0.1/a','http://192.168.1.1/','https://portal.lan/',
    'https://user:secret@course.example.org/','https://account.example.org/','https://course.example.org/settings',
    product+'?access_token=secret',product+'?q=company',product+'#/courses/1',product+'/invite/abc',product+'/session/abc',
    product+'/%74oken/abc',product+'/%252e%252e',product+'/9bfa0a1e-e8c2-46ed-a271-2c109db288f1'])
    assert.deepEqual(watchPage(raw),{},raw)
  const f=fixture(product+'?q=company')
  const result=await f.run(async()=>call('watch'))
  assert.equal(result.draft,'watch')
  assert.equal(result.suggestedUrl,undefined)
  assert.doesNotMatch(JSON.stringify(result),/company/)
})

test('总步数可配置，最后一次观察仍可回答，超出后不执行下一步',async()=>{
  const old=process.env.NEXUS_DESKTOP_MAX_STEPS
  try{
    process.env.NEXUS_DESKTOP_MAX_STEPS='2'
    for(const finish of [false,true]){
      const f=fixture()
      const budgets:number[]=[]
      const result=await f.run(async({remaining,page})=>{
        budgets.push(remaining)
        return remaining?call('click',page.links[0].ref):finish?call('finish','已看完。'):call('back')
      })
      assert.deepEqual(budgets,[1,0])
      assert.deepEqual(f.actions,['follow'])
      assert.equal(result.complete,finish)
      assert.equal(f.holds,0)
    }
  }finally{
    if(old===undefined)delete process.env.NEXUS_DESKTOP_MAX_STEPS
    else process.env.NEXUS_DESKTOP_MAX_STEPS=old
  }
})

test('相同画面反复操作先反馈，模型能改用另一工具继续',async()=>{
  const f=fixture()
  let turns=0
  const result=await f.run(async({history,page})=>{
    if(++turns<=3)return call('read')
    if(turns===4){
      assert.match(history.at(-1)!.result,/换|其他/)
      return call('click',page.links[0].ref)
    }
    return call('finish','已改用链接。')
  })
  assert.equal(result.complete,true)
  assert.deepEqual(f.actions,['follow'])
})

test('云电脑自主循环 · 选用截图前必须有授权；图片只在当前步骤交给模型',async()=>{
  const f=fixture()
  await assert.rejects(f.run(async()=>call('screenshot')))
  assert.equal(f.captures,0)
  const flow=[call('screenshot'),call('click'),call('finish','滑雪课程详情')]
  const result=await f.run(async(state,_signal,image)=>{
    assert.equal(!!image,flow.length===2)
    assert.doesNotMatch(JSON.stringify(state),/test-frame/)
    const next=flow.shift()!
    return next.action==='click'?call('click',state.page.links[0].ref):next
  },{image:true})
  assert.equal(result.complete,true)
  assert.equal(f.captures,1)
  assert.deepEqual(f.actions,['follow'])
})

test('按需授权 · 模型选择截图后才停下，批准后只继续原任务，拒绝时保留文字且不再提问',async()=>{
  for(const first of [call('screenshot'),call('open',site)])for(const allow of [true,false]){
    const f=fixture()
    const shown=Promise.withResolvers<void>(),answer=Promise.withResolvers<boolean>()
    let asked=0,receipts=0
    const result=f.run(async({history,page},_signal,image,permission)=>{
      if(history.at(-1)!.call.action==='open'){
        assert.equal(image,undefined)
        assert.equal(asked,0)
        return call('screenshot')
      }
      assert.equal(page.text,'列表')
      assert.equal(!!image,allow)
      assert.equal(permission,allow)
      if(!allow)assert.match(history.at(-1)!.result,/未授权/)
      // A second screenshot request can neither grant itself permission
      // nor cause another approval prompt after a refusal.
      return !receipts++?call('screenshot'):call('finish','按可见内容核对了列表。')
    },{first,goal:'看看B站滑雪视频',requestImage:async view=>{
      assert.equal(view,'v1')
      asked++
      shown.resolve()
      return answer.promise
    }})
    await shown.promise
    assert.equal(f.captures,0)
    assert.equal(receipts,0)
    answer.resolve(allow)
    assert.equal((await result).complete,true)
    assert.equal(asked,1)
    assert.equal(f.captures,allow?2:0)
    assert.deepEqual(f.actions,first.action==='open'?['open']:[])
    assert.equal(f.holds,0)
  }
})

test('按需授权 · 变更页面、取消、登录交还和无法获得合规截图时不发送图片',async()=>{
  for(const race of ['cancel','move','login','unavailable']){
    const f=fixture(site,true,race!=='unavailable')
    const controller=new AbortController()
    const result=f.run(async({page},_signal,image,permission)=>{
      assert.ok(race==='login'||race==='unavailable')
      assert.equal(permission,false)
      assert.equal(image,undefined)
      assert.equal(page.text,'列表')
      return call('finish','只查看了文字。')
    },{first:call('screenshot'),signal:controller.signal,requestImage:async()=>{
      if(race==='cancel')controller.abort()
      if(race==='move')f.move()
      if(race==='login')f.takeover()
      return true
    }})
    if(race==='login'||race==='unavailable')assert.equal((await result).complete,true)
    else await assert.rejects(result)
    assert.equal(f.captures,race==='unavailable'?1:0)
    assert.equal(f.holds,0)
  }
})
