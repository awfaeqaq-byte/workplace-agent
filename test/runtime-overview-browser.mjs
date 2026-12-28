// End-to-end with a disposable database, paired UI and no external sites.
import assert from 'node:assert/strict'
import {workspaceStamp} from '../shared/workspace-stamp.ts'
import {withTestWorkbench} from './meeting-server.mjs'

await withTestWorkbench(async({p,root,btn,pairHome,settled,api,clip,out,session,ctx})=>{
  const panel=p.getByRole('dialog',{name:'任务进度',exact:true})
  const chat=p.getByLabel('给管家发消息',{exact:true})
  const desktop=root+'/v1/chat/desktop'
  const ops=[],model=[]
  p.on('request',req=>{
    if(req.url()===desktop)ops.push(req.postDataJSON())
    if(req.url()===root+'/v1/chat/send')model.push(req.postDataJSON())
  })
  const ask=async text=>{
    await chat.fill(text)
    await chat.press('Enter')
  }
  const close=async()=>{
    await p.keyboard.press('Escape')
    await panel.waitFor({state:'hidden'})
  }
  const fit=async width=>{
    await p.setViewportSize({width,height:width<500?744:850})
    await p.evaluate(()=>document.fonts.ready)
    await p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
    const overflow=await p.locator('html,.nx-toolbar,.rt-tasks,.rt-filters,.rt-list,.rt-link').evaluateAll(nodes=>
      nodes.filter(n=>n.scrollWidth>n.clientWidth+1).map(n=>[n.className,n.scrollWidth,n.clientWidth]))
    assert.deepEqual(overflow,[])
  }
  const group=name=>panel.getByRole('button',{name:new RegExp('^'+name)})
  await pairHome()
  await btn('任务进度').waitFor()
  await chat.fill('先保留这条未发送的草稿')
  await btn('任务进度').click()
  await panel.getByText('目前没有进行中的任务').waitFor()
  await close()
  assert.equal(await chat.inputValue(),'先保留这条未发送的草稿')
  const goal='帮我盯一下二号线机械臂的运行情况，结合最新报价评估是否值得更换。'
  await ask(goal)
  await btn('使用机械臂样例').click()
  await btn('确认开始跟进').click()
  const work=await settled(row=>row.goal.includes('机械臂'))
  await btn('暂停跟进').waitFor()
  await btn('关闭此操作').click()
  const query='你现在在忙什么？'
  await chat.fill(query)
  await p.locator('.nx-editor').getByText(/任务进度/).first().waitFor()
  await chat.press('Enter')
  const watch=panel.locator('.rt-link').filter({hasText:'持续跟进'})
  await watch.waitFor()
  assert.equal(await chat.inputValue(),'')
  assert.ok(!(await panel.innerText()).includes(goal))
  const [item]=(await api('runtime/tasks')).items
  assert.equal(item.id,'job:'+work.id)
  const watchGroup=group(item.state==='review'?'待核对':'进行中')
  for(const width of [320,390,1350])await fit(width)
  await watch.click()
  await btn('暂停跟进').waitFor()
  assert.equal(p.url(),root+'/#/home')
  await btn('关闭此操作').click()
  if(process.platform==='darwin'){
    const lost=async route=>route.request().postDataJSON().op==='tasks'?
      route.fulfill({status:403,json:{message:'不可用'}}):route.fallback()
    await p.route(desktop,lost)
    await ask('任务进度')
    await panel.getByRole('alert').waitFor()
    await watch.waitFor()
    await close()
    await p.unroute(desktop,lost)

    await btn('云电脑').click()
    const desk=p.getByRole('region',{name:'云电脑',exact:true})
    await desk.getByText('终端就绪',{exact:true}).waitFor()
    await desk.getByRole('button',{name:'终端',exact:true}).click()
    const command=desk.getByLabel('云电脑命令')
    await command.fill('echo NX_DROP_TEST_ONLY')
    assert.equal(ops.filter(x=>x.op==='run').length,0)
    // Drop only the initial response after the executor accepted the command.
    // The UI must use the receipt to consume the old approval and editor text.
    const drop=async route=>{
      if(route.request().postDataJSON().op!=='run')return route.fallback()
      const res=await route.fetch({headers:{...await route.request().allHeaders(),origin:root,'sec-fetch-site':'same-origin'}})
      assert.equal(res.status(),200)
      return route.abort('failed')
    }
    await p.route(desktop,drop)
    await desk.getByRole('button',{name:'确认并运行'}).click()
    await desk.getByText('NX_DROP_TEST_ONLY',{exact:true}).waitFor()
    await p.unroute(desktop,drop)
    assert.equal(await command.inputValue(),'')
    await command.fill('echo NX_STATUS_TEST_ONLY; sleep 50')
    await desk.getByRole('button',{name:'确认并运行'}).click()
    await desk.getByText('NX_STATUS_TEST_ONLY',{exact:true}).waitFor()
    const started=ops.findLast(x=>x.op==='run')
    assert.ok(started.operationId)
    await p.reload()
    await ask('查看我的任务进度')
    const stop=panel.getByRole('button',{name:'停止任务',exact:true})
    await stop.waitFor()
    await watchGroup.click()
    await watch.waitFor()
    await group('进行中').click()
    await stop.waitFor()
    assert.doesNotMatch(await panel.innerText(),/NX_STATUS|sleep|echo|operationId/)
    await fit(320)
    await clip('runtime-panel-mobile',panel.locator('.rt-tasks'))
    await fit(1350)
    await stop.click({trial:true})
    await panel.locator('.rt-link').first().evaluate(element=>{
      const box=element.getBoundingClientRect()
      if(!element.contains(document.elementFromPoint(box.left+20,box.top+18)))throw Error('任务详情没有出现在可见区域')
    })
    await p.screenshot({path:out+'/runtime-panel.png',animations:'disabled'})
    await stop.click()
    await btn('确认停止').waitFor()
    await p.keyboard.press('Escape')
    await stop.waitFor()
    assert.equal(ops.filter(x=>x.op==='cancel').length,0)
    await stop.click()
    await btn('确认停止').click()
    await panel.getByText('已停止这项云电脑任务。').waitFor()
    await watchGroup.click()
    await watch.waitFor()
    await group('近期记录').click()
    const ended=panel.locator('.rt-link').filter({hasText:'已停止命令'})
    await ended.waitFor()
    assert.deepEqual(ops.filter(x=>x.op==='cancel'),[{op:'cancel',id:started.operationId}])
    assert.equal(ops.filter(x=>x.op==='run').length,2)
    await ended.click()
    await desk.getByRole('region',{name:'终端输出'}).getByText('已停止',{exact:true}).waitFor()
    // A second client starts a different command. Opening a historical
    // record must refresh the current terminal, never replay the old one.
    const headers={origin:root,'sec-fetch-site':'same-origin','x-session-revision':String(session.rev),'x-workspace-scope':workspaceStamp(session)}
    const post=async data=>{
      const res=await ctx.request.post(desktop,{headers,data})
      assert.equal(res.status(),200)
      return res.json()
    }
    const ticket=(await post({op:'state'})).ticket
    const operationId=crypto.randomUUID()
    // Open the panel while the desktop is idle. The second client's task
    // must arrive without reopening the drawer or polling a stopped task.
    await btn('任务进度').click()
    await watch.waitFor()
    await group('进行中').click()
    assert.equal(await stop.count(),0)
    await post({op:'run',command:'echo NX_SECOND_CLIENT; sleep 40',ticket,operationId,confirmed:true})
    await stop.waitFor({timeout:3500})
    await group('近期记录').click()
    await ended.getByText('查看当前终端').click()
    await desk.getByText('NX_SECOND_CLIENT',{exact:true}).waitFor()
    let denied=0
    const paused=async route=>{
      if(route.request().postDataJSON().op!=='state')return route.fallback()
      denied++
      return route.fulfill({status:403,json:{message:'请检查本机配对'}})
    }
    await p.route(desktop,paused)
    await desk.getByRole('alert').filter({hasText:'请检查本机配对'}).waitFor()
    await p.waitForTimeout(1400)
    assert.equal(denied,1,'stop polling on lost access')
    assert.equal(await desk.getByText('NX_SECOND_CLIENT',{exact:true}).count(),0)
    await p.unroute(desktop,paused)
    assert.equal((await post({op:'cancel',id:operationId})).task.state,'stopped')
    await desk.getByRole('button',{name:'刷新云电脑状态'}).click()
    await desk.getByRole('region',{name:'终端输出'}).getByText('已停止',{exact:true}).waitFor()
    assert.equal(ops.filter(x=>x.op==='run').length,2)
    await desk.getByRole('button',{name:'收起云电脑',exact:true}).click()
    assert.equal((await api('live')).jobs.find(j=>j.id===work.id).status,'active')
  }
  assert.deepEqual(model,[])
  console.log('PASS 主对话查进度、保留草稿、回到原跟进、单一来源故障、刷新后按任务停止、身份隔离与窄屏布局')
},{codex:true})
