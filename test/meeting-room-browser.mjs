import {withTestWorkbench} from './meeting-server.mjs'
import assert from 'node:assert/strict'
import {writeFile} from 'node:fs/promises'
import {nxSelectOption} from './nexus-select.mjs'


await withTestWorkbench(async({root,out,browser,p,api,btn,settled,clip,session})=>{
  const course=async()=> (await api('meetings')).room
  const tick=async(text,eventId=crypto.randomUUID())=>{
    const {id,rev}=await course()
    const {room}=await api('meetings',{op:'caption',id,rev,text,eventId})
    return room
  }
  const send=async text=>{
    await p.getByLabel('追加字幕',{exact:true}).fill(text)
    await btn('送入本场').click()
    await p.waitForFunction(()=>document.querySelector('[aria-label="追加字幕"]')?.value==='')
  }
  await p.addInitScript(()=>{
    window.micStarts=0
    class Fake{start(){window.micStarts++}abort(){}}
    Object.defineProperty(window,'SpeechRecognition',{value:Fake,configurable:true})
  })
  await p.goto(root+'/#/meeting-desk')
  assert.equal(await course(),undefined)
  await api('meetings',{op:'invite',grant:{auto:true,consent:false}},422)
  await p.getByText('其他参会方式',{exact:true}).click()
  await p.getByRole('button',{name:/只用字幕/}).click()
  await btn('开始记录').click()
  await send('许宁：我来核对合同，明天下午三点前给林岚意见。')
  assert.equal((await course()).notes[0].state,'suggested')
  assert.equal((await api('live')).jobs.length,0)
  await btn('结束接收，保留提醒').click()
  await btn('开始记录').waitFor()
  const input={goal:'本地库存复核',notes:'库存量(件)\n22\n23\n22\n11',everyMinutes:1440,urls:[],query:''}
  await api('live',{op:'create',input})
  const original=await settled(j=>j.goal===input.goal)
  await p.reload()
  await p.getByText('高级设置',{exact:true}).click()
  const room=p.locator('.mr')
  await nxSelectOption(room.locator('[role=combobox]'),original.id)
  await room.locator('input[type=text]').fill('库存表')
  await room.getByLabel(/复查一次/).check()
  await room.getByLabel(/为明确承诺建提醒/).check()
  await clip('meeting-allow',room)
  await p.getByText('其他参会方式',{exact:true}).click()
  await p.getByRole('button',{name:/只用字幕/}).click()
  await btn('开始记录').click()
  await send('许宁：我来核对合同，明天下午三点前给林岚意见。\n周怡：如果收到资料，我明天下午四点核对报价。\n李然：我明天上午九点提交报告。')
  const live=await settled(j=>j.goal.includes('许宁'))
  assert.equal((await course()).created,1)
  assert.doesNotMatch(live.notes,/周怡|李然|报价|提交报告/)
  assert.ok(!live.query&&!live.urls.length&&!live.research&&!live.feed)
  await send('李然：合同改到后天下午四点。')
  assert.equal((await course()).notes[0].state,'conflict')
  await send('许宁：更正一下，明天下午两点前给。')
  const revised=await settled(j=>j.id===live.id&&j.reviewAt!==live.reviewAt)
  assert.match(revised.notes,/更正/)
  await send('周怡：库存表已更新。')
  const reread=await settled(j=>j.id===original.id&&j.runs.length===2)
  assert.equal(reread.notes,input.notes)
  assert.ok((await course()).checked)
  await room.locator('details summary').click()
  await btn('生成一次性字幕许可').click()
  const key=JSON.parse(await room.getByLabel('本机字幕接入参数').inputValue())
  const {rev,id,ticket}=key
  const packet={id,rev,ticket,eventId:crypto.randomUUID(),text:'王玲：我明天下午四点核查工单。'}
  const stream=await api('meetings/captions',packet)
  assert.ok(stream.accepted&&stream.ticket!==ticket&&!stream.room)
  await api('meetings/captions',packet,403)
  const second=await browser.newContext()
  const s=await (await second.request.get(root+'/v1/session')).json()
  await api('meetings/captions',{...packet,rev:stream.rev,ticket:stream.ticket},404,second,s.rev)
  await second.close()
  const separate=await settled(j=>j.goal.includes('王玲'))
  await api('live',{op:'update',id:separate.id,rev:separate.rev,input:{...input,goal:'我手工改过的核查'}})
  await settled(j=>j.id===separate.id&&j.goal.includes('手工'))
  const conflict=await tick('王玲：更正，工单改到后天上午八点。')
  assert.equal(conflict.notes[0].state,'conflict')
  const ev=crypto.randomUUID()
  const first=await tick('周怡：库存表已更新。',ev)
  const twice=await tick('周怡：库存表已更新。',ev)
  assert.equal(twice.batches,first.batches)
  await api('meetings',{op:'caption',id,rev:first.rev,text:'不同的内容',eventId:ev},409)
  for(let i=0;i<12;i++)await tick('李林：'+'本次讨论排产计划，'.repeat(315)+'。')
  const before=await course()
  assert.ok(before.characters>30000)
  assert.equal(before.created,2)
  assert.equal((await api('live')).jobs.find(j=>j.id===original.id).runs.length,2)
  await btn('刷新进度').click()
  await room.getByText(/已收 .* 段/).waitFor()
  await clip('meeting-progress',room)
  await p.setViewportSize({width:368,height:820})
  await clip('meeting-narrow',room.locator('.mr-notes'))
  await btn('撤销会议授权').click()
  await btn('确认撤销并暂停提醒').click()
  await btn('开始记录').waitFor()
  const final=await course()
  assert.equal(final.state,'revoked')
  assert.equal((await api('live')).jobs.find(j=>j.id===live.id).status,'paused')
  assert.equal((await api('live')).jobs.find(j=>j.id===separate.id).status,'active')
  assert.ok(final.notes.every(n=>!n.quote))
  await api('meetings/captions',{...packet,rev:final.rev,ticket:stream.ticket},409)
  assert.equal(await p.evaluate(()=>window.micStarts),0)
  const switched=await api('demo/actor',{actor:'buyer'})
  await api('meetings',undefined,409)
  assert.equal((await api('meetings',undefined,200,undefined,switched.rev)).room,undefined)
  const evidence={session:session.actor,created:before.created,segments:before.batches,characters:before.characters,
    autoChecks:reread.runs.length-1,initial:live.reviewAt,revised:revised.reviewAt,ended:final.state,
    actions:final.notes.map(n=>n.state),singleUse:true,otherSessionRejected:true,microphone:false}
  await writeFile(out+'/meeting.json',JSON.stringify(evidence,null,2))
  console.log(JSON.stringify(evidence))
})
