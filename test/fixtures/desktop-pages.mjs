// Only loaded by the throwaway workbench and its fake, schema-checking CLI.
// The service and both sides of its browser API are real. No external requests.
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import {setTimeout as wait} from 'node:timers/promises'

if(process.argv[1].endsWith('fixture.cjs')){
  if(process.argv[2]==='login')process.exit(0)
  assert.ok(process.argv.includes('read-only'))
  const prompt=readFileSync(0,'utf8')
  assert.doesNotMatch(prompt,/INPUT_ONLY|HIDDEN_TEXT|data:image|fixture-private-query/)
  const index=process.argv.indexOf('--output-schema')
  assert.ok(index>0)
  const schema=JSON.parse(readFileSync(process.argv[index+1],'utf8'))
  let result
  if(schema.properties.ref){
    assert.match(prompt,/拼图挑战/)
    if(prompt.includes('益智类'))await wait(3500)
    const refs=[...new Set(prompt.match(/@e\d+/g))]
    assert.equal(refs.length,1)
    result={ref:refs[0]}
  }else{
    assert.ok(schema.properties.reply)
    if(prompt.includes('拼图详情'))result={reply:'拼图详情显示共有十二关。'}
    else{
      assert.match(prompt,/弹跳火柴人/)
      if(prompt.includes('详细'))await wait(3500)
      result={reply:'页面介绍弹跳火柴人，还可以查看拼图挑战。'}
    }
  }
  console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:JSON.stringify(result)}}))
  console.log(JSON.stringify({type:'turn.completed'}))
}else{
  assert.match(process.env.NEXUS_DATA_DIR,/^\.local\/research-db-/)
  const {chromium}=await import('playwright')
  const launch=chromium.launchPersistentContext.bind(chromium)
  const pages={
    '/':'<title>首页</title><h1>休闲游戏列表</h1><a target="_blank" href="/stick">弹跳火柴人</a>',
    '/stick':'<title>弹跳火柴人详情</title><h1>弹跳火柴人</h1><a href="/puzzle">拼图挑战</a>',
    '/puzzle':'<title>拼图详情</title><h1>拼图挑战</h1>共有十二关。',
  }
  chromium.launchPersistentContext=async(...args)=>{
    const context=await launch(...args)
    await context.route('**/*',route=>{
      const url=new URL(route.request().url())
      if(url.origin!=='https://www.4399.com'||!Object.hasOwn(pages,url.pathname))return route.abort()
      return route.fulfill({contentType:'text/html;charset=utf-8',body:pages[url.pathname]+
        '<input value="INPUT_ONLY"><span hidden>HIDDEN_TEXT</span><div style="height:1400px"></div>'})
    })
    return context
  }
}
