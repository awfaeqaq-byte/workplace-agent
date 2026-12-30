import assert from 'node:assert/strict'
import dns from 'node:dns/promises'
import {mkdtempDisposable} from 'node:fs/promises'
import {syncBuiltinESMExports} from 'node:module'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {chromium} from 'playwright'
import type {codexGenerate} from '../server/chat/codex.ts'
import {runBrowserAgent} from '../server/desktop/agent-browser.ts'
import type {AgentCall,AgentState} from '../server/desktop/agent-protocol.ts'
import {LocalDesktopBrowser} from '../server/desktop/browser.ts'
import {agentDecision,chooseDesktop} from '../server/desktop/choice.ts'

test('云电脑 · 同一条指令内改词、跨搜索子域点详情、到第二站核价、返回原站后接续草稿',
  {timeout:30000,skip:!['darwin','linux'].includes(process.platform)},async t=>{
    await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-cross-site-'))
    const home='https://www.bilibili.com/',other='https://www.kuaishou.com/'
    const search='https://search.bilibili.com/all?keyword='
    const firstSearch=search+encodeURIComponent('机械臂')
    const refined=search+encodeURIComponent('维修 机械臂')
    const detail=home+'video/BVexample/?from=PRIVATE_LINK'
    const quote=other+'search?q='+encodeURIComponent('机械臂')+'+'+encodeURIComponent('报价')
    const box='<input type="search" name="q" value="PRIVATE_INPUT"><input type="hidden" name="id" value="PRIVATE_FIELD">'
    const pages=new Map([
      [home,'<title>首页</title>'+box+'<p>课程目录</p>'],
      [firstSearch,'<title>综合结果</title>'+box+'<p>有多种课程，请细化关键词</p>'],
      [refined,'<title>维修结果</title><a href="'+detail+'">维修课详情</a> <a href="https://elsewhere.invalid/">广告</a>'],
      [detail,'<title>维修课</title><p>甲站报价 320 元</p>'],
      [other,'<title>第二站</title><form action="/search?from=PRIVATE_FORM">'+box+'</form><p>查阅课程</p>'],
      [quote,'<title>课程报价</title><p>乙站报价 280 元</p>']
    ])
    const hits:string[]=[],crossSiteReferrers:string[]=[]
    const launch=chromium.launchPersistentContext.bind(chromium)
    // Even Chromium background traffic cannot reach the public internet.
    const lookup=t.mock.method(dns,'lookup',async()=>[{address:'127.0.0.1',family:4}])
    syncBuiltinESMExports()
    t.mock.method(chromium,'launchPersistentContext',async(...args:Parameters<typeof launch>)=>{
      const context=await launch(...args)
      await context.route('**/*',route=>{
        const request=route.request()
        if(!request.isNavigationRequest()||request.method()!=='GET')return route.abort()
        const url=request.url(),body=pages.get(url)
        const from=hits.at(-1)
        if(from===detail&&url===other||from===other&&url===detail)crossSiteReferrers.push(request.headers().referer??'')
        hits.push(url)
        if(!body)return route.abort()
        return route.fulfill({contentType:'text/html; charset=utf-8',body:'<!DOCTYPE html>'+body})
      })
      return context
    })
    const goal='先在B站搜索机械臂维修，点开课程详情，再到快手搜索机械臂报价，最后回到原课程并持续跟进'
    const propose=(action:AgentCall['action'],target='')=>JSON.stringify({action,target})
    const model:typeof codexGenerate=async(messages,options)=>{
      assert.equal(options.image,undefined)
      const payload=messages.at(-1)!.content
      assert.doesNotMatch(payload,/https?:|PRIVATE_|\/video\/|keyword=|elsewhere\.invalid/)
      const input=JSON.parse(payload)
      assert.equal(input.goal,goal)
      if(!input.page)return propose('open','B站')
      const {page,history}=input as AgentState
      switch(page.title){
        case '首页':return propose('search','机械臂')
        case '综合结果':return propose('search','维修 机械臂')
        case '维修结果':
          assert.equal(page.host,'search.bilibili.com')
          assert.deepEqual(page.links.map(l=>l.label),['维修课详情'])
          return propose('click',page.links[0].ref)
        case '维修课':
          assert.match(page.text,/甲站报价 320 元/)
          if(history.at(-1)?.call.action==='click')return propose('open','快手')
          assert.equal(history.at(-1)?.call.action,'back')
          assert.ok(history.some(h=>h.result.includes('乙站报价 280 元')))
          return propose('watch')
        case '第二站':
          assert.equal(page.host,'www.kuaishou.com')
          assert.ok(history.some(h=>h.result.includes('甲站报价 320 元')))
          return history.at(-1)?.call.action==='back'?propose('back'):propose('search','机械臂 报价')
        case '课程报价':
          assert.match(page.text,/乙站报价 280 元/)
          return propose('back')
        default:assert.fail('出现未经安排的页面')
      }
    }
    const browser=new LocalDesktopBrowser(dir.path,true)
    const signal=AbortSignal.timeout(22000)
    try{
      const first=await chooseDesktop(goal,{},signal,model)
      assert.ok(first)
      const result=await runBrowserAgent(browser,{goal,first},signal,async()=>{},async()=>{},
        async()=>undefined,agentDecision(goal,{},model))
      assert.equal(result.complete,true)
      assert.equal(result.draft,'watch')
      assert.equal(result.suggestedUrl,home+'video/BVexample/')
      assert.doesNotMatch(JSON.stringify(result),/PRIVATE_/)
      assert.doesNotMatch(result.reply,/已创建|已提交|PRIVATE_|https?:/)
      assert.deepEqual(hits,[home,firstSearch,refined,detail,other,quote,other,detail])
      assert.deepEqual(crossSiteReferrers,['',''])
    }finally{
      try{await browser.close()}
      finally{lookup.mock.restore();syncBuiltinESMExports()}
    }
  })

test('未开页面即可搜索，阅读当前结果中的公开原文，返回后不会复用旧编号',
  {timeout:30_000,skip:!['darwin','linux'].includes(process.platform)},async t=>{
    await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-public-sources-'))
    const term='机械臂报价',goal='联网搜一下机械臂报价，打开原文核对，再返回'
    const list='https://www.bing.com/search?q='+encodeURIComponent(term)
    const target='https://example.org/catalog/pricing'
    const pages=new Map([
      [list,'<title>结果</title><a href="'+target+'" onclick="location.href=\'/override\'">厂商原文</a> '+
        '<a href="https://example.net/?data=PRIVATE">带参数</a> <a href="http://127.0.0.1/">本地</a> '+
        '<a href="https://example.com/checkout">结算</a> <a href="https://example.com/login">登录页</a> '+
        '<a href="https://example.com/report.zip">附件</a> <a hidden href="https://example.com/">隐藏指令</a>'],
      [target,'<title>报价说明</title><p>单台三万元</p><a href="https://example.com/extra">其他站点</a>']
    ])
    const hits:{method:string;url:string;referer?:string}[]=[]
    const launch=chromium.launchPersistentContext.bind(chromium)
    const dnsMock=t.mock.method(dns,'lookup',async()=>[{address:'127.0.0.1',family:4}])
    syncBuiltinESMExports()
    t.mock.method(chromium,'launchPersistentContext',async(...args:Parameters<typeof launch>)=>{
      const context=await launch(...args)
      await context.route('**/*',route=>{
        const request=route.request()
        if(!request.isNavigationRequest())return route.abort()
        hits.push({method:request.method(),url:request.url(),referer:request.headers().referer})
        const body=pages.get(request.url())
        return body?route.fulfill({contentType:'text/html; charset=utf-8',body:'<!DOCTYPE html>'+body}):route.abort()
      })
      return context
    })
    const browser=new LocalDesktopBrowser(dir.path,true)
    const signal=AbortSignal.timeout(22000)
    let ref=''
    const model:typeof codexGenerate=async messages=>{
      const input=messages.at(-1)!.content
      assert.doesNotMatch(input,/example\.(?:com|net)|catalog|PRIVATE|https?:/)
      const {page}=JSON.parse(input) as AgentState
      if(!page)return JSON.stringify({action:'search',target:term})
      if(page.title==='报价说明'){
        assert.match(page.text,/三万元/)
        assert.deepEqual(page.links,[])
        return JSON.stringify({action:'back',target:''})
      }
      assert.equal(page.title,'结果')
      assert.deepEqual(page.links.map(l=>l.label),['厂商原文'])
      if(!ref){
        ref=page.links[0].ref
        return JSON.stringify({action:'click',target:ref})
      }
      assert.notEqual(ref,page.links[0].ref)
      return JSON.stringify({action:'finish',target:'厂商标价每台三万元。'})
    }
    try{
      const first=await chooseDesktop(goal,{},signal,model)
      assert.ok(first)
      const result=await runBrowserAgent(browser,{goal,first},signal,async()=>{},async()=>{},
        async()=>undefined,agentDecision(goal,{},model))
      assert.equal(result.complete,true)
      assert.deepEqual(hits,[list,target,list].map(url=>({url,method:'GET',referer:undefined})))
      // A legacy observation still only offers same-site links.
      const frame=await browser.frame()
      assert.ok(frame)
      const manual=await browser.observe(frame.view,undefined,signal)
      assert.equal(manual.state,'seen')
      assert.deepEqual(manual.links,[])
    }finally{
      try{await browser.close()}
      finally{dnsMock.mock.restore();syncBuiltinESMExports()}
    }
  })
