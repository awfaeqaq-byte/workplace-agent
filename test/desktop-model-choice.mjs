import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {withTestWorkbench} from './meeting-server.mjs'

// Keep the real composer, HTTP boundary, task ledger and Chromium. Only the
// model and website are fixtures, with no live account or public requests.
if(process.platform==='darwin')await withTestWorkbench(async({p,pairHome,btn,root,testDataDir})=>{
  const endpoint=root+'/v1/chat/desktop'
  const ordinary='抖音推荐算法有什么特点'
  const identity='我是谁'
  const slow='带我逛逛抖音'
  const editor=p.getByLabel('给管家发消息',{exact:true})
  const history=p.getByRole('region',{name:'当前对话记录',exact:true})
  const canvas=p.locator('canvas[aria-label="浏览器实时画面"]')
  const sent=[],unexpected=[],chats=[],views=new Set(),operations=new Set(),proposals=new Set()
  await p.route(/\/v1\/(?:chat\/send|agent|workspace)(?:\/|$)/,route=>{
    if(route.request().url()===root+'/v1/chat/send'){
      const body=route.request().postDataJSON()
      chats.push(body)
      const expected=[ordinary,identity][chats.length-1]
      if(expected&&body.text===expected&&!body.autoBrowser&&!body.computer)return route.continue()
    }
    unexpected.push(new URL(route.request().url()).pathname)
    return route.abort()
  })
  p.on('request',req=>{
    if(req.url()!==endpoint)return
    const body=req.postDataJSON()
    if(body.op==='frame'&&body.view)views.add(body.view)
    if(['state','frame','task','tasks'].includes(body.op))return
    sent.push(body)
  })
  await pairHome()
  await p.getByText('联网就绪',{exact:true}).waitFor()
  assert.equal(await p.getByLabel('选择资料来源').count(),0)
  assert.equal(await btn('启用看图').count(),0)
  assert.equal(await btn('仅对话').count(),0)
  const responseFor=op=>p.waitForResponse(r=>r.url()===endpoint&&r.request().postDataJSON().op===op)
  const liveView=async previous=>{
    const r=await p.waitForRequest(r=>{
      if(r.url()!==endpoint)return false
      const {op,view}=r.postDataJSON()
      return op==='frame'&&!!view&&view!==previous
    })
    return r.postDataJSON().view
  }
  async function send(goal,expected,{view,changed,action}={}){
    const count=sent.length
    await editor.fill(goal)
    assert.equal(await p.locator('.nx-desktop-choice').count(),0)
    assert.equal(sent.length,count,'草稿不能触发模型选择或执行')
    const execution=responseFor('agent')
    // Surface a choice failure directly instead of reporting a later timeout.
    execution.catch(()=>{})
    const [selection]=await Promise.all([responseFor('choose'),editor.press('Enter')])
    const payload=selection.request().postDataJSON()
    const chosen=await selection.json()
    assert.equal(selection.status(),200,JSON.stringify(chosen))
    assert.equal(payload.goal,goal)
    assert.equal(payload.promptImage,true)
    assert.equal(payload.image,undefined)
    if(view)assert.equal(payload.view,view,'追问应绑定实时画面')
    assert.deepEqual(Object.keys(chosen),['choice'],'选择工具时不应创建任务或签发执行票据')
    assert.equal(chosen.choice.op,'agent')
    if(action)assert.equal(chosen.choice.action,action)
    const proposal=chosen.choice.proposal
    assert.match(proposal,/^[0-9a-f-]{36}$/i)
    assert.ok(!proposals.has(proposal))
    proposals.add(proposal)
    const response=await execution
    const data=await response.json()
    assert.equal(response.status(),200,JSON.stringify(data))
    const request=response.request().postDataJSON()
    assert.equal(request.proposal,proposal,'必须使用本轮的模型提议')
    assert.equal(request.confirmed,true)
    assert.equal(request.interactive,true)
    assert.equal(request.operationId,data.task.id)
    assert.ok(!operations.has(data.task.id))
    operations.add(data.task.id)
    assert.equal(data.task.state,'done',JSON.stringify(data.task))
    assert.match(data.reply,expected)
    if(changed!==undefined)assert.deepEqual(data.feed,{state:'playing',changed})
    await canvas.waitFor()
    const latest=history.getByRole('article').last()
    await latest.getByText(goal,{exact:true}).waitFor()
    await latest.getByRole('status').filter({hasText:expected}).waitFor()
    assert.deepEqual(sent.slice(count).map(r=>r.op),['choose','agent'])
    assert.deepEqual(unexpected,[])
  }

  // Obtain a real proposal, but deliver it after Stop. Neither a desktop
  // operation nor a fallback chat answer may be sent once cancelled.
  const pending=Promise.withResolvers()
  await p.route(endpoint,async route=>{
    const body=route.request().postDataJSON()
    if(body.op!=='choose'||body.goal!==slow)return route.continue()
    try{
      // route.fetch uses Playwright's API client, not the browser's fetch
      // stack. Forward the browser's cookies and same-origin metadata.
      const headers={...await route.request().allHeaders(),origin:root,'sec-fetch-site':'same-origin'}
      pending.resolve({route,response:await route.fetch({headers,maxRedirects:0})})
    }
    catch(error){pending.reject(error)}
  })
  await editor.fill(slow)
  assert.equal(await p.locator('.nx-desktop-choice').count(),0)
  const [{route,response}]=await Promise.all([
    pending.promise,p.waitForRequest(r=>r.url()===endpoint&&r.postDataJSON().goal===slow),editor.press('Enter')
  ])
  assert.equal(response.status(),200,await response.text())
  assert.equal((await response.json()).choice.op,'agent')
  await editor.fill('这段新草稿需要保留')
  await btn('停止生成').click()
  await route.fulfill({response})
  await p.getByText(/已停止/).last().waitFor()
  assert.equal(await editor.inputValue(),'这段新草稿需要保留')
  assert.deepEqual(sent.map(r=>r.op),['choose'])
  assert.deepEqual(chats,[])

  // Use exactly the three requests that broke across the two old workspaces.
  // A generic follow-up must see the same page, without opening a search tab.
  await send('打开bilibili看看',/哔哩哔哩首页/)
  const home=await liveView()
  await send('都有啥',/沙漠露营.*冰川上的滑雪课/,{view:home})
  await send('我让你点个视频看看',/高山转弯示范/,{view:home,changed:false})
  const video=await liveView(home)
  assert.notEqual(video,home,'必须实际进入视频页')
  assert.equal(views.size,2)

  await send('刷个抖音看看',/滑雪体验课/,{changed:false})
  const feed=await liveView(video)
  await send('你再看看',/滑雪体验课/,{view:feed,changed:false})
  await send('换一个视频',/滑雪进阶课/,{view:feed,changed:true})
  await send('上一条',/滑雪体验课/,{view:feed,changed:true})
  const count=sent.length
  await editor.fill('抖音给我整一个')
  assert.equal(await p.locator('.nx-desktop-choice').count(),0)
  const [denied]=await Promise.all([responseFor('choose'),editor.press('Enter')])
  assert.equal(denied.status(),422)
  const reason=await denied.text()
  assert.match(reason,/无法核对目标网站/)
  assert.doesNotMatch(reason,/untrusted\.invalid/)
  await p.getByText(/无法核对目标网站/).last().waitFor()
  assert.equal(await p.getByText(/untrusted\.invalid/).count(),0)
  assert.deepEqual(sent.slice(count).map(r=>r.op),['choose'])
  assert.deepEqual(unexpected,[])
  assert.deepEqual(chats,[])
  // "none" is a complete tool decision. Answer from regular chat once,
  // without giving the older browser selector a second chance.
  async function answer(question,expected){
    const before=sent.length,prior=chats.length
    await editor.fill(question)
    assert.equal(await p.locator('.nx-desktop-choice').count(),0)
    const [skipped,chat]=await Promise.all([
      responseFor('choose'),p.waitForResponse(root+'/v1/chat/send'),editor.press('Enter')
    ])
    assert.equal(skipped.request().postDataJSON().goal,question)
    assert.deepEqual(await skipped.json(),{choice:null})
    assert.equal(chat.status(),200)
    await history.getByText(expected,{exact:true}).waitFor()
    assert.equal(chats.length,prior+1)
    assert.equal(chats[prior].text,question)
    assert.equal(chats[prior].autoBrowser,undefined)
    assert.equal(chats[prior].computer,undefined)
    assert.deepEqual(sent.slice(before).map(r=>r.op),['choose'])
    assert.deepEqual(unexpected,[])
  }
  await answer(ordinary,'推荐系统会参考用户的观看时长。')
  await send('现在不是打开抖音了吗',/滑雪体验课/,{view:feed,changed:false})
  assert.equal(views.size,3,'抖音切换视频不得重新导航')
  // A named homepage query after a different website must not be
  // rewritten to a keyword search or opened in the old web workspace.
  await send('b站首页都有啥呗',/哔哩哔哩首页.*沙漠露营/,{view:feed})
  const returned=await liveView(feed)
  assert.notEqual(returned,feed)
  await send('打开快手',/快手首页.*剪纸教程/,{view:returned,action:'open'})
  const kuaishou=await liveView(returned)
  assert.notEqual(kuaishou,returned)
  await answer(identity,'目前没有足够信息确认你的身份。')
  assert.equal(await p.getByText(/我还不知道你的身份/).count(),0,'none 的多余 target 不能作为聊天回答显示')
  const events=await readFile(join(testDataDir,'desktop-choice-events'),'utf8')
  assert.deepEqual(events.trim().split('\n'),[
    'model open', // cancelled
    'model open','home','model finish',
    'model read','model finish',
    'model read','model click','detail','model finish',
    'model open','douyin','model finish',
    'model inspect','model finish',
    'model next','wheel next','model finish',
    'model previous','wheel previous','model finish',
    'model open', // rejected
    'model none','route','chat','model inspect','model finish',
    'model open','home','model finish',
    'model open','kuaishou','model finish',
    'model none','route','chat'
  ])
  console.log('通过 · 同一对话浏览 B 站、抖音和快手，停止或异常时不执行，普通问题和身份提问只答一次')
},{codex:true,desktopFixture:'choice'})
