// Isolated, synthetic text only. No media devices, models, or external rooms.
import assert from 'node:assert/strict'
import {withTestWorkbench} from './meeting-server.mjs'

for(const key of Object.keys(process.env))if(key.startsWith('NEXUS_')&&key!=='NEXUS_UI_DIR')delete process.env[key]
const teams=['\uFEFFWEBVTT','Kind: captions','Language: zh-CN','',
  'NOTE internal export','测试员：我明天下午一点前核对采购合同。','',
  'STYLE','::cue { color: yellow }','',
  'REGION','id:字幕区','width:80%','',
  '93c21d43-ccaf-1234-9066-2634c286e635/1-0',
  '00:00:03.120 --> 00:00:06.500 align:start position:0%',
  '<v 许宁>我明天下午','三点前核对库存。</v>','',
  '2026-12-31 12:00','00:00:05.000 --> 00:00:06.600','<v 许宁>我明天下午三点前核对库存。</v>','',
  '00:00:07.000 --> 00:00:12.000',
  '<v 林岚>我明天上午九点前核对合同。</v> <v 张明>我来整理报告。</v>'].join('\r\n')
const zoom=['1','00:00:01,200 --> 00:00:04,000','林岚：我明天下午','三点前核对库存。','',
  '3','00:00:04,500 --> 00:00:06,900','我来准备清单。','',
  '4','00:00:07,000 --> 00:00:09,000','许宁：我明天下午三点核对合同。','',
  '5','00:00:08,000 --> 00:00:11,000','许宁：我明天下午四点核对合同。'].join('\n')

await withTestWorkbench(async({root,p,api,btn,clip})=>{
  const posts=[]
  await p.addInitScript(()=>{
    Object.defineProperty(navigator,'mediaDevices',{value:undefined})
    for(const k of ['SpeechRecognition','webkitSpeechRecognition'])Object.defineProperty(window,k,{value:undefined})
  })
  p.on('request',r=>{if(r.method()!=='GET')posts.push(r.url())})
  await p.goto(root+'/#/meeting-desk')
  const original=p.getByRole('textbox',{name:'会议原文',exact:true})
  const dialog=p.getByRole('dialog',{name:'核对字幕'})
  const picker=p.getByLabel('选择字幕或会议文本',{exact:true})
  const select=async(name,content)=>picker.setInputFiles({name,mimeType:'text/plain',buffer:Buffer.from(content)})
  const preview=async(name,content)=>{
    const before=await original.inputValue()
    await select(name,content)
    await dialog.waitFor()
    assert.equal(await original.inputValue(),before)
    return dialog.innerText()
  }
  const dismiss=async()=>{
    await p.keyboard.press('Escape')
    await dialog.waitFor({state:'hidden'})
  }
  await p.locator('.meet-date input').fill('2030-01-10')
  await original.fill('会前确认。')
  const text=await preview('Teams.vtt',teams)
  assert.match(text,/已识别 3 个时间段/)
  assert.match(text,/整理为 3 行/)
  assert.match(text,/略去 1 条同名重复发言/)
  assert.match(text,/2030-01-10/)
  const normalized=['[00:00:03] 许宁：我明天下午三点前核对库存。','[00:00:07] 林岚：我明天上午九点前核对合同。','[00:00:07] 张明：我来整理报告。']
  assert.equal(await dialog.getByRole('textbox').inputValue(),normalized.join('\n'))
  await clip('meeting-subtitles-preview',dialog)
  await p.setViewportSize({width:360,height:740})
  await clip('meeting-subtitles-mobile',dialog)
  await dismiss()
  assert.equal(await original.inputValue(),'会前确认。')
  await preview('Teams.vtt',teams)
  await btn('确认追加字幕').click()
  const expected=['会前确认。',...normalized].join('\n')
  assert.equal(await original.inputValue(),expected)
  await p.setViewportSize({width:1350,height:1000})
  await btn('生成会议纪要').click()
  const actions=p.locator('.mm-group[data-kind=action] .mm-item')
  await actions.first().waitFor()
  assert.equal(await actions.count(),3)
  assert.doesNotMatch(await p.locator('.mm').innerText(),/测试员|93c21d43|yellow|字幕区|2026-12-31/)
  await actions.first().getByRole('button',{name:'第 2 行'}).click()
  await actions.first().getByRole('button',{name:'查看原文位置'}).click()
  assert.equal(await original.evaluate(n=>n.value.slice(n.selectionStart,n.selectionEnd)),normalized[0])
  await clip('meeting-subtitles-actions',p.locator('.mm'))
  const card=p.locator('.meet-card').filter({hasText:'核对库存'})
  assert.match(await card.locator('.meet-meta').innerText(),/许宁[\s\S]*2030-01-11 15:00/)
  await card.locator('.meet-evidence summary').click()
  await btn('定位第 2 行原文').click()
  assert.equal(await original.evaluate(n=>n.value.slice(n.selectionStart,n.selectionEnd)),normalized[0])
  await card.getByRole('button',{name:'核对并跟进'}).click()
  const edit=p.getByRole('dialog',{name:'核对跟进内容'})
  assert.equal(await edit.getByLabel('责任人').inputValue(),'许宁')
  assert.equal(await edit.locator('input[type=datetime-local]').inputValue(),'2030-01-11T15:00')
  assert.ok(await btn('继续到职责草稿').isDisabled())
  await clip('meeting-subtitles-followup',edit)
  await p.keyboard.press('Escape')
  await edit.waitFor({state:'hidden'})
  for(const [name,content,warning] of [
    ['Teams.vtt',teams,/已在原文中/],
    ['correction.vtt',teams.replaceAll('三点前','四点前'),/同一时间.*不同/],
    ['bad.srt',zoom.replace('00:00:11','00:00:03'),/未导入任何片段/],
    ['large.srt','1\n00:00:00,100 --> 00:00:08,900\n许宁：'+'字'.repeat(30001),/超过 30,000/]
  ]){
    assert.match(await preview(name,content),warning)
    assert.equal(await btn('确认追加字幕').count(),0)
    await btn('返回原文').click()
    assert.equal(await original.inputValue(),expected)
  }
  const suffix=teams+'\n\n00:00:12.000 --> 00:00:13.000\n<v 许宁>补充一点。</v>'
  assert.match(await preview('resumed.vtt',suffix),/3 行已在原文中.*仅追加 1 行/)
  assert.equal(await dialog.getByRole('textbox').inputValue(),'[00:00:12] 许宁：补充一点。')
  await btn('确认追加字幕').click()
  assert.equal(await original.inputValue(),expected+'\n[00:00:12] 许宁：补充一点。')
  await original.fill(expected)
  for(const [content,warning] of [[Buffer.from([0xff,0xff]),/UTF-8/],['A'.repeat(512*1024+1),/512 KB/]]){
    await select('wrong.vtt',content)
    // “UTF-8” is also in the permanent format hint. Wait for the actual
    // async import failure before selecting the next file.
    await p.getByRole('alert').filter({hasText:warning}).waitFor()
    assert.equal(await original.inputValue(),expected)
  }
  await original.fill('')
  await original.fill(zoom.replace('00:00:11','00:00:03'))
  await p.getByText(/粘贴的字幕.*异常/).waitFor()
  assert.equal(await p.locator('.meet-card').count(),0)
  await original.fill('')
  const notice=await preview('Zoom.srt',zoom)
  assert.match(notice,/编号不连续/)
  assert.match(notice,/同名发言的时间重叠/)
  assert.match(notice,/1 行没有发言人/)
  await clip('meeting-subtitles-uncertain',dialog)
  await btn('确认追加字幕').click()
  assert.match(await original.inputValue(),/发言人待核（许宁）/)
  if(await btn('生成会议纪要').isVisible())await btn('生成会议纪要').click()
  await actions.first().waitFor()
  assert.equal(await actions.count(),1)
  assert.match(await actions.first().innerText(),/核对库存/)
  assert.equal((await api('live')).jobs.length,0)
  assert.deepEqual(posts,[])
  console.log('PASS synthetic VTT / SRT preview, attribution, action deadlines, evidence, cancellation, duplicates, damaged / oversized input, no writes')
})
