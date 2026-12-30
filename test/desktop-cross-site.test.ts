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
      assert.doesNotMatch(result.reply,/已创建|已提交|PRIVATE_|https?:/)
      assert.deepEqual(hits,[home,firstSearch,refined,detail,other,quote,other,detail])
      assert.deepEqual(crossSiteReferrers,['',''])
    }finally{
      try{await browser.close()}
      finally{lookup.mock.restore();syncBuiltinESMExports()}
    }
  })
