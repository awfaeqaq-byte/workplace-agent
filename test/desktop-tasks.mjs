// Legacy service: recover IDs for open, observe and assist without replay.
// A real disposable database, desktop Chromium and chat UI. Network pages and
// model replies come from the offline fixture. Reconnect must never click again.
import assert from 'node:assert/strict'
import {setTimeout as wait} from 'node:timers/promises'
import {workspaceStamp} from '../shared/workspace-stamp.ts'
import {withTestWorkbench} from './meeting-server.mjs'

if(process.platform==='darwin')await withTestWorkbench(async({root,p,pairHome,session,ctx,clip,out})=>{
  const url=root+'/v1/chat/desktop'
  const headers={origin:root,'sec-fetch-site':'same-origin','x-session-revision':String(session.rev),'x-workspace-scope':workspaceStamp(session)}
  const post=data=>ctx.request.post(url,{headers,data})
  const get=async(id,state)=>{
    for(let n=0;n<110;n++){
      const r=await post({op:'task',id})
      if(r.ok()){
        const data=await r.json()
        assert.doesNotMatch(JSON.stringify(data),/拼图|详情|4399|答案|弹跳|标题|INPUT_ONLY|HIDDEN_TEXT|@e|fingerprint|view|ticket|reply|goal|target/)
        if(!state||state===data.task.state)return data.task
      }
      await wait(90)
    }
    assert.fail('未恢复任务 '+state)
  }
  await pairHome()
  const snap=async()=>await (await post({op:'state'})).json()
  const initial=await snap()
  assert.equal(initial.taskSupported,true)
  assert.equal(initial.operationsSupported,true)
  const recent=async()=>await (await post({op:'tasks'})).json()
  assert.deepEqual(await recent(),{tasks:[]})
  assert.equal((await post({op:'task',id:crypto.randomUUID()})).status(),404)
  const chat=p.getByLabel('给管家发消息',{exact:true})
  async function send(text,op){
    await chat.fill(text)
    const next=p.waitForRequest(r=>r.url()===url&&r.postDataJSON().op===op)
    await chat.press('Enter')
    return (await next).postDataJSON()
  }
  const screen=p.locator('canvas[aria-label="浏览器实时画面"]')
  const live=prev=>p.waitForRequest(r=>r.url()===url&&r.postDataJSON().op==='frame'&&r.postDataJSON().view&&r.postDataJSON().view!==prev)
  const ready=live()
  const visit=await send('在云电脑浏览器中打开4399','open')
  assert.ok(visit.operationId)
  const view=(await ready).postDataJSON().view
  const receipt=await get(visit.operationId,'done')
  assert.equal(receipt.kind,'visit')
  assert.equal(receipt.step,'navigated')
  assert.deepEqual(await recent(),{tasks:[receipt]})
  assert.deepEqual(await (await post(visit)).json(),{task:receipt,replayed:true})
  const next=live(view)
  const first=await send('看看当前页面，再打开弹跳火柴人。','observe')
  assert.ok(first.operationId)
  const viewed=await get(first.operationId,'done')
  assert.equal(viewed.step,'opened')
  await next
  const replay=await post(first)
  assert.equal(replay.status(),200)
  assert.deepEqual(await replay.json(),{task:viewed,replayed:true})
  assert.equal((await post({...first,target:'其他'})).status(),409)
  assert.equal((await post({...first,operationId:crypto.randomUUID()})).status(),409)
  const pending=await send('帮我总结这个页面的详细内容','assist')
  await get(pending.operationId,'running')
  await p.reload()
  await chat.fill('云电脑现在是什么状态')
  await chat.press('Enter')
  const card=p.getByRole('region',{name:'云电脑状态',exact:true})
  await card.getByRole('button',{name:'停止协助'}).click({timeout:2300})
  assert.equal((await get(pending.operationId,'stopped')).state,'stopped')
  await card.getByText(/已停止协助/).waitFor()
  await card.getByRole('button',{name:'打开云电脑'}).click()
  await p.getByRole('button',{name:'浏览器',exact:true}).last().click()
  await live()
  const current=await send('在当前页面找一个益智类游戏并打开','assist')
  assert.notEqual(current.view,view)
  const id=current.operationId
  await get(id,'running')
  // A delayed gesture from a previous document must not cancel the new one.
  assert.equal((await post({op:'input',view,input:{kind:'click',x:.5,y:.3}})).status(),409)
  assert.equal((await get(id)).state,'running')
  assert.equal((await post(current)).status(),200)
  assert.equal((await post({...current,goal:'只读'})).status(),409)
  assert.equal((await post({op:'cancel',id:first.operationId})).status(),409)
  // Lose the pending HTTP response. Only a fresh query may restore progress.
  await p.reload()
  await p.getByRole('button',{name:'云电脑',exact:true}).click()
  const status=p.getByRole('region',{name:'网页任务'})
  await status.getByText(/已打开链接/).waitFor({timeout:15000})
  const done=await get(id,'done')
  assert.equal(done.step,'opened')
  assert.equal((await snap()).task.id,id)
  await clip('desktop-task-recovered',status)
  await p.getByRole('button',{name:'浏览器',exact:true}).last().click()
  await screen.waitFor()
  await live()
  const read=await send('看看当前页面','observe')
  assert.equal((await get(read.operationId,'done')).step,'seen')
  await p.getByText(/拼图详情/).last().waitFor()
  assert.equal((await post(current)).status(),200)
  assert.equal((await snap()).task.id,read.operationId)
  const noMatch=await send('在当前页面找一个益智游戏并打开','assist')
  assert.equal((await get(noMatch.operationId)).id,noMatch.operationId)
  assert.equal((await get(noMatch.operationId,'done')).step,'no_match')
  const failed=await send('总结当前页面的内容，模拟故障','assist')
  assert.equal((await get(failed.operationId,'failed')).step,'summary_unavailable')
  const problem='已读取页面，暂时无法生成摘要'
  const message=p.getByRole('region',{name:'当前对话记录'}).getByRole('article').last()
  await message.getByRole('status').filter({hasText:'暂时没有可用的页面摘要，请在云电脑查看当前画面'}).waitFor()
  await message.getByText('分析页面 · 未完成',{exact:true}).waitFor()
  assert.equal(await status.count(),0,'当前网页任务结束后只在消息中显示结果')
  // A completed receipt must remain in progress history without becoming
  // a fresh alert every time the user opens a desktop for another question.
  await p.reload()
  await p.getByRole('button',{name:'云电脑',exact:true}).click()
  const desk=p.getByRole('region',{name:'云电脑',exact:true})
  await desk.getByText('终端就绪',{exact:true}).waitFor()
  assert.equal(await status.count(),0,'已结束的网页任务不应再次出现在桌面')
  await p.getByRole('button',{name:'任务进度',exact:true}).click()
  const tasks=p.getByRole('dialog',{name:'任务进度',exact:true})
  await tasks.getByRole('button',{name:/^近期记录/}).click()
  await tasks.locator('.rt-link').filter({hasText:problem}).waitFor()
  await p.keyboard.press('Escape')
  await tasks.waitFor({state:'hidden'})
  const opened=p.waitForResponse(r=>r.url()===url&&r.request().postDataJSON().op==='open')
  await send('在云电脑里打开 https://quotes.example.org/','open')
  assert.ok((await opened).ok())
  const catalog=(await live(read.view)).postDataJSON().view
  await send('看看当前页面','observe')
  await p.getByText(/本周更新了标准型号/).last().waitFor()
  const newPage=live(catalog)
  const quote=await send('看看当前页面，再打开报价说明。','observe')
  assert.equal((await get(quote.operationId,'done')).step,'opened')
  const history=await recent()
  assert.equal(history.tasks[0].id,quote.operationId)
  assert.equal(history.tasks.filter(t=>t.id===visit.operationId).length,1)
  assert.doesNotMatch(JSON.stringify(history),/拼图|4399|报价|http|ticket|view|摘要|详情|goal/)
  await newPage
  await p.getByText(/42,000 元/).last().waitFor()
  await p.screenshot({path:out+'/desktop-quote.png',animations:'disabled'})
  console.log('网页任务通过 · 同号重放与冲突 · 断线继续 · 重新打开查进度 · 原画面不重放')
},{codex:true,desktopFixture:true,legacyDesktop:true})
