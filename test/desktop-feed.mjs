// Legacy service: site/feed requests with and without operation IDs.
// Isolated UI replay. The temporary workbench owns pairing and state. Only
// synthetic responses can open a site or advance the feed in this test.
import assert from 'node:assert/strict'
import {selectSource} from './chat-menu.mjs'
import {withTestWorkbench} from './meeting-server.mjs'

if(process.platform==='darwin')await withTestWorkbench(async({p,pairHome,root})=>{
  const first='能不能刷下抖音看看'
  const followup='你云电脑里不是有浏览器吗，在里面刷抖音不就行了'
  const destination='https://www.douyin.com/'
  const desktop=p.getByRole('region',{name:'云电脑',exact:true})
  const chat=p.getByRole('region',{name:'当前对话记录',exact:true})
  const input=p.getByLabel('给管家发消息',{exact:true})
  const status=chat.getByRole('article').last().getByRole('status')
  const preview=p.locator('.nx-editor').getByText(/www\.douyin\.com/)
  const actions=[],chatPosts=[],turns=[],unexpected=[]
  let state,result,initialTicket,legacy=false
  await p.route(root+'/v1/chat/desktop',async route=>{
    const body=route.request().postDataJSON()
    if(body.op==='frame')return route.fulfill({status:404})
    if(body.op==='state'){
      const response=await route.fetch({headers:{...await route.request().allHeaders(),
        origin:root,'sec-fetch-site':'same-origin'}})
      // The simulated tab and new single-use ticket survive background polls.
      if(!state){
        state=await response.json()
        if(legacy)delete state.operationsSupported
        initialTicket=state.ticket
      }
      return route.fulfill({response,json:state})
    }
    if(!state||!['site','feed'].includes(body.op)){
      unexpected.push(body.op)
      return route.fulfill({status:400,json:{message:'不应执行此操作'}})
    }
    actions.push(body)
    state={...state,connected:true,feedSupported:true,ticket:crypto.randomUUID()}
    return route.fulfill({json:{...state,feed:result}})
  })
  // A misrouted prompt must not start a live browser, even on a failing run.
  await p.route(root+'/v1/chat/send',route=>{
    const body=route.request().postDataJSON()
    chatPosts.push(body)
    const model='Codex · 测试'
    turns.push({key:crypto.randomUUID(),text:body.text,output:'普通对话 '+turns.length,desk:'general',
      kind:'answer',title:'',refs:[],steps:[],elapsed:100,model,created:new Date().toISOString()})
    const view={id:body.id,rev:body.rev+1,turns,engine:{provider:'codex',state:'ready',model,detail:''}}
    return route.fulfill({contentType:'application/x-ndjson',body:JSON.stringify({type:'done',view})+'\n'})
  })
  await p.route(root+'/v1/{agent,workspace}/**',route=>{
    unexpected.push(new URL(route.request().url()).pathname)
    return route.abort()
  })
  await pairHome()

  async function act(text,request,feed,expected){
    const count=actions.length,chatCount=chatPosts.length
    const ticket=state?.ticket
    result=feed
    await input.fill(text)
    if(request.op==='site')await preview.first().waitFor()
    assert.equal(actions.length,count,'typing must not issue a browser action')
    await input.press('Enter')
    await desktop.getByRole('button',{name:'关闭专属浏览器'}).waitFor()
    await chat.getByRole('article').last().getByText(text,{exact:true}).waitFor()
    await status.filter({hasText:expected}).waitFor()
    assert.equal(await input.inputValue(),'')
    assert.equal(chatPosts.length,chatCount)
    assert.equal(actions.length,count+1,'one action per submitted prompt')
    const {operationId,interactive,...issued}=actions.at(-1)
    assert.equal(interactive,state.operationsSupported&&state.handoffSupported?true:undefined)
    if(state.operationsSupported){
      assert.match(operationId,/^[0-9a-f-]{36}$/)
      assert.equal(actions.filter(a=>a.operationId===operationId).length,1)
    }else assert.equal(operationId,undefined)
    assert.deepEqual(issued,{...request,ticket:ticket??initialTicket,confirmed:true})
    assert.match(actions.at(-1).ticket,/^[0-9a-f-]{36}$/)
    assert.deepEqual(unexpected,[])
    return status.innerText()
  }
  async function ordinary(text){
    const count=actions.length,chatCount=chatPosts.length
    await input.fill(text)
    assert.equal(await preview.count(),0)
    await input.press('Enter')
    await chat.getByText('普通对话 '+chatCount,{exact:true}).waitFor()
    assert.equal(chatPosts.at(-1).text,text)
    assert.equal(chatPosts.at(-1).computer,undefined)
    assert.equal(actions.length,count)
    assert.deepEqual(unexpected,[])
  }
  const site={op:'site',url:destination}
  const next={op:'feed',action:'next'}
  const previous={op:'feed',action:'previous'}
  const playing={state:'playing',changed:false}
  await act(first,site,playing,/视频正在播放/)
  await Promise.all([
    p.waitForResponse(r=>r.url()===root+'/v1/chat/desktop'&&r.request().postDataJSON().op==='state'),
    desktop.getByRole('button',{name:'刷新云电脑状态'}).click(),
  ])
  await act('下一条',next,{state:'playing',changed:true},/已切到下一条/)
  const noChange=await act('上一条',previous,{state:'unchanged',changed:false},/没有确认切换/)
  assert.doesNotMatch(noChange,/已切到|视频正在播放/)
  await act('现在在播放吗',{op:'feed',action:'inspect'},playing,/视频正在播放/)
  const blocked=await act('下一条',next,{state:'verification',changed:false},/需要验证/)
  assert.doesNotMatch(blocked,/已切到|视频正在播放/)

  await p.reload()
  legacy=true // This fresh connection simulates a host predating operation IDs.
  state=undefined
  await input.waitFor()
  assert.equal(await desktop.isVisible(),false)
  await act(followup,site,playing,/视频正在播放/)
  await act('上一条',previous,{state:'playing',changed:true},/已切到上一条/)
  await ordinary('请翻译「能不能刷下抖音看看」')
  await ordinary('下一条')
  await act(first,site,playing,/视频正在播放/)
  await input.fill('打开终端')
  await input.press('Enter')
  await desktop.getByLabel('云电脑命令').waitFor()
  await ordinary('下一条')
  await selectSource(p,'general')
  await ordinary(first)
  assert.equal(chatPosts.at(-1).source,'general')
  assert.equal(chatPosts.at(-1).autoBrowser,undefined)
  assert.equal(actions.length,8)
  console.log('PASS 专属浏览器口语指令、单次切换、播放核验、验证停步和上下文隔离（模拟站点）')
},{codex:true,legacyDesktop:true})
