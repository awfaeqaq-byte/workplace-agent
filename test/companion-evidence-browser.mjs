// Loopback workbench and two independent CSV checks, without a model.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {withTestWorkbench} from './meeting-server.mjs'

await withTestWorkbench(async({p,root,api,btn,pairHome,settled})=>{
  const goal='良品率低于95%时复核'
  const initial=await api('companion')
  await api('companion',{op:'configure',rev:initial.rev,settings:{...initial.settings,decisions:true,recall:true}})
  const follow=async(id,action,hours)=>{
    const j=await settled(j=>j.id===id)
    const followAt=hours?new Date(Date.now()+hours*3600_000).toISOString():undefined
    await api('live',{op:'case',action,id,rev:j.rev,followAt,key:j.book.cases[0].key,
      receipt:action==='close'?'内部单据 T009':undefined})
  }
  const create=async n=>{
    const notes='日期,良品率,维护费\n1,98%,10美元\n2,'+(90-n)+'%,100元'
    const {createdId}=await api('live',{op:'create',key:randomUUID(),input:{goal,notes,urls:[],query:'',everyMinutes:1440}})
    assert.ok(createdId)
    await follow(createdId,'accept',n)
    return createdId
  }
  const a=await create(1),b=await create(2)
  await p.goto(root+'/#/companion')
  await btn('立即整理').click()
  const evidence=p.locator('.cm-item')
  await evidence.locator('.cm-proof summary').click()
  for(const id of [a,b]){
    await evidence.locator('blockquote').filter({hasText:id.slice(0,8)}).waitFor()
    assert.equal(await evidence.locator('a[href="#/live?job='+id+'"]').count(),1)
  }
  await btn('记住 30 天').click()
  await btn('记住 30 天').waitFor({state:'hidden'})
  assert.equal((await api('companion')).items[0].status,'saved')
  await pairHome()
  const panel=p.getByRole('dialog',{name:'任务进度',exact:true})
  const rows=panel.locator('.rt-link')
  const writes=[]
  p.on('request',r=>{
    const path=new URL(r.url()).pathname
    if(r.method()==='POST'&&['/v1/chat/send','/v1/companion','/v1/live'].includes(path))writes.push(path)
  })
  const show=async expected=>{
    const response=p.waitForResponse(r=>r.url()===root+'/v1/companion/recall'&&r.status()===200)
    if(await panel.isVisible())await btn('刷新任务进度').click()
    else{
      const chat=p.getByLabel('给管家发消息',{exact:true})
      await chat.fill('我的记忆')
      await chat.press('Enter')
    }
    await (await response).finished()
    await panel.getByText('关注与待办 · '+expected.length).waitFor()
    assert.equal(await rows.count(),expected.length)
    assert.deepEqual(await rows.locator('strong').allTextContents(),expected.map(()=>goal))
    assert.deepEqual(await rows.locator('.rt-meta').allTextContents().then(values=>
      values.map(value=>value.match(/来源职责 ([a-f0-9]{8})/)?.[1])),expected.map(id=>id.slice(0,8)))
    assert.doesNotMatch(await panel.innerText(),/维护费|美元|100元|T009/)
  }
  const open=async id=>{
    await panel.getByRole('button',{name:new RegExp(id.slice(0,8))}).click()
    await btn('暂停跟进').waitFor()
    const report=(await settled(j=>j.id===id)).runs[0]
    assert.equal(await p.locator('.hw-report p').first().innerText(),report.summary)
    await p.locator('.hw-report details summary').first().click()
    const quote=await p.locator('.hw-source blockquote').first().textContent()
    assert.equal(quote,report.evidence[0].excerpt)
    assert.ok(quote.includes(id===a?'89%':'88%'))
    assert.equal(p.url(),root+'/#/home')
    await btn('关闭此操作').click()
  }
  await show([a,b])
  for(const width of [390,320]){
    await p.setViewportSize({width,height:760})
    assert.deepEqual(await panel.locator('.rt-tasks,.rt-meta,.rt-link').evaluateAll(nodes=>
      nodes.filter(n=>n.scrollWidth>n.clientWidth+2).map(n=>n.className)),[])
  }
  await p.setViewportSize({width:1300,height:900})
  await open(a)
  await follow(a,'reschedule',3)
  await show([b,a])
  await open(b)
  await follow(b,'close')
  await show([a])
  await follow(b,'reopen',1)
  await show([b,a])
  const job=await settled(j=>j.id===a)
  const notes='日期,良品率,维护费\n1,98%,10美元\n2,99%,100元'
  await api('live',{op:'update',id:a,rev:job.rev,input:{goal,notes,urls:[],query:'',everyMinutes:1440}})
  await settled(j=>j.id===a&&j.runs[0].attention?.at)
  await show([a,b])
  assert.deepEqual(await rows.locator('.rt-state').allTextContents(),['待核对','跟进中'])
  assert.doesNotMatch(await panel.innerText(),/99%|回到设定范围/)
  assert.deepEqual(writes,[])
  console.log('PASS 同名职责核对依据、分别定位、改期排序、办结重开、窄屏与只读回顾')
},{codex:true})
