import test from 'node:test'
import assert from 'node:assert/strict'
import {webIntent} from '../shared/web-intent.ts'
import {directUrl} from '../server/agent/planner.ts'
import {allowedTools} from '../server/agent/loop.ts'
import {home} from '../server/agent/network.ts'
import {searchEngine} from '../server/agent/start-page.ts'
import {navigateLocal,navigationResult,pageIssue} from '../server/agent/local-web.ts'
import type {Workspace} from '../server/agent/workspace.ts'
import type {Action} from '../shared/workspace.ts'

const request=webIntent('用百度搜bilibili')!
const resultsUrl=searchEngine.url+'?'+searchEngine.param+'=bilibili'
const blank='标题 bilibili\n网址 '+resultsUrl+'\n标签页 1/1\n正文\n正在思考'
const full='标题 bilibili\n网址 '+resultsUrl+'&tracking=other\n标签页 1/1\n结果标题 哔哩哔哩官网\n正文\n视频'
const gate='标题 百度安全验证\n网址 '+resultsUrl+'\n正文\n请完成以下验证\n敏感内容'
test('本机网页 · 搜索状态只读浏览器头部，不能因正文文字或另一查询建立换词依据',()=>{
  const empty=blank.replace('\n正文','\n搜索状态 empty\n正文')
  assert.equal(navigationResult(request,empty).empty,true)
  for(const snapshot of [
    empty.replace(resultsUrl,resultsUrl+'2'),
    empty.replace(resultsUrl,resultsUrl+'&'+searchEngine.param+'=other'),
    empty.replace(resultsUrl,'https://example.org/'),
    blank+'\n搜索状态 empty',
    '标题 机械臂 搜索\n网址 https://search.bilibili.com/all\n标签页 1/1\n搜索状态 empty\n正文\n没有找到相关视频',
  ]){
    assert.equal(navigationResult(snapshot.includes('机械臂')?webIntent('在 B 站搜机械臂')!:request,snapshot).empty,undefined)
  }
  assert.equal(pageIssue(full+'\n搜索状态 login'),'')
  assert.equal(navigationResult(request,full+'\n搜索状态 empty').question,false)
  assert.match(pageIssue(empty.replace('标题 bilibili','标题 安全验证').replace('empty','login')),/人工验证/)
})
test('本机网页 · 核对查询与可见标题，不将查询回显、跳转页、验证码当结果',()=>{
  const good=navigationResult(request,full)
  assert.match(good.text,/哔哩哔哩官网/)
  assert.equal(good.question,false)
  assert.equal(good.refs[0].quote,resultsUrl+'\n哔哩哔哩官网')
  for(const s of [blank,gate,full.replace(resultsUrl,resultsUrl+'2'),full.replace(resultsUrl,'https://example.com/'),full.replace('标题 bilibili','标题 正在跳转')]){
    const r=navigationResult(request,s)
    assert.ok(r.question)
    assert.deepEqual(r.refs,[])
    assert.doesNotMatch(r.text,/敏感内容|已在/)
  }
  assert.match(pageIssue(gate),/验证/)
  assert.match(pageIssue('标题 Access Denied\n网址 https://example.com/'),/不可访问/)
  assert.equal(pageIssue('标题 我的文档\n网址 https://example.com/\n正文\n登录时通常需要验证码。'),'')
})
test('本机网页 · 首页、站内搜索与复合任务沿用用户指定范围',()=>{
  const b='https://www.bilibili.com/'
  const goal='打开 B 站，查看首页标题'
  assert.ok(directUrl(b,goal))
  assert.ok(allowedTools(goal,home,[],[],6).includes('open'))
  assert(!directUrl('https://www.bilibili.com/account',goal))
  assert(!directUrl(b,'打开百度'))
  assert(!allowedTools('不要打开 B 站',home,[],[],6).includes('open'))
  const page='标题 bilibili-哔哩哔哩\n网址 https://search.bilibili.com/all\n结果标题 公开视频\n正文\n直播和视频'
  const query='在 B 站搜 bilibili'
  assert.ok(directUrl(webIntent(query)!.target,query))
  assert.match(navigationResult(webIntent(query)!,page).text,/公开视频/)
  assert(navigationResult(webIntent('在 B 站搜编程')!,page).question)
  assert(!navigationResult(webIntent('打开哔哩哔哩')!,'标题 哔哩哔哩\n网址 '+b+'\n正文\n首页').question)
  assert(navigationResult(webIntent('打开哔哩哔哩')!,page).question)
})

function fake(pages:string[]){
  const calls:Action[]=[]
  const stop=new AbortController()
  const desk={
    acquire:async()=>({epoch:1,signal:stop.signal}),
    act:async(a:Action)=>{calls.push(a)},
    note:()=>{},
    inspect:async()=>pages.shift()??gate,
  } as unknown as Workspace
  return {desk,calls,stop}
}
test('本机网页 · 搜索仅提交一次，首屏没有结果时滚动后核对',async()=>{
  const {desk,calls}=fake([blank,blank,full])
  let checked=0
  const answer=await navigateLocal(desk,request,new AbortController().signal,async()=>{checked++})
  assert.deepEqual(calls.map(a=>a.tool),['search','scroll'])
  assert(checked>=4)
  assert.match(answer.text,/哔哩哔哩官网/)
})
test('本机网页 · 停在核验页，接管后不再导航或发出额外操作',async()=>{
  const {desk,calls,stop}=fake([gate,full])
  const answer=await navigateLocal(desk,request,stop.signal,async()=>{})
  assert.match(answer.text,/验证/)
  assert.equal(calls.length,1)
  stop.abort()
  await assert.rejects(navigateLocal(desk,request,stop.signal,async()=>{}),{name:'AbortError'})
  assert.equal(calls.length,1)
})
