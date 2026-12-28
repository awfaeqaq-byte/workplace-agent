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

function fixture(home=site,changed=true){
  let url=home,view='v1',serial=0,captures=0,valid=true,holds=0,gate=false
  const actions:string[]=[]
  const browser={
    open:async()=>{actions.push('open')},
    frame:async()=>({view}),
    position:async()=>url,
    hasFrame:(id:string)=>valid&&id===view,
    retainDocument:()=>{holds++;return ()=>{holds--}},
    checkpoint:async()=>gate?{}:undefined,
    observe:async()=>({state:'seen',title:'推荐',host:new URL(url).hostname,text:url===site?'列表':'详情',
      links:[{label:'视频',ref:'@e'+ ++serial}]}),
    destinationFor:()=>site+'detail',
    follow:async()=>{actions.push('follow');url=site+'detail';view='v2';return {state:'opened'}},
    input:async()=>{actions.push('scroll')},
    travel:async(_id:string,_url:string,step:{search?:string;back?:string})=>{
      actions.push(step.search?'search':'back')
      url=step.back??site+'search';view='v'+(serial+1)
    },
    playback:async()=>undefined,
    feed:async(action:string)=>{
      actions.push(action)
      return {state:'playing',changed:action!=='inspect'&&changed}
    },
    visualFrame:async()=>{
      captures++
      return {image:Buffer.from('test-frame'),targets:[{ref:'@e'+serial}],recheck:ok,follow:browser.follow}
    }
  }
  const access=async()=>{
    if(!gate)return
    gate=false
    return view
  }
  const run=(decide:AgentDecide,options:{first?:AgentCall;image?:true;signal?:AbortSignal}={})=>
    runBrowserAgent(browser as unknown as LocalDesktopBrowser,{goal:'查滑雪',view,first:options.first??call('read'),image:options.image},
      options.signal??AbortSignal.timeout(3000),ok,ok,access,decide)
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

test('云电脑自主循环 · 按原话搜索、返回、滚动和追问，只执行模型实际选择的动作',async()=>{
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
