// Real UI and disposable PostgreSQL. No real keys, external deliveries or live models.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {withTestWorkbench} from './meeting-server.mjs'
import {workspaceStamp} from '../shared/workspace-stamp.ts'

await withTestWorkbench(async({p,root,pairHome,api,session,btn,out,ctx})=>{
  const endpoint=root+'/v1/chat/notices'
  const headers={'x-session-revision':String(session.rev),'x-workspace-scope':workspaceStamp(session),
    'sec-fetch-site':'same-origin',origin:root}
  const get=async()=>{
    const response=await ctx.request.get(endpoint,{headers})
    assert.equal(response.status(),200)
    return response.json()
  }
  const card=p.locator('.nt-inline')
  const attempt=(data,extra={})=>ctx.request.post(endpoint,{headers:{...headers,...extra},data})
  assert.equal((await get()).channels.wecom.available,false)
  assert.equal((await attempt({op:'enable',confirmed:true,channel:'mac',version:'off'})).status(),403)
  assert.equal((await attempt({op:'read',id:'0'.repeat(64)},{'x-workspace-scope':'wrong'})).status(),409)
  let box=await api('companion')
  const update=async data=>{box=await api('companion',{rev:box.rev,...data})}
  const clock=minutes=>{
    const d=new Date(Date.now()+minutes*60_000)
    return [d.getHours(),d.getMinutes()].map(v=>String(v).padStart(2,'0')).join(':')
  }
  await update({op:'configure',settings:{...box.settings,quiet:true,from:clock(-10),to:clock(10)}})
  const title='我会核对样品清单'
  await update({op:'add',text:title})
  const item=box.items.find(v=>v.text===title)
  assert.ok(item)
  await update({op:'remind',id:item.id,expiresAt:item.expiresAt,remindAt:new Date(Date.now()+4300).toISOString()})
  const ordinary='我会核对物流信息'
  await update({op:'add',text:ordinary})
  assert.equal((await get()).unread,1)
  assert.equal((await get()).quietUnread,0)
  assert.equal((await api('companion/badge')).count,0)
  await pairHome()
  await btn('管家提醒').click()
  await p.getByText('通知渠道',{exact:false}).first().waitFor()
  await p.locator('.nt-settings summary').click()
  if(!process.argv.includes('--no-screenshots'))await p.screenshot({path:out+'/notice-settings-side.png',animations:'disabled'})
  await btn('设置企业微信群机器人').click()
  await p.getByLabel('群机器人 Webhook 地址').fill('https://example.org/no')
  await btn('确认向这个群推送').click()
  await p.locator('.nt-center [role="alert"]').waitFor()
  await btn('取消').click()
  await p.locator('.nt-center [role="alert"]').waitFor({state:'hidden'})
  // Another tab can close a channel while this form is open. The password
  // must not silently attach to the refreshed settings version.
  await btn('设置企业微信群机器人').click()
  const input=p.getByLabel('群机器人 Webhook 地址')
  await input.fill('https://example.invalid/not-a-real-webhook')
  const updated={...await get(),version:randomUUID()}
  await p.route(endpoint,route=>route.request().method()==='GET'?route.fulfill({json:updated}):route.abort())
  await p.locator('.nt-center').getByRole('button',{name:'刷新'}).click()
  await input.waitFor({state:'hidden',timeout:4500})
  await btn('设置企业微信群机器人').click()
  assert.equal(await input.inputValue(),'')
  await btn('取消').click()
  await p.unroute(endpoint)
  await btn('关闭').click()
  await card.getByText(title).waitFor({timeout:19000})
  assert.match(await card.innerText(),/时间到了/)
  assert.equal((await get()).unread,2)
  assert.equal((await get()).quietUnread,1)
  assert.equal(await btn('管家提醒').innerText(),'1')
  assert.equal((await api('companion/badge')).count,1)
  if(!process.argv.includes('--no-screenshots'))await p.screenshot({path:out+'/notice-chat-side.png',animations:'disabled'})
  for(const width of [390,320]){
    await p.setViewportSize({width,height:760})
    await p.waitForTimeout(180)
    assert.equal(await p.locator('.nx-toolbar').evaluate(el=>el.scrollWidth<=el.clientWidth+1),true)
    assert.equal(await card.evaluate(el=>el.scrollWidth<=el.clientWidth+1),true)
  }
  await p.setViewportSize({width:1300,height:900})
  await card.getByRole('button',{name:'知道了'}).click()
  await card.waitFor({state:'hidden'})
  const prior=await get()
  assert.equal(prior.unread,1)
  assert.equal(prior.quietUnread,0)
  assert.equal(await btn('管家提醒').innerText(),'')
  const seen=prior.items.find(m=>m.title===title)
  assert.equal(seen.read,true)
  assert.equal((await api('companion')).items.find(v=>v.id===item.id).status,'pending')
  await p.reload()
  await btn('管家提醒').click()
  await p.locator('.nt-read').waitFor()
  await update({op:'forget',id:item.id})
  const after=await get()
  assert.deepEqual(after.items.map(m=>m.title),[ordinary])
  await p.locator('.nt-read').waitFor({state:'detached',timeout:3000})
  assert.equal((await attempt({op:'read',id:seen.id})).status(),409)
  assert.equal((await get()).channels.wecom.enabled,false)
  console.log('PASS 勿扰时段的预约到点提示、移动视口、已读持久化、撤回、配对与外部设置校验')
},{codex:true})
