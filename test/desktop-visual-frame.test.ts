import assert from 'node:assert/strict'
import {mkdtempDisposable} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {setTimeout as wait} from 'node:timers/promises'
import jpeg from 'jpeg-js'
import {chromium,type Page} from 'playwright'
import {LocalDesktopBrowser} from '../server/desktop/browser.ts'
import {guardCapture} from '../server/desktop/visual-frame.ts'
import {displaySize} from '../server/desktop/display.ts'

function pixels(image:Buffer){
  const {width,height,data}=jpeg.decode(image)
  assert.deepEqual({width,height},displaySize)
  return (x:number,y:number)=>[...data.subarray((y*width+x)*4,(y*width+x)*4+3)]
}

test('云电脑视觉帧 · 本地 Chromium 合成网页', {timeout:30000},async t=>{
  await using profile=await mkdtempDisposable(join(tmpdir(),'nx-codex-frame-'))
  const browser=new LocalDesktopBrowser(profile.path,true)
  const launch=chromium.launchPersistentContext.bind(chromium)
  let page!:Page
  const signal=AbortSignal.timeout(25000)
  const styles='<style>body{background:#000;color:white}a,input{position:absolute;top:100px;width:120px;height:80px;background:#00f;color:white}</style>'
  const img=jpeg.encode({width:120,height:80,data:Buffer.alloc(120*80*4,Buffer.from([0,255,0,255]))}).data
  let html=styles+'<title>公开课程</title>'+
    '<a href="/blue" style="left:50px">蓝色课程</a>'+
    '<a href="/other" style="left:200px">未选课程</a>'+
    '<a href="https://other.example.org/" style="left:350px">外站课程</a>'+
    '<input value="PRIVATE" style="left:500px">'+
    '<div class="account"><a href="/mine" style="left:650px">我的课程</a></div>'+
    '<a href="/cover" style="left:800px">遮挡课程</a>'+
    '<div style="position:absolute;top:135px;left:842px;width:35px;height:25px;background:red;pointer-events:none">私密</div>'
  t.mock.method(chromium,'launchPersistentContext',async(...args:Parameters<typeof launch>)=>{
    const context=await launch(...args)
    page=context.pages()[0]
    await context.route('**/*',route=>{
      if(route.request().resourceType()==='image')return route.fulfill({contentType:'image/jpeg',body:img})
      return route.request().isNavigationRequest()?
        route.fulfill({contentType:'text/html;charset=utf-8',body:html}):route.abort()
    })
    return context
  })
  const read=async()=>{
    await browser.open('https://course.example.org/',{reuse:true,signal})
    await page.waitForLoadState('load')
    const frame=await browser.frame()
    assert.ok(frame)
    const result=await browser.observe(frame.view,undefined,signal)
    assert.equal(result.state,'seen')
    return {view:frame.view,links:result.links}
  }
  const detail=styles+'<article><h1>蓝色课程详情</h1><p>共有三节课。</p></article>'
  try{
    await t.test('仅指定的公开链接保留像素，忽略表单、账户、遮挡、外站与未选链接',async()=>{
      const {view,links}=await read()
      const refs=links.filter(l=>l.label!=='未选课程').map(l=>l.ref)
      assert.ok(refs.length>=2)
      const stop=new AbortController()
      const frame=await browser.visualFrame(view,refs,stop.signal)
      assert.ok(frame)
      assert.equal(frame.image.toString('ascii',6,10),'JFIF')
      assert.equal(frame.image.readUInt16BE(18),0)
      assert.equal(jpeg.decode(frame.image,{tolerantDecoding:false}).comments?.length??0,0)
      const blue=links.find(l=>l.label==='蓝色课程')!
      assert.deepEqual(frame.targets,[{ref:blue.ref,left:50,top:100,right:170,bottom:180}])
      const rgb=pixels(frame.image)
      assert.ok(rgb(100,145)[2]>230&&rgb(100,145)[0]<25)
      for(const x of [10,260,410,560,710,860])assert.ok(rgb(x,145).every(v=>v>245),'应遮挡 '+x)
      stop.abort()
      await assert.rejects(frame.recheck(),{name:'AbortError'})
      await frame.recheck(signal)
      await page.evaluate(()=>document.querySelector('a')!.replaceWith(document.querySelector('a')!.cloneNode(true)))
      await assert.rejects(frame.recheck(signal))
      await assert.rejects(browser.visualFrame(view,refs,signal))
      await browser.open('https://course.example.org/',{reuse:true,signal})
      await assert.rejects(browser.visualFrame(view,refs,signal))
    })
    await t.test('保留已载入的同源图片，拒绝外站、头像及已变化的图片',async()=>{
      html=styles+'<a href="/green" style="left:50px"><img alt="绿色" src="/course.jpg"></a>'+
        '<a href="/cross" style="left:350px"><img alt="外站图片" src="https://other.example.org/course.jpg"></a>'+
        '<a href="/secret" style="left:650px"><img alt="用户图片" src="/avatar.jpg"></a>'
      const gallery=await read()
      const picture=await browser.visualFrame(gallery.view,gallery.links.map(link=>link.ref),signal)
      assert.ok(picture)
      assert.equal(picture.targets.length,1)
      const colors=pixels(picture.image)
      assert.ok(colors(100,145)[1]>230&&colors(100,145)[0]<25)
      assert.ok(colors(400,145).every(v=>v>245))
      assert.ok(colors(700,145).every(v=>v>245))
      await page.evaluate(()=>document.querySelector('img')!.style.opacity='.5')
      await assert.rejects(picture.recheck())
    })
    await t.test('详情页可读取正文，更新正文使旧判断失效',async()=>{
      html=detail
      const next=await read()
      const body=await browser.visualFrame(next.view,[],signal)
      assert.ok(body)
      assert.deepEqual(body.targets,[])
      const detailRGB=pixels(body.image)
      assert.ok(Array.from({length:100},(_,x)=>detailRGB(x+10,40)).some(rgb=>rgb.every(v=>v<100)))
      assert.ok(detailRGB(600,350).every(v=>v>245))
      await page.evaluate(()=>document.querySelector('p')!.textContent='更新为四节课。')
      await assert.rejects(body.recheck())
    })
    await t.test('登录、验证及凭据页面不传图，缺少可信内容时无截图',async()=>{
      html=detail
      for(const fragment of ['<dialog open>请完成安全验证</dialog>','<input type="password">','<p>验证码 123456</p>']){
        const {view}=await read()
        await page.evaluate(part=>document.body.insertAdjacentHTML('beforeend',part),fragment)
        await assert.rejects(browser.visualFrame(view,[],signal))
      }
      html=styles+'<input value="PRIVATE"><canvas></canvas><div class="user-profile"><p>我的资料</p></div>'
      const hidden=await read()
      assert.equal(await browser.visualFrame(hidden.view,[],signal),undefined)
      html=styles+'<main><p>https://course.example.org/path</p></main>'
      const url=await read()
      assert.equal(await browser.visualFrame(url.view,[],signal),undefined)
    })
    await t.test('截图期间临时出现又消失的遮挡会使本轮检查作废',async()=>{
      html=detail
      await read()
      const session=await page.context().newCDPSession(page)
      try{
        const stable=await guardCapture(session)
        await page.evaluate(()=>{
          const overlay=document.createElement('dialog')
          document.body.append(overlay)
          overlay.showModal()
          overlay.remove()
        })
        assert.equal(await stable(),false)
      }finally{await session.detach()}
    })
    await t.test('初次截图受干扰可舍弃图片，出现验证或原图复核失败须停止',async t=>{
      html=detail
      const {view}=await read()
      const frame=await browser.visualFrame(view,[],signal)
      assert.ok(frame)
      const context=page.context(),open=context.newCDPSession.bind(context)
      let mode='overlay'
      t.mock.method(context,'newCDPSession',async(...args:Parameters<typeof open>)=>{
        const session=await open(...args)
        const send=session.send.bind(session)
        t.mock.method(session,'send',async(...args:Parameters<typeof send>)=>{
          if(args[0]!=='Page.captureScreenshot')return send(...args)
          if(mode==='error')throw Error('截图编码失败')
          if(mode==='changed')await page.evaluate(()=>document.querySelector('p')!.textContent='新内容')
          if(mode==='gate')await page.evaluate(()=>document.body.insertAdjacentHTML('beforeend','<input type=password>'))
          if(mode==='overlay')await page.evaluate(()=>document.body.appendChild(document.createElement('div')).remove())
          if(mode==='gate'||mode==='changed')throw Error('页面变化，同时截图失败')
          return send(...args)
        })
        return session
      })
      for(mode of ['overlay','error']){
        assert.equal(await browser.visualFrame(view,[],signal),undefined)
        await assert.rejects(frame.recheck())
      }
      for(mode of ['changed','gate']){
        await assert.rejects(browser.visualFrame(view,[],signal))
        await page.evaluate(()=>document.querySelector('p')!.textContent='共有三节课。')
      }
    })
    await t.test('只有核对过的视觉编号能区分同名链接，位置或颜色变化均失效',async()=>{
      html=styles+'<a href="/orange" style="left:50px;background:orange">查看课程</a>'+
        '<a href="/blue" style="left:200px">查看课程</a>'
      const list=await read()
      assert.equal((await browser.follow(list.view,list.links[1].ref,signal)).state,'ambiguous')
      const courses=await browser.observe(list.view,undefined,signal)
      const numbered=await browser.visualFrame(list.view,courses.links.map(l=>l.ref),signal)
      assert.ok(numbered)
      const selected=numbered.targets.find(t=>t.left===200)!
      assert.equal((await numbered.follow('@e500000',signal)).state,'stale')
      await page.evaluate(()=>document.querySelectorAll('a')[1].style.left='230px')
      assert.equal((await numbered.follow(selected.ref,signal)).state,'stale')
      assert.equal(page.url(),'https://course.example.org/')
      await page.evaluate(()=>document.querySelectorAll('a')[1].style.left='200px')
      await page.evaluate(()=>document.querySelectorAll('a')[1].style.background='red')
      assert.equal((await numbered.follow(selected.ref,signal)).state,'stale')
      await page.evaluate(()=>document.querySelectorAll('a')[1].style.background='')
      html=detail
      assert.equal((await numbered.follow(selected.ref,signal)).state,'opened')
      assert.equal(page.url(),'https://course.example.org/blue')
    })
    await t.test('人类预览空闲后可凭保留的文档复核，释放后旧图随即失效',async()=>{
      html=detail
      const {view}=await read()
      const release=browser.retainDocument(view)
      assert.ok(release)
      const frame=await browser.visualFrame(view,[],signal)
      assert.ok(frame)
      await wait(3100)
      assert.equal(browser.hasFrame(view),false)
      await frame.recheck()
      release()
      await assert.rejects(frame.recheck())
    })
  }finally{await browser.close()}
})
