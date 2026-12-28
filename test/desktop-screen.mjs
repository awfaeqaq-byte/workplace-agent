// Isolated workbench and real chat UI. Only synthetic pixels and keystrokes
// cross the desktop API in this replay. No site, account or live model is used.
import assert from 'node:assert/strict'
import {setTimeout as wait} from 'node:timers/promises'
import {workspaceStamp} from '../shared/workspace-stamp.ts'
import {withTestWorkbench} from './meeting-server.mjs'

if(process.platform==='darwin')await withTestWorkbench(async({p,pairHome,root,session,out})=>{
  const endpoint=root+'/v1/chat/desktop'
  const desktop=p.getByRole('region',{name:'云电脑',exact:true})
  const app=name=>desktop.getByRole('button',{name,exact:true})
  const chat=p.getByLabel('给管家发消息',{exact:true})
  const selector='[aria-label="浏览器实时画面"]'
  const screen=desktop.locator(selector)
  const unexpected=[],frames=[],inputs=[],opened=[]
  let state,view=crypto.randomUUID(),seq=1,expired=false,outstanding=0,peak=0
  let jpeg

  await p.route(root+'/v1/chat/send',route=>{
    unexpected.push('chat')
    return route.abort()
  })
  await p.route(root+'/v1/{agent,workspace}/**',route=>{
    unexpected.push('workspace')
    return route.abort()
  })
  await p.route(endpoint,async route=>{
    const req=route.request()
    const body=req.postDataJSON()
    const headers=await req.allHeaders()
    if(req.method()!=='POST'||headers['x-session-revision']!==String(session.rev)||
      headers['x-workspace-scope']!==workspaceStamp(session))unexpected.push('missing session guard')
    if(body.op==='state'){
      if(!state){
        const res=await route.fetch({headers:{...headers,origin:root,'sec-fetch-site':'same-origin'}})
        assert.equal(res.status(),200)
        state={...await res.json(),screenSupported:true,connected:false}
      }
      return route.fulfill({json:state})
    }
    if(body.op==='open'){
      opened.push(body)
      state={...state,connected:true,ticket:crypto.randomUUID()}
      return route.fulfill({json:state})
    }
    if(body.op==='input'){
      inputs.push(body)
      return route.fulfill({status:204})
    }
    if(body.op!=='frame'){
      unexpected.push(body.op)
      return route.abort()
    }
    frames.push(body)
    if(expired)return route.fulfill({status:409,json:{message:'工作区已切换'}})
    if(!state?.connected)return route.fulfill({status:404})
    peak=Math.max(peak,++outstanding)
    try{
      // A deliberately slow frame must not create a queue of captures.
      if(frames.length===1)await wait(340)
      if(body.view===view&&body.seq===seq)return await route.fulfill({status:204})
      return await route.fulfill({contentType:'image/jpeg',body:jpeg,headers:{
        'x-desktop-view':view,'x-desktop-seq':String(seq),'x-desktop-host':'example.org',
        'cache-control':'no-store'
      }})
    }finally{outstanding--}
  })
  await pairHome()
  const colors=await p.evaluate(()=>{
    const surface=document.createElement('canvas')
    surface.width=600
    surface.height=380
    const paint=surface.getContext('2d')
    return ['#f01010','#10f010','#1010f0'].map(color=>{
      paint.fillStyle=color
      paint.fillRect(0,0,surface.width,surface.height)
      return surface.toDataURL('image/jpeg').split(',')[1]
    })
  })
  const pixel=channel=>p.waitForFunction(({selector,channel})=>{
    const el=document.querySelector(selector)
    if(!el||!el.width)return channel===null
    if(channel!==null&&!el.getBoundingClientRect().width)return false
    const probe=document.createElement('canvas').getContext('2d')
    probe.drawImage(el,0,0,1,1)
    const rgb=probe.getImageData(0,0,1,1).data
    return channel===null?rgb[3]===0:rgb[channel]>210&&rgb[(channel+1)%3]<50
  },{selector,channel})
  const next=predicate=>p.waitForRequest(r=>r.url()===endpoint&&predicate(r.postDataJSON()))
  const stopped=async()=>{
    await wait(160)
    const before=frames.length
    await wait(520)
    assert.equal(frames.length,before,'inactive views may not keep polling')
  }
  const visibility=hidden=>p.evaluate(hidden=>{
    // Headless tabs can all appear foregrounded. Use the document event.
    for(const key of ['hidden','visibilityState']){
      if(hidden)Object.defineProperty(document,key,{configurable:true,value:key==='hidden'?true:'hidden'})
      else delete document[key]
    }
    document.dispatchEvent(new Event('visibilitychange'))
  },hidden)

  jpeg=Buffer.from(colors[0],'base64')
  await chat.fill('看看你的云电脑')
  await chat.press('Enter')
  await app('浏览器').click()
  const address=desktop.locator('#ld-url')
  await address.fill('example.org')
  assert.equal(opened.length,0)
  await address.press('Enter')
  await pixel(0)
  await next(b=>b.op==='frame'&&b.view===view&&b.seq===1)
  assert.equal(peak,1)
  assert.equal(opened.length,1)
  assert.equal(opened[0].url,'https://example.org/')
  assert.equal(opened[0].confirmed,true)
  assert.equal(await chat.isEditable(),true)
  jpeg=Buffer.from(colors[1],'base64')
  seq++
  await pixel(1)
  await next(b=>b.op==='frame'&&b.view===view&&b.seq===2)
  await p.screenshot({path:out+'/desktop-screen.png',animations:'disabled'})

  // Coordinate conversion must use the actual displayed bitmap, excluding
  // any letterboxing from fitting the browser inside the desktop window.
  const box=await screen.boundingBox()
  assert.ok(box&&box.width>200&&box.height>100)
  const scale=Math.min(box.width/600,box.height/380)
  const point={x:box.x+box.width/2-150*scale,y:box.y+box.height/2+95*scale}
  async function interact(kind,act){
    const [request]=await Promise.all([next(b=>b.op==='input'&&b.input.kind===kind),act()])
    const body=request.postDataJSON()
    assert.equal(body.view,view)
    return body.input
  }
  const click=await interact('click',()=>p.mouse.click(point.x,point.y))
  assert.ok(Math.abs(click.x-.25)<.02&&Math.abs(click.y-.75)<.02)
  const drag=await interact('drag',async()=>{
    await p.mouse.down()
    await p.mouse.move(point.x+box.width*.2,point.y,{steps:5})
    await p.mouse.up()
  })
  assert.ok(drag.points.length>2)
  assert.ok(Math.abs(drag.points[0].x-.25)<.02&&Math.abs(drag.points.at(-1).x-.45)<.02)
  assert.equal((await interact('text',()=>p.keyboard.press('a'))).text,'a')
  const ime=await p.context().newCDPSession(p)
  try{
    await ime.send('Input.imeSetComposition',{text:'nihao',selectionStart:5,selectionEnd:5})
    assert.equal((await interact('text',()=>p.keyboard.insertText('你好'))).text,'你好')
  }finally{await ime.detach()}
  assert.equal((await interact('key',()=>p.keyboard.press('Enter'))).key,'Enter')
  assert.ok((await interact('wheel',()=>p.mouse.wheel(0,100))).deltaY>0)
  await chat.fill('保留我的草稿')
  await chat.press('End')
  await chat.press('b')
  await next(b=>b.op==='frame')
  assert.equal(await chat.inputValue(),'保留我的草稿b')
  assert.deepEqual(inputs.filter(b=>b.input.kind==='text').map(b=>b.input.text),['a','你好'])

  assert.equal((await interact('history',()=>app('后退').click())).action,'back')
  view=crypto.randomUUID()
  seq=1
  jpeg=Buffer.from(colors[0],'base64')
  await pixel(0)
  await interact('click',()=>screen.click())
  await app('暂停实时画面').click()
  await pixel(null)
  await stopped()
  assert.ok(await app('重新加载网页').isDisabled())
  await app('恢复实时画面').click()
  await pixel(0)
  await visibility(true)
  await pixel(null)
  await stopped()
  view=crypto.randomUUID()
  seq=1
  jpeg=Buffer.from(colors[2],'base64')
  await visibility(false)
  await pixel(2)
  await app('最小化窗口').click()
  await screen.waitFor({state:'detached'})
  await stopped()
  await app('浏览器').click()
  await pixel(2)
  assert.equal(opened.length,1,'restoring the view must not repeat navigation')
  assert.equal(p.context().pages().length,1,'opening a site does not create a workbench pop-up')
  await interact('click',()=>screen.click())

  await p.setViewportSize({width:390,height:844})
  await pixel(2)
  await p.screenshot({path:out+'/desktop-screen-mobile.png',animations:'disabled'})
  const mobile=await screen.boundingBox(),editor=await chat.boundingBox()
  assert.ok(mobile&&editor&&mobile.width>100&&mobile.height>50&&mobile.y>=0&&mobile.y+mobile.height<=editor.y)
  assert.ok(await desktop.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  assert.equal(await chat.inputValue(),'保留我的草稿b')
  expired=true
  await next(b=>b.op==='frame')
  await pixel(null)
  await stopped()
  assert.deepEqual(unexpected,[])
  console.log('PASS 内嵌浏览器画面、输入坐标、中英文输入、收起停帧、移动布局与身份失效（模拟画面）')
},{codex:true})
