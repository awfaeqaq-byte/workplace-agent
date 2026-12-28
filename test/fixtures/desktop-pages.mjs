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
  if(prompt.includes('模拟故障'))process.exit(1)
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
  const quotes={
    '/':'<title>设备目录</title><h1>协作机械臂</h1><p>本周更新了标准型号的供货价格。</p><a href="/quote">报价说明</a>',
    '/quote':'<title>报价说明</title><h1>协作机械臂报价</h1><p>本周单价 42,000 元，较上周下调 3,000 元。报价包含安装和一年维保。</p><a href="/">返回设备目录</a>'
  }
  chromium.launchPersistentContext=async(...args)=>{
    const context=await launch(...args)
    await context.route('**/*',route=>{
      const url=new URL(route.request().url())
      if(url.origin==='https://quotes.example.org'&&Object.hasOwn(quotes,url.pathname)){
        return route.fulfill({contentType:'text/html;charset=utf-8',body:`<!doctype html><style>
          body{margin:0;background:#f3f6f6;color:#183c48;font:26px/1.6 system-ui}
          header{padding:24px 6%;color:white;background:#16394a;font-weight:600}
          main{margin:6%;padding:5%;background:white;border:1px solid #dee6e8;border-radius:16px}
          small{font-size:21px;letter-spacing:2px;color:#487888}h1{font-size:46px;margin:12px 0}
          p{max-width:740px}a{color:#137461}span{float:right;color:#bad1dc;font-weight:400}
        </style><header>设备供应中心 <span>演示数据</span></header>
        <main><small>生产设备　/　Q-17</small>${quotes[url.pathname]}</main>`})
      }
      if(url.origin!=='https://www.4399.com'||!Object.hasOwn(pages,url.pathname))return route.abort()
      return route.fulfill({contentType:'text/html;charset=utf-8',body:pages[url.pathname]+
        '<input value="INPUT_ONLY"><span hidden>HIDDEN_TEXT</span><div style="height:1400px"></div>'})
    })
    return context
  }
}
