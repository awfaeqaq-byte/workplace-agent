// Real desktop panel, synthetic JPEG frames. No service, user profile or model.
import assert from 'node:assert/strict'
import {resolve} from 'node:path'
import {mkdtempDisposable} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {chromium} from 'playwright'
import {build} from 'vite'

await using scratch=await mkdtempDisposable(resolve(tmpdir(),'nexus-screen-'))
const entry=resolve('src/screenui-fixture.tsx')
const result=await build({configFile:false,publicDir:false,logLevel:'silent',
  define:{'process.env.NODE_ENV':JSON.stringify('production')},
  plugins:[{name:'isolated-desktop',resolveId:id=>id===entry?id:null,load:id=>id===entry?`
    import {createRoot} from 'react-dom/client'
    import {LocalDesktop} from './LocalDesktop.tsx'
    import {bindWorkspace} from './workspace-intent.ts'
    import './base.css'
    bindWorkspace('test','isolated')
    const noop=()=>{}
    createRoot(document.getElementById('root')).render(
      <LocalDesktop request={{id:'one',action:'browser'}} owner="测试" revision={9} shown
        onView={view=>window.liveView=view} compose={noop} close={noop} report={noop} onFeed={noop}/>)
  `:null}],
  build:{lib:{entry,name:'DesktopFixture',formats:['iife']},write:false,outDir:scratch.path}})
const assets=(Array.isArray(result)?result[0]:result).output
const browser=await chromium.launch({channel:'chrome'}).catch(()=>chromium.launch())
try{
  const page=await browser.newPage({offline:true,serviceWorkers:'block',hasTouch:true,viewport:{width:670,height:760}})
  page.setDefaultTimeout(5000)
  const errors=[],inputs=[]
  page.on('pageerror',e=>errors.push(e.message))
  const jpeg=Buffer.from(await page.evaluate(()=>{
    const canvas=document.createElement('canvas')
    canvas.width=1200;canvas.height=760
    return canvas.toDataURL('image/jpeg').split(',')[1]
  }),'base64')
  const root='https://nexus.invalid/',view=crypto.randomUUID()
  let conflict=false,release,holdInput,task,holdProgress,holdCancel
  const handoff={token:crypto.randomUUID(),expiresAt:0}
  const cancelled=[]
  const frame=()=>page.waitForRequest(r=>r.url()===root+'v1/chat/desktop'&&r.postDataJSON().op==='frame')
  await page.route('**/*',async route=>{
    const request=route.request(),url=request.url()
    if(url===root)return route.fulfill({contentType:'text/html',body:'<!doctype html><meta charset="utf-8"><div style="display:flex;height:62vh" id="root"></div><textarea aria-label="草稿"></textarea>'})
    if(url!==root+'v1/chat/desktop'){errors.push(url);return route.abort()}
    const body=request.postDataJSON()
    if(request.headers()['x-session-revision']!=='9'||request.headers()['x-workspace-scope']!=='isolated')errors.push('session')
    if(body.op==='state')return route.fulfill({json:{screenSupported:true,connected:true,available:true,files:[],task}})
    if(body.op==='task'){
      if(holdProgress)await holdProgress.promise
      return route.fulfill({json:{task,handoff}})
    }
    if(body.op==='cancel'){
      cancelled.push(body.id)
      await holdCancel.promise
      task={...task,state:'stopped'}
      return route.fulfill({json:{task}})
    }
    if(body.op==='input'){
      inputs.push(body.input)
      if(body.view!==view)errors.push('view')
      if(holdInput)await holdInput.promise
      return route.fulfill({status:conflict?409:204})
    }
    if(body.op!=='frame'){errors.push(body.op);return route.abort()}
    if(body.view===view)return route.fulfill({status:204})
    if(release)await release.promise
    return route.fulfill({contentType:'image/jpeg',body:jpeg,headers:{
      'x-desktop-view':view,'x-desktop-seq':'1','x-desktop-host':'example.org'}})
  })
  await page.goto(root)
  await page.addStyleTag({content:assets.find(f=>f.type==='asset'&&f.fileName.endsWith('.css')).source})
  await page.addScriptTag({content:assets.find(f=>f.type==='chunk').code})
  const canvas=page.getByLabel('浏览器实时画面')
  const button=name=>page.getByRole('button',{name,exact:true})
  const draft=page.getByLabel('草稿')
  await draft.fill('主对话草稿')
  await canvas.waitFor()
  await page.waitForFunction(view=>window.liveView===view,view)
  // One synchronous interaction burst. The wheel must precede Enter even
  // when both arrive inside one scroll aggregation interval.
  const sent=page.waitForRequest(r=>r.postDataJSON().input?.kind==='key')
  await canvas.evaluate(el=>{
    el.focus()
    const box=el.getBoundingClientRect()
    el.dispatchEvent(new WheelEvent('wheel',{clientX:box.x+10,clientY:box.y+10,deltaY:100,cancelable:true}))
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter'}))
  })
  await sent
  await frame()
  assert.deepEqual(inputs.map(i=>i.kind),['wheel','key'])

  // While the reply is in flight a second keystroke must stay local. A
  // rejection invalidates the view until a full JPEG arrives, even for the same page.
  conflict=true
  holdInput=Promise.withResolvers()
  release=Promise.withResolvers()
  const click=page.waitForRequest(r=>r.postDataJSON().input?.kind==='click')
  await canvas.click()
  await click
  await page.keyboard.press('a')
  holdInput.resolve()
  await page.waitForFunction(()=>window.liveView==='')
  assert.ok(await button('后退').isDisabled())
  assert.ok(await page.getByLabel('向专属浏览器输入').isDisabled())
  await page.getByText(/正在重新同步画面/).waitFor()
  conflict=false
  release.resolve()
  await page.waitForFunction(view=>window.liveView===view,view)
  await page.getByText(/操作未确认/).waitFor()
  assert.equal(inputs.at(-1).kind,'click')

  await page.setViewportSize({width:360,height:660})
  await button('按原尺寸查看网页').click()
  assert.equal((await canvas.boundingBox()).width,1200)
  const viewport=page.locator('.ld-screen')
  const box=await viewport.boundingBox()
  assert.ok(box.width<=360&&box.height>80)
  await page.mouse.move(box.x+90,box.y+70)
  await page.mouse.wheel(310,120)
  await page.waitForFunction(()=>document.querySelector('.ld-screen').scrollLeft>0)
  const next=page.waitForRequest(r=>r.postDataJSON().input?.kind==='click')
  await page.touchscreen.tap(box.x+90,box.y+70)
  const {input}=(await next).postDataJSON()
  const rect=await canvas.boundingBox()
  assert.ok(Math.abs(input.x-(box.x+90-rect.x)/1200)<.003)
  assert.ok(Math.abs(input.y-(box.y+70-rect.y)/760)<.003)
  await button('适应窗口').click()
  assert.ok((await canvas.boundingBox()).width<=360)
  await button('暂停实时画面').click()
  await canvas.waitFor({state:'hidden'})
  await draft.press('End')
  await draft.press('b')
  assert.equal(await draft.inputValue(),'主对话草稿b')
  assert.deepEqual(inputs.filter(i=>i.kind!=='move').map(i=>i.kind),['wheel','key','click','click'])

  // Recovered verification. The deadline still runs if the server's next
  // progress response is slow. Clicking stop must not allow a second cancel.
  task={id:crypto.randomUUID(),state:'running',kind:'browse',step:'awaiting_verification',updatedAt:Date.now()}
  handoff.expiresAt=Date.now()+120000
  await button('刷新云电脑状态').click()
  const resume=button('我已完成，继续')
  await resume.waitFor()
  await canvas.waitFor()
  holdProgress=Promise.withResolvers()
  holdInput=Promise.withResolvers()
  await canvas.tap()
  await page.getByText('操作中',{exact:true}).waitFor()
  assert.ok(await resume.isDisabled())
  holdInput.resolve()
  await resume.click({trial:true})
  await button('暂停实时画面').click()
  assert.ok(await resume.isDisabled())
  await button('恢复实时画面').click()
  await page.clock.setFixedTime(new Date(handoff.expiresAt+1))
  await page.getByRole('timer',{name:'剩余验证时间'}).filter({hasText:'剩余 0 秒'}).waitFor({timeout:3000})
  assert.ok(await resume.isDisabled())
  holdCancel=Promise.withResolvers()
  await button('停止协助').click()
  const stopping=button('正在停止')
  await stopping.waitFor()
  assert.ok(await stopping.isDisabled())
  holdCancel.resolve()
  await stopping.waitFor({state:'hidden'})
  holdProgress.resolve()
  assert.deepEqual(cancelled,[task.id])
  assert.deepEqual(errors,[])
  console.log('PASS 云电脑输入顺序、拒绝后清空旧输入、原尺寸平移与点击、草稿隔离、交还与停止')
}finally{await browser.close()}
