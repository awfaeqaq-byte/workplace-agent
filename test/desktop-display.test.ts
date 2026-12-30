import assert from 'node:assert/strict'
import dns from 'node:dns/promises'
import {mkdtemp,rm} from 'node:fs/promises'
import {syncBuiltinESMExports} from 'node:module'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test,{type TestContext} from 'node:test'
import {setTimeout as wait} from 'node:timers/promises'
import {chromium,type BrowserContext,type Page} from 'playwright'
import {LocalDesktopBrowser} from '../server/desktop/browser.ts'
import {displaySize,type BrowserFrame} from '../server/desktop/display.ts'
import type {DesktopInput} from '../shared/desktop.ts'

const local={timeout:35000,skip:!['linux','darwin'].includes(process.platform)}
const site='https://screen.example.org'
async function setup(t:TestContext){
  const dir=await mkdtemp(join(tmpdir(),'nexus-display-'))
  const browser=new LocalDesktopBrowser(dir,true)
  const launch=chromium.launchPersistentContext.bind(chromium)
  let context!:BrowserContext
  // No real DNS, network, host window or existing profile in this suite.
  const lookup=t.mock.method(dns,'lookup',async()=>[{address:'127.0.0.1',family:4}])
  syncBuiltinESMExports()
  t.after(async()=>{
    await browser.close()
    lookup.mock.restore()
    syncBuiltinESMExports()
    await rm(dir,{recursive:true,force:true})
  })
  t.mock.method(chromium,'launchPersistentContext',async(...args:Parameters<typeof launch>)=>{
    assert.equal(args[1]?.headless,true)
    context=await launch(...args)
    await context.route('**/*',route=>route.fulfill({contentType:'text/html; charset=utf-8',body:`
      <!doctype html><style>body{margin:0;height:250vh;background:red}
      input{position:fixed;top:0;left:0;width:200px;height:100px}</style>
      <input type="password" oninput="document.body.style.background='blue'">
    `}))
    return context
  })
  assert.equal(await browser.frame(),undefined)
  await browser.open(site+'/login')
  return {browser,context,page:context.pages()[0]}
}

async function sample(browser:LocalDesktopBrowser,accept:(frame:BrowserFrame)=>boolean|Promise<boolean>=f=>f.seq>0){
  for(let i=0;i<40;i++){
    const frame=await browser.frame()
    if(frame&&await accept(frame))return frame
    await wait(60)
  }
  throw Error('未收到预期的画面')
}

async function pixel(page:Page,frame:BrowserFrame){
  return page.evaluate(async src=>{
    const image=new Image()
    image.src=src
    await image.decode()
    const canvas=document.createElement('canvas')
    const ctx=canvas.getContext('2d')!
    ctx.drawImage(image,-600,-300)
    const [red,,blue]=ctx.getImageData(0,0,1,1).data
    return {width:image.naturalWidth,height:image.naturalHeight,color:red>blue?'red':'blue'}
  },'data:image/jpeg;base64,'+frame.jpeg.toString('base64'))
}

test('云电脑画面 · 私有窗口实时出图，用户可直接操作，登录页仍不可摘录',local,async t=>{
  const {browser,page}=await setup(t)
  const a=await sample(browser)
  assert.equal(a.host,'screen.example.org')
  assert.deepEqual(await pixel(page,a),{...displaySize,color:'red'})
  assert.equal((await browser.frame())?.view,a.view)
  await assert.rejects(browser.read())
  await browser.input(a.view,{kind:'click',x:.06,y:.05})
  await browser.input(a.view,{kind:'text',text:'输入测试'})
  await browser.input(a.view,{kind:'key',key:'Backspace'})
  assert.equal(await page.locator('input').inputValue(),'输入测')
  const b=await sample(browser,async f=>f.seq>a.seq&&f.view===a.view&&(await pixel(page,f)).color==='blue')
  assert.deepEqual(await pixel(page,b),{...displaySize,color:'blue'})
  await browser.input(a.view,{kind:'wheel',x:.4,y:.55,deltaX:0,deltaY:180})
  await page.waitForFunction(()=>scrollY>0,{},{timeout:3000})
  for(const input of [{kind:'key',key:'Control+c'},{kind:'key',key:'F12'},{kind:'text',text:'\n'},
    {kind:'click',x:2,y:0},{kind:'move',x:NaN,y:0},{kind:'wheel',x:0,y:0,deltaX:Infinity,deltaY:0}] as DesktopInput[])
    await assert.rejects(browser.input(a.view,input))
  await assert.rejects(browser.read())
  await browser.close()
  assert.equal(await browser.frame(),undefined)
  await assert.rejects(browser.input(a.view,{kind:'key',key:'Space'}))
})

test('云电脑画面 · 手动拖动传递本人轨迹，页面改变后不接受旧轨迹',local,async t=>{
  const {browser,page}=await setup(t)
  const {view}=await sample(browser)
  await page.evaluate(`window.events=[];for(const type of ['mousedown','mousemove','mouseup'])addEventListener(type,e=>events.push([type,e.clientX,e.clientY,e.buttons]))`)
  const points=[{x:.25,y:.25},{x:.5,y:.5},{x:.75,y:.25}]
  await browser.input(view,{kind:'drag',points})
  assert.deepEqual(await page.evaluate('events.slice(-4)'),[
    ['mousedown',300,190,1],['mousemove',600,380,1],['mousemove',900,190,1],['mouseup',900,190,0]])
  await page.reload()
  await assert.rejects(browser.input(view,{kind:'drag',points}))
})

test('云电脑画面 · 切换网页和标签后不沿用旧画面、输入或网址中的私有参数',local,async t=>{
  const {browser,context,page}=await setup(t)
  const a=await sample(browser)
  const text={kind:'text',text:'不会送达'} as const
  await browser.open(site+'/next',{reuse:true})
  assert.equal(context.pages().length,1)
  await assert.rejects(browser.input(a.view,text))
  const b=await sample(browser)
  assert.notEqual(b.view,a.view)
  await browser.input(b.view,{kind:'history',action:'back'})
  assert.equal(page.url(),site+'/login')
  const c=await sample(browser)
  assert.notEqual(c.view,b.view)
  await browser.input(c.view,{kind:'history',action:'reload'})
  await assert.rejects(browser.input(c.view,text))
  await page.goto(site+'/login?ticket=fixture')
  const d=await sample(browser)
  assert.equal(d.host,'screen.example.org')
  assert.deepEqual(Object.keys(d).sort(),['host','jpeg','seq','view'])
  await browser.open('https://other.example.org/')
  const e=await sample(browser)
  assert.equal(e.host,'other.example.org')
  await page.bringToFront()
  await assert.rejects(browser.input(e.view,text))
  assert.equal((await sample(browser)).host,'screen.example.org')
  await page.goto('data:text/html,test')
  assert.equal(await browser.frame(),undefined)
})

test('云电脑画面 · 持续更新、合并并发读取，收起后释放并使旧输入失效',local,async t=>{
  const {browser,page}=await setup(t)
  await browser.open('',{reuse:true})
  assert.equal((await sample(browser)).host,'')
  await browser.open(site,{reuse:true})
  await page.evaluate(()=>{
    let tick=0
    setInterval(()=>{document.body.style.backgroundColor='hsl('+(++tick*17)%360+' 80% 50%)'},40)
  })
  const [a,b]=await Promise.all([browser.frame(),browser.frame()])
  assert.ok(a&&a===b)
  const changes=new Set<number>()
  for(let n=0;n<10;n++){
    await wait(100)
    const frame=await browser.frame()
    assert.equal(frame?.view,a.view)
    if(frame)changes.add(frame.seq)
  }
  assert.ok(changes.size>=3)
  await wait(3200)
  await assert.rejects(browser.input(a.view,{kind:'click',x:.3,y:.7}))
  assert.notEqual((await sample(browser)).view,a.view)
})

test('云电脑画面 · 切站后首个调用不会复用尚未结束的旧投屏请求',local,async t=>{
  const {browser,context}=await setup(t)
  const started=Promise.withResolvers<void>(),release=Promise.withResolvers<void>()
  const create=context.newCDPSession.bind(context)
  let delayed=false
  t.mock.method(context,'newCDPSession',async(target:Page)=>{
    const session=await create(target)
    const send=session.send.bind(session)
    t.mock.method(session,'send',async(...args:Parameters<typeof send>)=>{
      if(!delayed&&args[0]==='Page.startScreencast'){
        delayed=true
        started.resolve()
        await release.promise
      }
      return send(...args)
    })
    return session
  })
  const old=browser.frame()
  await started.promise
  try{
    await browser.open('https://other.example.org/',{reuse:true,agent:true,signal:AbortSignal.timeout(5000)})
    const first=browser.frame(),second=browser.frame()
    release.resolve()
    assert.equal(await old,undefined)
    const next=await first
    assert.equal(next?.host,'other.example.org')
    assert.equal(next,await second)
    assert.ok(browser.hasFrame(next.view))
  }finally{release.resolve()}
})

test('云电脑画面 · Chromium 缺少投屏接口时按需获取同一标签视口',local,async t=>{
  const {browser,context,page}=await setup(t)
  const create=context.newCDPSession.bind(context)
  t.mock.method(context,'newCDPSession',async(target:Page)=>{
    const session=await create(target)
    const send=session.send.bind(session)
    t.mock.method(session,'send',async(...args:Parameters<typeof send>)=>{
      if(args[0]==='Page.startScreencast')throw Error('unavailable')
      return send(...args)
    })
    return session
  })
  const a=await sample(browser)
  assert.equal((await pixel(page,a)).color,'red')
  await page.evaluate(()=>{document.body.style.backgroundColor='blue'})
  const b=await sample(browser,frame=>frame.seq>a.seq)
  assert.equal((await pixel(page,b)).color,'blue')
})
