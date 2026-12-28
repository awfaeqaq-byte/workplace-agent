// Two authenticated devices hold the same office. Neither inherits the
// other's meeting consent, even on a slow network or after a room closes.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {setTimeout as wait} from 'node:timers/promises'
import {withTestWorkbench} from './meeting-server.mjs'
import {workspaceStamp} from '../shared/workspace-stamp.ts'

await withTestWorkbench(async({api,browser,ctx,root,clip})=>{
  const errors=[]
  const excerpt='周怡：请核对合同中约定的交付日。'
  const hidden='林岚：这句只供销售部门阅读。'
  async function login(client,command){
    const original=await api('session',undefined,200,client)
    await api('team',command,200,client,original.rev)
    const session=await api('session',undefined,200,client)
    const query=(path,data)=>api(path,data,200,client,session.rev)
    return {query,session}
  }
  const {query:host}=await login(ctx,{op:'create',name:'分岗验收',label:'销售',actor:'lin'})
  const guest=async(code,width)=>{
    const c=await browser.newContext({locale:'zh-CN',permissions:[],serviceWorkers:'block',viewport:{width,height:880}})
    const {query,session}=await login(c,{op:'join',code,label:width===360?'法务移动端':'法务电脑'})
    const calls=[],events=[]
    await c.route('**/*',route=>{
      const url=new URL(route.request().url())
      if(url.origin===root)return route.continue()
      errors.push('external')
      return route.abort()
    })
    const p=await c.newPage()
    p.setDefaultTimeout(8500)
    p.on('pageerror',error=>errors.push(error.message))
    p.on('request',request=>{
      const u=new URL(request.url())
      if(u.pathname.startsWith('/v1/meetings')||u.pathname==='/v1/chat/send')
        calls.push([request.method(),u.pathname+u.search,request.postDataJSON()?.op])
    })
    const cdp=await c.newCDPSession(p)
    await cdp.send('Network.enable')
    cdp.on('Network.eventSourceMessageReceived',e=>{if(e.eventName==='meeting')events.push(e.data)})
    await p.addInitScript(()=>{
      window.micStarts=0
      if(navigator.mediaDevices)navigator.mediaDevices.getUserMedia=async()=>{window.micStarts++;throw Error('no microphone')}
    })
    await p.goto(root+'/#/assistant')
    const draft='草稿不应被邀请覆盖'
    const text=p.getByLabel('给管家发消息',{exact:true})
    await text.fill(draft)
    const btn=name=>p.getByRole('button',{name,exact:true})
    await btn('管家提醒').click()
    await p.locator('.nt-center').getByText('0 条未读').waitFor()
    const open=async id=>{
      const link=p.locator('.nt-center a[href="#/meeting-desk?invitation='+id+'"]')
      await link.waitFor({timeout:3000})
      await link.click()
      await btn('同意并查看选段').waitFor()
      assert.equal(await p.getByText(excerpt).count(),0)
      assert.equal(p.url(),root+'/#/assistant')
    }
    const denied=async()=>p.getByText(/本次邀请已失效/).waitFor({timeout:2600})
    return {p,c,query,session,btn,open,denied,calls,events,text,draft}
  }
  const first=await guest((await host('team',{op:'invite',actor:'legal'})).code,360)
  const other=await guest((await first.query('team',{op:'pair'})).code,1260)
  const {room}=await host('meetings',{op:'invite',grant:{auto:false,share:true,consent:true}})
  let rev=room.rev
  for(const text of [excerpt,hidden])rev=(await host('meetings',{op:'caption',id:room.id,rev,eventId:randomUUID(),text})).room.rev
  let {stage}=await host('meetings/guests')
  const offer=async()=>(await host('meetings/guests',{op:'offer',id:stage.id,rev:stage.rev,request:randomUUID(),
    role:'legal',minutes:5,lines:[stage.lines[0].id],confirmed:true})).outgoing[0]
  const invitation=await offer()
  const path='/v1/meetings/guests?invitation='+invitation.id
  for(const headers of [{'x-session-revision':String(first.session.rev)},
    {'x-session-revision':String(first.session.rev),'x-workspace-scope':'other-device'}])
    assert.equal((await first.c.request.get(root+path,{headers})).status(),409)
  await Promise.all([first.open(invitation.id),other.open(invitation.id)])
  await first.btn('同意并查看选段').click()
  await Promise.all([first.p.getByText(excerpt).waitFor(),other.denied()])
  const card=first.p.getByRole('region',{name:'岗位参会'})
  await clip('runtime-inchat-invitation',card)
  assert.ok(await first.p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  for(const g of [first,other]){
    assert.ok(g.events.length>=2)
    assert.ok(g.events.every(data=>data==='{}'))
    assert.equal(await g.p.getByText(hidden).count(),0)
    assert.ok(g.calls.every(([,url])=>url===path))
  }
  assert.equal(await other.p.getByText(excerpt).count(),0)
  const sibling=await other.c.request.get(root+path,{headers:{'x-session-revision':String(other.session.rev),
    'x-workspace-scope':workspaceStamp({...other.session,device:other.session.team.device})}})
  assert.equal(sibling.status(),200)
  assert.deepEqual((await sibling.json()).incoming,[])
  console.log('PASS 参会提醒在两台设备实时出现，接受前没有原话，同意后只由接受设备看到一条选段')

  // Hold an authorized read until after revocation. The old response must
  // not reveal the passage a second time.
  let release,captured
  const held=new Promise(resolve=>{release=resolve})
  const seen=new Promise(resolve=>{captured=resolve})
  await first.p.route(root+path,async route=>{
    const res=await route.fetch()
    assert.equal((await res.json()).incoming[0].excerpts[0],excerpt)
    captured()
    await held
    await route.fulfill({response:res})
  },{times:1})
  const before=other.events.length
  await first.btn('刷新邀请').click()
  await Promise.race([seen,wait(8500,undefined,{ref:false}).then(()=>assert.fail('未捕获所选的邀请读取'))])
  await host('meetings/guests',{op:'revoke',id:invitation.id,rev:invitation.rev,confirmed:true})
  await first.denied()
  const oldRead=first.p.waitForResponse(async response=>response.url()===root+path&&
    (await response.json()).incoming.length>0)
  release()
  await (await oldRead).finished()
  await first.p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(null)))))
  assert.equal(await first.p.getByText(excerpt).count(),0)
  assert.equal(other.events.length,before)
  console.log('PASS 撤回后过期的读响应不能重新显示原文，已失去资格的设备不收到后续变化')

  await other.btn('关闭此操作').click()
  await other.btn('管家提醒').click()
  const second=await offer()
  await other.open(second.id)
  await other.btn('同意并查看选段').click()
  await other.p.getByText(excerpt).waitFor()
  await host('meetings',{op:'end',id:room.id,rev})
  await other.denied()
  await first.btn('关闭此操作').click()
  await first.btn('管家提醒').click()
  const next=(await host('meetings',{op:'invite',grant:{auto:false,share:true,consent:true}})).room
  await host('meetings',{op:'caption',id:next.id,rev:next.rev,eventId:randomUUID(),text:excerpt})
  stage=(await host('meetings/guests')).stage
  const third=await offer()
  await first.open(third.id)
  await first.btn('同意并查看选段').click()
  await first.p.getByText(excerpt).waitFor()
  const previous=first.events.length
  await host('team',{op:'recovery'})
  await host('team',{op:'logout'})
  await first.denied()
  assert.ok(first.events.length>previous,'主持人退出后，应主动收回选段')
  console.log('PASS 主持人直接退出设备，接收方立即收回在读选段')
  for(const g of [first,other]){
    assert.equal(await g.p.getByText(excerpt).count(),0)
    assert.equal(await g.text.inputValue(),g.draft)
    assert.deepEqual(g.calls.filter(([method])=>method==='POST').map(([, ,op])=>op),g===first?['accept','accept']:['accept'])
    assert.equal(await g.p.evaluate(()=>window.micStarts),0)
    await g.c.close()
  }
  assert.deepEqual(errors,[])
  console.log('PASS 会议结束后收回选段，未打开麦克风、提交模型消息、丢弃草稿或重复写入')
})
