import assert from 'node:assert/strict'
import {withTestWorkbench} from './meeting-server.mjs'

// Legacy service: the browse request owns the verification handoff.
// Offline sites and offline Codex decisions, real Chrome on both sides.
if(process.platform==='darwin')await withTestWorkbench(async({p,pairHome,root})=>{
  const editor=p.getByLabel('给管家发消息',{exact:true})
  const endpoint=root+'/v1/chat/desktop'
  const action=(r,op)=>r.url()===endpoint&&r.request().postDataJSON().op===op
  const history=[]
  p.on('request',req=>{
    if(req.url()===endpoint)history.push(req.postDataJSON())
    if(req.url()===root+'/v1/chat/send')history.push({op:'wrong-workspace'})
  })
  await pairHome()
  const goal='在抖音搜教培，浏览两条结果，比较价格'
  await editor.fill(goal)
  await p.locator('.nx-editor .hm-intent').filter({hasText:'内浏览'}).waitFor()
  assert.equal(history.some(x=>x.op==='browse'),false)
  const response=p.waitForResponse(r=>action(r,'browse'),{timeout:30000})
  response.catch(()=>{})
  await editor.press('Enter')
  const resume=p.getByRole('button',{name:'我已完成，继续'})
  await Promise.race([resume.waitFor(),response.then(async r=>assert.fail('任务提前结束 '+await r.text()))])
  const canvas=p.locator('canvas[aria-label="浏览器实时画面"]')
  await canvas.waitFor()
  await p.getByRole('region',{name:'网页任务'}).getByText('已暂停，请在云电脑里完成验证',{exact:true}).waitFor()
  await p.getByRole('timer',{name:'剩余验证时间'}).waitFor()
  const progress=resume.locator('..')
  assert.ok(await progress.evaluate(node=>node.scrollWidth<=node.clientWidth+1))
  if(process.env.NEXUS_BROWSE_SCREENSHOTS)await p.screenshot({path:process.env.NEXUS_BROWSE_SCREENSHOTS+'/handoff.png'})
  const original=p.viewportSize()
  await p.setViewportSize({width:390,height:844})
  await resume.click({trial:true,timeout:3000})
  assert.ok(await progress.evaluate(node=>node.scrollWidth<=node.clientWidth+1))
  const stop=p.getByRole('button',{name:'停止协助',exact:true})
  assert.ok(Math.abs((await stop.boundingBox()).y-(await resume.boundingBox()).y)<2,'窄屏操作应在同一行')
  assert.ok((await canvas.boundingBox()).height>70,'窄屏下保留可操作的网页区域')
  if(await p.evaluate(()=>document.fullscreenEnabled)){
    const enter=p.getByRole('button',{name:'全屏查看网页'})
    await enter.click({timeout:3000})
    await p.getByRole('button',{name:'退出全屏'}).click({timeout:3000})
    await resume.click({trial:true,timeout:3000})
  }
  if(process.env.NEXUS_BROWSE_SCREENSHOTS)await p.screenshot({path:process.env.NEXUS_BROWSE_SCREENSHOTS+'/compact.png'})
  await p.setViewportSize(original)
  const [blocked]=await Promise.all([p.waitForResponse(r=>action(r,'resume')),resume.click()])
  assert.equal(blocked.status(),409)
  const [manual]=await Promise.all([
    p.waitForResponse(r=>action(r,'input')&&r.request().postDataJSON().input.kind==='click'),
    canvas.click()
  ])
  assert.equal(manual.status(),204)
  const [continued]=await Promise.all([p.waitForResponse(r=>action(r,'resume')),resume.click()])
  assert.equal(continued.status(),204)
  await resume.waitFor({state:'hidden'})
  const done=await response
  const result=await done.json()
  assert.equal(done.status(),200,JSON.stringify(result))
  assert.equal(result.task.state,'done',JSON.stringify(result))
  assert.equal(result.task.kind,'browse')
  assert.equal(result.task.step,'summarized')
  assert.match(result.reply,/120 元.*95 元.*25 元/)
  await p.getByRole('region',{name:'当前对话记录'}).getByText(/120 元.*95 元.*25 元/).waitFor()
  if(process.env.NEXUS_BROWSE_SCREENSHOTS)await p.screenshot({path:process.env.NEXUS_BROWSE_SCREENSHOTS+'/result.png'})
  assert.equal(history.filter(x=>x.op==='browse').length,1)
  assert.equal(history.filter(x=>x.op==='wrong-workspace').length,0)
  assert.equal(history.filter(x=>x.op==='resume').every(x=>x.id===result.task.id),true)
  assert.doesNotMatch(JSON.stringify(result),/INPUT_ONLY|HIDDEN_TEXT|data:image|fixture-private-query|不要发给模型/)
  console.log('通过 · 云电脑在聊天中搜教培，人工验证后继续，返回重排的列表，核对两笔价格')
},{codex:true,desktopFixture:true,legacyDesktop:true})
