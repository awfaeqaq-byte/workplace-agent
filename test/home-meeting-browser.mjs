// Build first. Test-only server, synthetic captions, no microphone or external meeting.
import assert from 'node:assert/strict'
import {withTestWorkbench} from './meeting-server.mjs'

await withTestWorkbench(async({p,root,btn,settled})=>{
  const writes=[]
  p.on('request',request=>{
    if(request.method()!=='POST')return
    const path=new URL(request.url()).pathname
    // The shell can initialize a local chat engine with an empty payload.
    if(path==='/v1/chat/start'&&request.postData()==='{}')return
    writes.push(path)
  })
  const speak=async text=>{
    const input=p.getByLabel('给管家发消息')
    await input.fill(text)
    await input.press('Enter')
  }
  const stay=async()=>{
    assert.equal(p.url(),root+'/#/home')
    assert(await p.locator('.hm-panel').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  }
  await p.goto(root+'/#/home')
  await speak('整理会议纪要：林岚：我明天下午三点核查合同。')
  await btn('核对并跟进').waitFor()
  await stay()
  assert.deepEqual(writes,[])
  await btn('核对并跟进').click()
  assert(await btn('预览跟进计划').isDisabled())
  await p.getByLabel(/我有权将本条原话/).check()
  await btn('预览跟进计划').click()
  await btn('确认开始跟进').waitFor()
  assert.deepEqual(writes,['/v1/meetings/followup'])
  await btn('确认开始跟进').click()
  const job=await settled(j=>j.goal.includes('合同'))
  assert.equal(job.everyMinutes,60)
  assert.equal(job.urls.length,0)
  assert(!job.query)
  await btn('暂停跟进').waitFor()
  await p.keyboard.press('Escape')
  await p.getByRole('link',{name:'查看已有职责'}).click()
  await btn('暂停跟进').waitFor()
  await stay()
  await p.keyboard.press('Escape')
  console.log('✓ 对话里提炼、核对、登记和回看私人职责，确认前不创建任务')

  await p.setViewportSize({width:320,height:760})
  await btn('关闭此操作').click()
  await speak('参加会议')
  await btn('开始记录').waitFor()
  assert(await btn('开始记录').isEnabled())
  const minutes=p.getByLabel('会议纪要',{exact:true})
  assert.equal(await minutes.count(),0)
  await p.getByRole('button',{name:/其他记录 · 1/}).click()
  await minutes.waitFor()
  await btn('收起其他记录').click()
  await minutes.waitFor({state:'hidden'})
  await stay()
  await p.getByText('其他参会方式',{exact:true}).click()
  await p.getByRole('button',{name:/只用字幕/}).click()
  await btn('开始记录').click()
  await p.getByLabel('追加字幕').fill('小明：我明天核查测试机。')
  await btn('送入本场').click()
  await p.getByText(/已处理这段字幕/).waitFor()
  await btn('结束并生成纪要').click()
  const latest=minutes.filter({hasText:'测试机'})
  await latest.waitFor()
  assert.doesNotMatch(await latest.innerText(),/核查合同/)
  await stay()
  assert(!writes.some(path=>path.startsWith('/v1/chat/')))
  console.log('✓ 窄屏确认权限后字幕入会，原地生成本场纪要，不混入其他会议原文')
})
