// Real PostgreSQL, live scheduler, SSE and UI. All materials are local.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {setTimeout as wait} from 'node:timers/promises'
import {withTestWorkbench} from './meeting-server.mjs'

await withTestWorkbench(async({p,root,btn,pairHome,api,settled,browser})=>{
  const panel=p.getByRole('dialog',{name:'任务进度',exact:true})
  const input=p.getByLabel('给管家发消息',{exact:true})
  const watch=panel.locator('.rt-link').filter({hasText:'持续跟进'})
  const paths=[]
  p.on('request',r=>{if(r.url().startsWith(root+'/v1/'))paths.push([r.method(),r.url().slice(root.length)])})
  await pairHome()
  await btn('任务进度').waitFor()
  await p.evaluate(()=>new Promise((resolve,reject)=>{
    const events=new EventSource('/v1/stream')
    window.changes=[]
    events.addEventListener('ready',()=>resolve(true))
    events.addEventListener('runtime',event=>window.changes.push(event.data))
    events.onerror=()=>reject(Error('SSE connection failed'))
  }))
  await input.fill('保留未发送的原话')
  await btn('任务进度').click()
  await panel.getByText('目前没有进行中的任务').waitFor()
  const add=async (client,rev)=>api('live',{op:'create',key:randomUUID(),input:{
    goal:'跟进二号线内部停机记录',notes:'检修单 A-023 仅限本岗核对。',urls:[],query:'',everyMinutes:60
  }},200,client,rev)
  const reads=()=>paths.filter(([m,u])=>m==='GET'&&u==='/v1/runtime/tasks').length
  const foreign=await browser.newContext()
  try{
    const other=await api('session',undefined,200,foreign)
    const start=reads()
    await add(foreign,other.rev)
    await wait(450)
    assert.deepEqual(await p.evaluate(()=>window.changes),[])
    assert.equal(reads(),start)
  }finally{await foreign.close()}
  const start=Date.now()
  const job=await add()
  const current=await settled(j=>j.id===job.createdId)
  await watch.waitFor({timeout:3500})
  assert.ok(Date.now()-start<5000,'不能等 30 秒定时兜底')
  assert.doesNotMatch(await panel.innerText(),/内部停机记录|检修单 A-023/)
  const changes=await p.evaluate(()=>window.changes)
  assert.ok(changes.length>0&&changes.every(e=>e==='{}'))
  await wait(450)
  // Simulate an older in-flight refresh that finishes after the pause.
  const release=Promise.withResolvers(),held=Promise.withResolvers()
  await p.route(root+'/v1/runtime/tasks',async route=>{
    const response=await route.fetch()
    held.resolve()
    await release.promise
    await route.fulfill({response})
  },{times:1})
  try{
    await btn('刷新任务进度').click()
    await Promise.race([held.promise,wait(2000).then(()=>{throw Error('refresh not started')})])
    const count=reads()
    await api('live',{op:'pause',id:current.id,rev:current.rev})
    await wait(340)
    assert.equal(reads(),count,'a wake-up must not abort an existing read')
  }finally{release.resolve()}
  await watch.getByText('已暂停跟进',{exact:true}).waitFor({timeout:3500})
  assert.ok(reads()<=6,'同批更新被合并')
  await p.keyboard.press('Escape')
  await panel.waitFor({state:'hidden'})
  const closed=reads()
  const paused=(await api('live')).jobs.find(j=>j.id===current.id)
  await api('live',{op:'resume',id:paused.id,rev:paused.rev})
  await wait(450)
  assert.equal(reads(),closed,'关闭任务面板后不应持续读取清单')
  assert.equal(await input.inputValue(),'保留未发送的原话')
  await btn('任务进度').click()
  await watch.click()
  const work=p.getByRole('region',{name:'持续跟进',exact:true})
  await work.getByRole('button',{name:'暂停跟进'}).waitFor()
  const active=await settled(j=>j.id===current.id)
  const stopped=await api('live',{op:'pause',id:active.id,rev:active.rev})
  await work.getByRole('button',{name:'恢复跟进'}).waitFor({timeout:3500})
  assert.match(await work.innerText(),/内部停机记录/)
  await api('live',{op:'revoke',id:active.id,rev:stopped.jobs.find(j=>j.id===active.id).rev})
  await work.getByText(/已撤回/).waitFor({timeout:3500})
  assert.doesNotMatch(await work.innerText(),/内部停机记录|检修单 A-023/)
  assert.equal(await work.locator('button,a,details').count(),0)
  await btn('关闭此操作').click()
  assert.equal(await input.inputValue(),'保留未发送的原话')
  const {id}=await api('studio',{op:'create',key:randomUUID(),input:{
    goal:'按车间合计返工费',mode:'agent',model:'rules',
    source:{kind:'note',text:'车间,返工费\n一车间,1200\n二车间,300\n一车间,-200'}
  }})
  let run
  for(let i=0;i<100;i++){
    run=(await api('studio')).runs.find(r=>r.id===id)
    if(run?.status==='done')break
    await wait(100)
  }
  assert.equal(run?.status,'done')
  await btn('任务进度').click()
  await panel.getByRole('button',{name:/^近期记录/}).click()
  await panel.locator('.rt-link').filter({hasText:'执行中心'}).click()
  const detail=p.getByRole('region',{name:'对话内执行',exact:true})
  await detail.getByText(/一车间/).first().waitFor()
  await api('studio',{op:'delete',id,rev:run.rev})
  await detail.getByText(/找不到这次执行|已移除/).waitFor({timeout:3500})
  assert.doesNotMatch(await detail.innerText(),/返工费|一车间|二车间/)
  assert.equal(await detail.locator('a,button,details').count(),0)
  await btn('关闭此操作').click()
  assert.equal(await input.inputValue(),'保留未发送的原话')
  assert.equal(paths.filter(([m,url])=>m==='POST'&&['/v1/live','/v1/chat/send'].includes(url)).length,0)
  console.log('PASS 其他工作区无刷新，当前岗位跨页更新，通知无正文、晚到响应不覆盖暂停、撤销职责与删除结果即收回、关闭不轮询，保留草稿。')
},{codex:true})
