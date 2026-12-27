import {test} from 'node:test'
import assert from 'node:assert/strict'
import {chromium} from 'playwright'
import {webIntent,webTask,localSearchSite} from '../shared/web-intent.ts'
import {DeskBrowser} from '../server/agent/browser.ts'
import {publicAddress} from '../server/agent/network.ts'
import {browseLocal,navigationResult,pageIssue} from '../server/agent/local-web.ts'
import type {Workspace} from '../server/agent/workspace.ts'
import type {Action} from '../shared/workspace.ts'

const prefix='https://www.xiaohongshu.com/search_result?keyword='
const request={kind:'open' as const,target:prefix+encodeURIComponent('教培')}

test('小红书 · 明确站内搜索可以续读，口语需求保留给模型判断',()=>{
  assert.deepEqual(webIntent('在小红书搜教培'),request)
  assert.equal(localSearchSite(request.target),'小红书')
  assert.deepEqual(webTask('在小红书上搜索教培，打开第一条并读取标题和正文'),{intent:request,result:1,view:'text'})
  assert.deepEqual(webTask('小红书搜教培，列出前三条结果'),{intent:request,view:'results'})
  for(const text of ['帮我看看小红书上教培的信息','别在小红书搜教培','在小红书搜内部合同','在小红书搜验证码','在小红书搜教培后登录'])
    assert.equal(webTask(text),null,text)
})

test('小红书 · 只有精确站点、单一关键词和可见结果标题能证明搜索成功',()=>{
  const page=(url:string,head='结果标题 教培实录')=>'标题 教培 - 小红书\n网址 '+url+'\n标签页 1/1\n'+head+'\n正文\n其他内容'
  const result=navigationResult(request,page(request.target+'&source=web_search_result_notes'))
  assert.match(result.text,/已在小红书搜索「教培」/)
  assert.equal(result.refs[0].quote.split('\n')[0],request.target)
  const slash=request.target.replace('search_result?', 'search_result/?')
  assert.equal(navigationResult(request,page(slash)).question,false)
  assert.equal(navigationResult(request,page(slash.replace('result/','result//'))).question,true)
  assert.match(navigationResult(request,page(slash,'')).text,/公开笔记标题/)
  for(const url of [request.target+'&keyword=foo',prefix+'foo',prefix.split('?')[0],request.target.replace('search_result','explore'),request.target.replace('www.','other.')]){
    assert.equal(navigationResult(request,page(url)).question,true,url)
  }
  assert.equal(navigationResult(request,page(request.target,'')).question,true)
  assert.match(navigationResult(request,page(request.target,'')).text,/公开笔记标题/)
  assert.equal(navigationResult(request,page(request.target,'搜索状态 empty')).empty,true)
  assert.match(pageIssue(page(request.target,'搜索状态 login')),/登录/)
  assert.match(pageIssue(page(request.target).replace('教培 - 小红书','安全验证')),/人工验证/)
  assert.match(pageIssue('标题 登录 - 小红书\n网址 https://www.xiaohongshu.com/explore/abc\n正文\n登录后查看完整笔记'),/登录/)
  assert.equal(pageIssue('标题 旅行日记\n网址 https://www.xiaohongshu.com/explore/xyz\n正文\n登录'), '')
})

test('小红书 · 修改关键词在原站续搜，仅将可见标题交给摘要模型',async()=>{
  const calls:Action[]=[],stop=new AbortController(),documentKey=Symbol()
  const desk={
    documentKey,pageVersion:1,searchResults:[{title:'教培新趋势',href:'',ref:undefined}],
    acquire:async()=>({epoch:1,signal:stop.signal}),
    act:async(a:Action)=>{calls.push(a)},
    inspect:async()=>['标题 小红书搜索','网址 '+calls.at(-1)!.target,'标签页 1/1','结果标题 教培新趋势','正文','无关导航'].join('\n'),
    note:()=>{},
  } as unknown as Workspace
  const topic=await browseLocal(desk,{intent:request,summarize:true},stop.signal,async()=>{},{id:'one',turn:'a'},async evidence=>{
    assert.deepEqual(evidence,{title:'小红书搜索',text:'1. 教培新趋势'})
    return '标题包含趋势信息。'
  })
  assert.match(topic.text,/小红书.*搜索标题/)
  const changed=await browseLocal(desk,{refine:'成人培训'},stop.signal,async()=>{},{id:'one',previous:'a',turn:'b'})
  assert.equal(changed.question,false)
  assert.deepEqual(calls.map(a=>a.target),[request.target,prefix+encodeURIComponent('成人培训')])
})

test('小红书 · 离线 Chromium 只采集可见笔记，保留搜索词，隐藏令牌，遇登录层停止',async t=>{
  const options={headless:true,args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND']}
  const browser=await chromium.launch(options).catch(()=>chromium.launch({...options,channel:'chrome'}))
  t.after(()=>browser.close())
  const context=await browser.newContext({offline:true,serviceWorkers:'block',javaScriptEnabled:false})
  const card=(title:string,href:string,attrs='')=>'<section class="note-item" '+attrs+'><a class="cover" href="'+href+'">封面</a><footer><a class="title"><span>'+title+'</span></a></footer></section>'
  const content='<title>教培 - 小红书</title><button>登录</button>'+
    '<div class="recommend">'+card('推荐卡片','/explore/privacy')+'</div>'+
    card('广告卡片','/explore/promo','data-ad')+card('外站','https://example.org/explore/offer')+
    card('非笔记','/user/profile/demo')+card('不可见','/explore/hidden','hidden')+
    card('机构如何招生','/search_result/abc')+card('教师的日常','/explore/def?xsec_token=NeverExpose')
  await context.route('**/*',route=>route.fulfill({contentType:'text/html;charset=utf-8',body:content}))
  const desk=new DeskBrowser(context,{validateUrl:async url=>publicAddress(url),status:()=>{},download:async()=>assert.fail()})
  await desk.init(request.target.replace('search_result?', 'search_result/?'))
  const first=await desk.observe()
  assert.deepEqual(desk.searchResults.map(r=>r.title),['机构如何招生','教师的日常'])
  assert.ok(desk.searchResults[0].ref)
  assert.equal(desk.searchResults[1].ref,undefined)
  assert.doesNotMatch(JSON.stringify([first,desk.searchResults]),/NeverExpose/)
  assert.equal(navigationResult(request,first).question,false)
  await context.pages()[0].setContent(content+'<div role="dialog">登录后查看搜索结果</div>')
  const blocked=await desk.observe()
  assert.match(navigationResult(request,blocked).text,/登录/)
  assert.deepEqual(desk.searchResults,[])
})
