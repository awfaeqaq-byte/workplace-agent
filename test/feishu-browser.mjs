// Isolated test database and synthetic meeting. Never contact a live tenant.
import assert from 'node:assert/strict'
import {withTestWorkbench} from './meeting-server.mjs'

await withTestWorkbench(async({p,pairHome,api,btn,root})=>{
  let submissions=0,active
  const external=[]
  p.on('request',req=>{
    if(req.postData()?.includes('synthetic-secret')&&!req.url().endsWith('/v1/chat/meeting-feishu'))external.push(req.url())
  })
  await p.route('**/v1/chat/meeting-feishu',async route=>{
    if(route.request().method()==='GET')return route.continue()
    const {grant,connection}=route.request().postDataJSON()
    assert.deepEqual(connection,{mode:'bot',app:{appId:'cli_dummyapp',appSecret:'synthetic-secret'},meetingNo:'123456789'})
    submissions++
    const {room}=await api('meetings',{op:'invite',grant})
    active=room.id
    await route.fulfill({json:{room:{...room,feishu:{mode:'bot',state:'connecting',skipped:0}}}})
  })
  await p.route('**/v1/meetings',async route=>{
    if(!active||route.request().method()!=='GET')return route.continue()
    const {room}=await api('meetings')
    await route.fulfill({json:{room:room?.id===active?{...room,batches:1,feishu:{mode:'bot',state:'joined',skipped:0}}:room}})
  })
  await p.route('**/v1/meetings/transcript/**',async route=>{
    const {room}=await api('meetings')
    await route.fulfill({json:{from:0,rev:room.rev,lines:[{source:'feishu',speaker:'赵宁',text:'本周核查新报价。',at:4000}]}})
  })
  await pairHome()
  const input=p.getByLabel('给管家发消息')
  await input.fill('帮我参加飞书会议')
  await input.press('Enter')
  await p.getByLabel('飞书会议号或链接').fill('https://vc.feishu.cn/j/123456789?pwd=ignore')
  await p.getByLabel('飞书 App ID').fill('cli_dummyapp')
  await p.getByLabel('飞书 App Secret').fill('synthetic-secret')
  await p.setViewportSize({width:375,height:812})
  assert(await p.locator('.fs-join').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  assert(await btn('加入飞书会议').isDisabled())
  await p.getByLabel(/我已获准将本场飞书/).check()
  await p.getByRole('button',{name:/跟随本人/}).click()
  assert(!await p.getByLabel(/我已获准将本场飞书/).isChecked())
  await p.getByRole('button',{name:/机器人入会/}).click()
  await p.getByLabel(/我已获准将本场飞书/).check()
  assert.equal(submissions,0)
  await btn('加入飞书会议').click()
  await p.getByText('管家已加入飞书会议').waitFor()
  await p.locator('.mc-lines').getByText(/赵宁/).waitFor()
  assert.equal(await p.locator('.mr-sound').count(),0)
  await btn('结束并生成纪要').click()
  await p.getByLabel('会议纪要',{exact:true}).filter({hasText:'本周核查新报价'}).waitFor()
  assert.equal(submissions,1)
  assert.equal(p.url(),root+'/#/home')
  assert.deepEqual(external,[])
  assert(!await p.evaluate(()=>[localStorage,sessionStorage].some(store=>JSON.stringify(store).includes('synthetic-secret'))))
  console.log('✓ 对话进入飞书，窄屏授权、发言标注、会后纪要及凭据隔离')
},{codex:true})
