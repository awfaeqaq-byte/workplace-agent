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
  const schema=index>0?JSON.parse(readFileSync(process.argv[index+1],'utf8')):undefined
  let result
  if(prompt.includes('模拟故障'))process.exit(1)
  if(!schema){
    const messages=JSON.parse(prompt.split('\n').at(-1))
    const input=JSON.parse(messages.at(-1).content)
    const imageIndex=process.argv.indexOf('--image')
    const reading=input.本轮用户要求==='按画面告诉我哪个链接是蓝色的？'
    if(reading||input.本轮用户要求==='按画面打开蓝色课程链接'){
      assert.ok(imageIndex>0)
      assert.doesNotMatch(prompt,/\/variant\/|frame\.jpg/)
      const {default:jpeg}=await import('jpeg-js')
      const image=jpeg.decode(readFileSync(process.argv[imageIndex+1]))
      assert.deepEqual([image.width,image.height],[1200,760])
      const pixel=(x,y)=>[...image.data.subarray((y*image.width+x)*4,(y*image.width+x)*4+3)]
      if(input.已执行步数===0){
        // The two labels and their DOM order cannot identify the correct
        // course. Read the actual pixels from this CLI invocation.
        const targets=input.截图链接编号
        assert.equal(targets.length,2)
        assert.equal((input.当前网页.match(/link 查看课程/g)||[]).length,2)
        assert.ok(pixel(200,510).every(x=>x>245),'输入框需要遮住')
        const blue=[180,690].map(x=>pixel(x,320)).map(([r,,b])=>b>205&&r<80)
        assert.equal(blue.filter(Boolean).length,1)
        if(reading){
          assert.doesNotMatch(prompt,/"const":"(?:click|scroll|search|back)"/)
          result={tool:'finish',target:'',value:blue[0]?'左侧是蓝色。':'右侧是蓝色。'}
        }else result={tool:'click',target:targets[blue.indexOf(true)],value:''}
      }else{
        assert.ok(pixel(180,320).every(x=>x>245)&&pixel(690,320).every(x=>x>245),'不复用目录图')
        assert.match(input.当前网页,/共有七节课/)
        assert.deepEqual(input.截图链接编号,[])
        result={tool:'finish',target:'',value:'已打开蓝色课程，共有七节课。'}
      }
    }else if(input.本轮用户要求==='在当前网页浏览一条课程详情'){
      assert.equal(imageIndex,-1)
      assert.equal(input.截图链接编号,undefined)
      result={tool:'ask',target:'',value:'请提供具体的课程名称。'}
    }else{
      assert.match(input.本轮用户要求,/在抖音搜教培/)
      assert.doesNotMatch(prompt,/不要发给模型|HIDDEN_FORM|\/course\/[ab]|\/search\/|HIDDEN_TEXT/)
      const page=input.当前网页
      const click=label=>{
        const target=page.split('\n').find(s=>s.startsWith('[')&&s.endsWith(label))?.match(/^\[(\d+)\]/)?.[1]
        assert.ok(target,'当前名单里应有目标')
        return {tool:'click',target,value:''}
      }
      if(page.startsWith('标题 教培首页'))result={tool:'search',target:'教培',value:''}
      else if(page.startsWith('标题 教培结果'))result=click(prompt.includes('120 元')?'乙课程':'甲课程')
      else if(page.startsWith('标题 甲课程'))result={tool:'back',target:'',value:''}
      else{
        assert.match(page,/95 元/)
        assert.match(prompt,/120 元/)
        result={tool:'finish',target:'',value:'甲课程 120 元，乙课程 95 元，相差 25 元。'}
      }
    }
  }else if(schema.properties.ref){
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
    let results=0,first=0,variant=0
    await context.route('**/*',route=>{
      const url=new URL(route.request().url())
      if(url.origin==='https://course.example.org'){
        if(!route.request().isNavigationRequest())return route.abort()
        const link=(n,x)=>'<a href="/variant/'+n+'" style="left:'+x+'px;background:'+(n===variant?'#1758eb':'#ed742a')+'">查看课程</a>'
        if(url.pathname==='/')variant=1-variant
        const body=url.pathname==='/'?'<title>课程目录</title><h1>测试课程</h1>'+link(0,110)+link(1,655)+
          '<input value="INPUT_ONLY" style="position:absolute;left:150px;top:470px;background:black;height:80px;width:400px">':
          '<title>课程介绍</title><h1>课程内容</h1><p>课程共有'+(url.pathname==='/variant/'+variant?'七':'三')+'节课。</p>'
        return route.fulfill({contentType:'text/html;charset=utf-8',body:'<!doctype html><style>body{margin:100px;font:28px system-ui}h1{font-size:40px}'+
          'a{position:absolute;top:245px;width:385px;height:184px;color:white;text-align:center;line-height:184px;font-size:36px}</style>'+body})
      }
      if(url.origin==='https://www.douyin.com'){
        const courses=['<a href="/course/a">甲课程</a>','<a href="/course/b">乙课程</a>']
        const body=url.pathname==='/'?'<title>教培首页</title><h1>搜索课程</h1><input type=search placeholder="搜索" value="INPUT_ONLY">':
          decodeURIComponent(url.pathname)==='/search/教培'?'<title>教培结果</title><h1>教培课程</h1>'+
            (results++?courses.reverse():courses).join('<br>'):
          url.pathname==='/course/a'&&!first++?
            '<title>甲课程</title><body onclick="document.body.innerHTML=\'<h1>甲课程</h1>价格 120 元\'"><div role="dialog"><small>离线测试页 · 人工接管</small><h1>请完成安全验证</h1><p>点击页面模拟本人完成验证</p><span hidden>不要发给模型</span></div>':
          url.pathname==='/course/b'&&results===2?'<title>乙课程</title><h1>乙课程</h1>价格 95 元':''
        if(!body)return route.abort()
        return route.fulfill({contentType:'text/html; charset=utf-8',body:'<!doctype html><style>'+
          'body{margin:0;min-height:100vh;background:#f0f5f8;display:grid;place-content:center;text-align:center;color:#15364b;font:36px/1.5 system-ui}'+
          'div{padding:56px 90px;background:white;border:1px solid #dbe4eb;border-radius:24px}'+
          'h1{font-size:52px;margin:14px 0}small{color:#126951;font-size:26px;font-weight:600}p{font-size:30px;margin:4px;color:#506074}'+
          'body:after{content:"课程目录  /  演示数据";font:24px system-ui;color:#657888;position:fixed;bottom:42px;left:0;right:0}'+
          '</style>'+body+'<span hidden>HIDDEN_TEXT</span>'})
      }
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
