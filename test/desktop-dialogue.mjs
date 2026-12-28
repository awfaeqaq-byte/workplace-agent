import assert from 'node:assert/strict'
import {workspaceStamp} from '../shared/workspace-stamp.ts'
import {withTestWorkbench} from './meeting-server.mjs'

// Legacy service: direct open, observe and assist from the chat composer.
// Both site and model are offline fixtures. Never attach to an existing user.
if(process.platform==='darwin')await withTestWorkbench(async({root,p,pairHome,session,ctx})=>{
  const endpoint=root+'/v1/chat/desktop'
  const headers={origin:root,'sec-fetch-site':'same-origin','x-session-revision':String(session.rev),'x-workspace-scope':workspaceStamp(session)}
  const post=data=>ctx.request.post(endpoint,{headers,data})
  const state=async()=>await (await post({op:'state'})).json()
  const editor=p.getByLabel('给管家发消息',{exact:true})
  const canvas=p.locator('canvas[aria-label="浏览器实时画面"]')
  const unexpected=[]
  const views=new Set()
  p.on('request',req=>{
    const path=new URL(req.url()).pathname
    if(/^\/v1\/(?:chat\/send|agent\/|workspace\/)/.test(path))unexpected.push(path)
    if(req.url()===endpoint){
      const data=req.postDataJSON()
      if(data.op==='frame'&&data.view)views.add(data.view)
    }
  })
  const turn=async(text,op,preview)=>{
    await editor.fill(text)
    await p.locator('.nx-editor .hm-intent').filter({hasText:preview}).waitFor()
    const [response]=await Promise.all([
      p.waitForResponse(r=>r.url()===endpoint&&r.request().postDataJSON().op===op),
      editor.press('Enter')
    ])
    const sent=response.request().postDataJSON()
    const data=await response.json()
    assert.equal(response.status(),200,JSON.stringify(data))
    assert.equal(sent.confirmed,true)
    if(op!=='open'){
      assert.ok(views.has(sent.view))
      assert.match(response.headers()['cache-control'],/no-store/)
      assert.doesNotMatch(JSON.stringify(data),/INPUT_ONLY|HIDDEN_TEXT|data:image|fixture-private-query/)
    }
    return {sent,data}
  }
  const live=async(previous)=>{
    await canvas.waitFor()
    const request=await p.waitForRequest(r=>{
      if(r.url()!==endpoint)return false
      const d=r.postDataJSON()
      return d.op==='frame'&&d.view&&d.view!==previous
    })
    return request.postDataJSON().view
  }
  const confirm={confirmed:true,view:crypto.randomUUID(),ticket:crypto.randomUUID()}
  assert.equal((await post({op:'observe',...confirm})).status(),403)
  await pairHome()
  const initial=await state()
  assert.equal(initial.observationSupported,true)
  for(const bad of [
    {op:'observe',...confirm,view:undefined},{op:'observe',...confirm,confirmed:false},
    {op:'observe',...confirm,target:'a\nb'},{op:'assist',...confirm,goal:'password=123'},
    {op:'assist',...confirm,goal:'看看',url:'https://example.org/'}
  ])assert.equal((await post(bad)).status(),400)
  const opened=await turn('在云电脑浏览器中打开4399','open','www.4399.com')
  assert.equal(opened.sent.url,'https://www.4399.com/')
  const first=await live()
  const seen=await turn('你现在能看到什么','observe','当前网页')
  assert.equal(seen.sent.view,first)
  assert.equal(seen.data.observation.state,'seen')
  assert.equal(seen.data.observation.links[0].label,'弹跳火柴人')
  assert.equal((await post({...seen.sent,operationId:undefined})).status(),409)
  const replay=await post(seen.sent)
  assert.equal(replay.status(),200)
  assert.deepEqual(await replay.json(),{task:seen.data.task,replayed:true})
  assert.equal((await state()).observation,undefined)
  const step=await turn('打开这个弹跳火柴人看看','observe','弹跳火柴人')
  assert.equal(step.sent.view,first)
  assert.equal(step.sent.target,'弹跳火柴人')
  assert.equal(step.data.observation.state,'opened')
  assert.equal(step.data.observation.title,'弹跳火柴人详情')
  const second=await live(first)
  // Interrupt the model before it can nominate a link. The gesture still
  // goes to the current document, then the next turn gets a new ticket.
  const start=async text=>{
    await editor.fill(text)
    const pending=p.waitForRequest(r=>r.url()===endpoint&&r.postDataJSON().op==='assist')
    await editor.press('Enter')
    await pending
    await p.getByRole('button',{name:'停止协助'}).waitFor()
    await p.waitForTimeout(300)
  }
  const interrupted=p.waitForResponse(r=>r.url()===endpoint&&r.request().postDataJSON().op==='assist')
  await start('在当前页面找一个益智类游戏并打开')
  const input=p.waitForResponse(r=>r.url()===endpoint&&r.request().postDataJSON().input?.kind==='click')
  await canvas.click()
  assert.equal((await input).status(),204)
  assert.equal((await interrupted).status(),409)
  await p.getByRole('button',{name:'停止协助'}).waitFor({state:'hidden'})
  await start('帮我总结这个页面的详细内容')
  const ready=p.waitForResponse(r=>r.url()===endpoint&&r.request().postDataJSON().op==='state'&&r.ok())
  await p.getByRole('button',{name:'停止协助'}).click()
  await ready
  const summary=await turn('帮我总结这个页面的内容','assist','Codex')
  assert.equal(summary.sent.view,second)
  assert.match(summary.data.reply,/拼图挑战/)
  await p.getByText(/还可以查看拼图挑战/).last().waitFor()
  const next=await turn('在当前页面找一个益智游戏并打开','assist','Codex')
  assert.equal(next.sent.view,second)
  assert.equal(next.data.observation.state,'opened')
  assert.equal(next.data.observation.title,'拼图详情')
  assert.match(next.data.reply,/十二关/)
  await p.getByText(/十二关/).last().waitFor()
  await live(second)
  const current=await state()
  assert.equal(current.reply,undefined)
  const stale=await post({op:'observe',ticket:current.ticket,confirmed:true,view:second,target:'拼图挑战'})
  assert.equal((await stale.json()).observation.state,'stale')
  assert.deepEqual(unexpected,[])
  console.log('云电脑对话通过 · 同一浏览器 · 跨页回读 · 结构化选择 · 旧画面与重复票据拦截')
},{codex:true,desktopFixture:true,legacyDesktop:true})
