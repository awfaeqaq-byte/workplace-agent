import assert from 'node:assert/strict'
import {mkdtempDisposable} from 'node:fs/promises'
import {createServer} from 'node:http'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import jpeg from 'jpeg-js'
import {chromium,type Page} from 'playwright'
import {LocalDesktopBrowser} from '../server/desktop/browser.ts'
import {browseDesktop} from '../server/desktop/browse.ts'
import {visionConfig} from '../server/desktop/vision.ts'

test('视觉定位 · 默认关闭，配置只接受本机端口和模型标识',()=>{
  assert.equal(visionConfig({}),undefined)
  for(const port of ['http://elsewhere.com','/api','0','65536','9000@elsewhere.com'])
    assert.equal(visionConfig({NEXUS_DESKTOP_VISION_PORT:port,NEXUS_DESKTOP_VISION_MODEL:'test'}),undefined)
  assert.equal(visionConfig({NEXUS_DESKTOP_VISION_PORT:'5555',NEXUS_DESKTOP_VISION_MODEL:'http://elsewhere.com'}),undefined)
})

test('视觉定位 · 真正的 Midscene 协议、遮罩、命中复核、取消与重定向限制', {timeout:35000},async t=>{
  await using profile=await mkdtempDisposable(join(tmpdir(),'nx-visual-'))
  const browser=new LocalDesktopBrowser(profile.path,true)
  const launch=chromium.launchPersistentContext.bind(chromium)
  let page:Page
  const visited:string[]=[]
  t.mock.method(chromium,'launchPersistentContext',async(...args:Parameters<typeof launch>)=>{
    const context=await launch(...args)
    page=context.pages()[0]
    await context.route('**/*',route=>{
      if(!route.request().isNavigationRequest())return route.abort()
      const path=new URL(route.request().url()).pathname
      visited.push(path)
      return route.fulfill({contentType:'text/html;charset=utf-8',body:path==='/'?
        '<style>body{background:#000}a{position:absolute;top:300px;left:500px;width:200px;height:160px;background:#00f;color:white}</style>'+
        '<title>图片选课</title><p>无关区域</p><input value="INPUT_ONLY"><a href="/blue">蓝色课程</a>':
        '<title>蓝色课程</title><h1>蓝色课程详情</h1>共有三节课。'})
    })
    return context
  })
  let mode='ok',requests=0
  const server=createServer(async(req,res)=>{
    requests++
    assert.equal(req.url,'/v1/chat/completions')
    assert.equal(req.headers.authorization,undefined)
    let body=''
    for await(const chunk of req)body+=chunk
    assert.doesNotMatch(body,/INPUT_ONLY|无关区域|example\.org/)
    const payload=JSON.parse(body)
    assert.equal(payload.model,'fixture-vision')
    const image=payload.messages.flatMap((m:{content:unknown})=>m.content).find((p:{type:string})=>p.type==='image_url')
    const decoded=jpeg.decode(Buffer.from(image.image_url.url.split(',')[1],'base64'))
    const rgb=(x:number,y:number)=>[...decoded.data.subarray((y*decoded.width+x)*4,(y*decoded.width+x)*4+3)]
    assert.ok(rgb(40,40).every(v=>v>240),'链接外的黑色背景应被遮成白色')
    assert.ok(rgb(600,380)[2]>220&&rgb(600,380)[0]<60,'可操作链接保留原色')
    if(mode==='redirect'){res.writeHead(307,{location:'/must-not-follow'});res.end();return}
    if(mode==='abort'){cancel.abort();res.end();return}
    if(mode==='replace')await page.evaluate(()=>document.querySelector('a')!.href='/wrong')
    if(mode==='gate')await page.evaluate(()=>document.body.insertAdjacentHTML('beforeend','<div role="dialog">请完成安全验证</div>'))
    const box=mode==='miss'?[10,10,30,30]:[450,450,550,550]
    res.setHeader('content-type','application/json')
    res.end(JSON.stringify({choices:[{index:0,message:{role:'assistant',content:JSON.stringify({bbox_2d:box})},finish_reason:'stop'}]}))
  })
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
  const address=server.address()
  assert.ok(address&&typeof address==='object')
  const priorPort=process.env.NEXUS_DESKTOP_VISION_PORT,priorModel=process.env.NEXUS_DESKTOP_VISION_MODEL
  process.env.NEXUS_DESKTOP_VISION_PORT=String(address.port)
  process.env.NEXUS_DESKTOP_VISION_MODEL='fixture-vision'
  const cancel=new AbortController()
  try{
    const run=async(signal=AbortSignal.timeout(9000))=>{
      await browser.open('https://course.example.org/',{reuse:true,signal})
      const frame=await browser.frame()
      assert.ok(frame)
      return browseDesktop(browser,{op:'browse',view:frame.view,goal:'按画面打开蓝色课程链接'},signal,
        async()=>{},async()=>{},async()=>undefined,async()=>assert.fail('视觉选链不调用文本模型'))
    }
    for(mode of ['miss','replace','gate','redirect']){
      await assert.rejects(run())
      assert.equal(visited.at(-1),'/')
    }
    mode='abort'
    await assert.rejects(run(cancel.signal),{name:'AbortError'})
    assert.equal(visited.at(-1),'/')
    mode='ok'
    const result=await run()
    assert.equal(result.complete,true)
    assert.match(result.reply,/蓝色课程/)
    assert.equal(visited.filter(path=>path!=='/').join(''),'/blue')
    assert.equal(requests,6)
  }finally{
    if(priorPort)process.env.NEXUS_DESKTOP_VISION_PORT=priorPort
    else delete process.env.NEXUS_DESKTOP_VISION_PORT
    if(priorModel)process.env.NEXUS_DESKTOP_VISION_MODEL=priorModel
    else delete process.env.NEXUS_DESKTOP_VISION_MODEL
    await browser.close()
    server.closeAllConnections()
    server.close()
  }
})
