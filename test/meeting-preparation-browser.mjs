// A first visit in a fresh local workbench. Real media APIs are replaced
// before the app loads. Even a regression cannot prompt for a real device.
import assert from 'node:assert/strict'
import {withTestWorkbench} from './meeting-server.mjs'
for(const key of Object.keys(process.env))if(key.startsWith('NEXUS_')&&key!=='NEXUS_UI_DIR')delete process.env[key]
await withTestWorkbench(async({p,root,api,btn,clip,out})=>{
  const command='node scripts/meeting-speech.mjs install --accurate'
  let speech={ready:false,model:'',detail:'尚未安装本机语音组件。请在项目目录运行 '+command}
  let checks=0
  const posts=[],unexpected=[],meetingOps=[]
  await p.addInitScript(()=>{
    const state=window.testAudio={tracks:[],mic:0,camera:0,tab:0,browser:false}
    Object.defineProperty(navigator.mediaDevices,'getDisplayMedia',{configurable:true,value:async()=>{
      state.tab++
      throw Error('不允许打开真实屏幕共享')
    }})
    Object.defineProperty(navigator.mediaDevices,'getUserMedia',{configurable:true,value:async constraints=>{
      if(constraints?.video)state.camera++
      state.mic++
      const context=new AudioContext()
      await context.resume()
      const stream=context.createMediaStreamDestination().stream
      state.tracks.push(...stream.getAudioTracks())
      return stream
    }})
    for(const key of ['SpeechRecognition','webkitSpeechRecognition'])Object.defineProperty(window,key,{value:class{
      start(){state.browser=true}
      abort(){state.browser=false}
    }})
  })
  await p.route('**/v1/meetings/speech',async route=>{
    if(route.request().method()!=='GET'){unexpected.push('/speech');return route.abort()}
    checks++
    return route.fulfill({json:speech})
  })
  await p.route('**/v1/local/meetings/livekit',route=>{unexpected.push('/livekit');return route.abort()})
  await p.route('**/v1/chat/meeting-mac-audio',route=>{unexpected.push('/mac');return route.abort()})
  await p.route('**/v1/**',route=>{
    const request=route.request()
    if(request.method()==='POST'){
      const path=new URL(request.url()).pathname
      posts.push(path)
      if(path==='/v1/meetings')meetingOps.push(request.postDataJSON().op)
      else if(path!=='/v1/chat/start'||p.url()!==root+'/#/home'||request.postData()!=='{}'){
        unexpected.push(path)
        return route.abort()
      }
    }
    return route.fallback()
  })
  const caption=p.getByLabel('追加定稿字幕')
  const mic=p.getByRole('button',{name:/现场听会/})
  const remote=p.getByRole('button',{name:/共享会议声音/})
  const text=p.getByRole('button',{name:/只用字幕/})
  const agree=p.getByLabel(/我已获准将本场/)
  const invite=btn('邀请入会')
  const check=btn('重新检查语音组件')
  const status=p.locator('.mc-capture .mc-badge')
  const room=p.locator('.mr')
  const audioChoice=p.getByLabel(/已取得参会人同意/)
  const inactive=async(expected=0)=>{
    const state=await p.evaluate(()=>({
      mic:window.testAudio.mic,camera:window.testAudio.camera,tab:window.testAudio.tab,browser:window.testAudio.browser,
      live:window.testAudio.tracks.filter(t=>t.readyState!=='ended').length
    }))
    assert.deepEqual(state,{mic:expected,camera:0,tab:0,browser:false,live:0})
    assert.deepEqual(unexpected,[])
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  }
  const visible=async node=>{
    await node.waitFor()
    await p.evaluate(()=>new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(()=>ok(true)))))
    const bounds=await node.boundingBox()
    assert.ok(bounds&&bounds.y>=52&&bounds.y+bounds.height<=p.viewportSize().height+1,JSON.stringify(bounds))
  }
  const desk=root+'/#/meeting-desk'
  // Let each home visit finish mounting. The chat checks an unavailable
  // engine with an empty request. It must never send a message or transcript.
  const home=async(stop=false)=>{
    const starting=p.waitForResponse(r=>r.url()===root+'/v1/chat/start'&&r.request().method()==='POST')
    await p.getByRole('link',{name:'管家主页',exact:true}).click()
    if(stop)await btn('停止并离开').click()
    await room.waitFor({state:'detached'})
    await p.getByLabel('给管家发消息',{exact:true}).waitFor()
    const response=await starting
    assert.equal(response.status(),200)
    assert.deepEqual(response.request().postDataJSON(),{})
    assert.equal((await response.json()).state,'missing')
  }
  const away=async()=>{
    await home()
    await p.getByRole('link',{name:'会议管家',exact:true}).click()
    await caption.waitFor()
  }
  await p.setViewportSize({width:360,height:760})
  await p.goto(desk)
  await btn('已存纪要').waitFor()
  await text.click()
  await visible(invite)
  assert.ok(await invite.isDisabled())
  assert.equal(checks,0)
  assert.equal((await api('meetings')).room,undefined)
  await agree.check()
  await mic.click()
  await check.waitFor()
  assert.equal(await agree.isChecked(),false)
  assert.ok(await invite.isDisabled())
  await visible(invite)
  await visible(btn('改用字幕'))
  assert.equal((await room.innerText()).split(command).length,2)
  assert.match(await room.innerText(),/远端发言/)
  assert.equal(await p.getByLabel('会议链接',{exact:true}).count(),0)
  await p.screenshot({path:out+'/meeting-prepare-missing.png',animations:'disabled'})
  await p.setViewportSize({width:320,height:700})
  await mic.click()
  await visible(invite)
  await visible(btn('改用字幕'))
  await p.screenshot({path:out+'/meeting-prepare-mini.png',animations:'disabled'})
  await p.setViewportSize({width:360,height:760})
  assert.equal((await api('meetings')).room,undefined)
  speech={ready:false,model:'',detail:'仅限本机工作区。'}
  await check.click()
  await p.getByText(/仅限本机工作区/).waitFor()
  assert.equal(await room.locator('code').count(),0)
  assert.deepEqual(posts,[])
  const readCount=checks
  await btn('改用字幕').click()
  await agree.check()
  await invite.click()
  await visible(caption)
  assert.ok(await caption.evaluate(el=>el===document.activeElement))
  assert.equal(await p.locator('.mc-capture').count(),0)
  await p.getByText(/本页只接收定稿字幕/).waitFor()
  await inactive()
  await clip('meeting-prepare-text',room)
  await caption.fill('林岚：明天请先核对库存。')
  await btn('送入本场').click()
  await p.locator('.mc-lines').getByText(/请先核对库存/).waitFor()
  await p.setViewportSize({width:1366,height:768})
  await away()
  await p.getByText(/本页只接收定稿字幕/).waitFor()
  assert.equal(checks,readCount)
  assert.equal((await api('meetings')).room.batches,1)
  await inactive()
  console.log('✓ 320px 与 360px 选择后可见确认与改用字幕。缺组件、远端仅文字、纯字幕入会和返回均未请求设备')
  await btn('接入声音').click()
  await check.waitFor()
  speech={ready:true,model:'synthetic',detail:'测试语音就绪'}
  await check.click()
  await p.locator('.mc-ready').waitFor()
  await remote.click()
  await p.getByLabel('会议链接',{exact:true}).fill('https://meeting.tencent.com/dm/test?pwd=LocalSynthetic')
  assert.match(await room.innerText(),/通常不含你的发言/)
  await audioChoice.check()
  await mic.click()
  assert.equal(await audioChoice.isChecked(),false)
  await status.filter({hasText:'本页未接入声音'}).waitFor()
  assert.equal(await p.getByLabel('会议链接',{exact:true}).count(),0)
  assert.ok(await btn('开启麦克风').isDisabled())
  await clip('meeting-prepare-audio',p.locator('.mc-capture'))
  await inactive()
  await audioChoice.check()
  await btn('开启麦克风').click()
  await btn('停止采集').waitFor()
  assert.doesNotMatch(await status.innerText(),/未接入/)
  assert.match(await p.locator('.mc-running').innerText(),/麦克风/)
  await home(true)
  await inactive(1)
  await p.getByRole('link',{name:'会议管家',exact:true}).click()
  await status.filter({hasText:'本页未接入声音'}).waitFor()
  assert.equal(await mic.getAttribute('aria-pressed'),'true')
  assert.equal(await audioChoice.isChecked(),false)
  assert.ok(await btn('开启麦克风').isDisabled())
  await inactive(1)
  await p.evaluate(()=>Object.defineProperty(navigator.mediaDevices,'getDisplayMedia',{value:undefined}))
  await remote.click()
  await p.getByText(/当前浏览器不支持共享会议声音/).waitFor()
  assert.equal(await p.getByLabel('会议链接',{exact:true}).inputValue(),'')
  await btn('改用字幕').click()
  await btn('浏览器听写（可能联网）').click()
  await btn('已获许可并同意，开始听写').click()
  await p.getByText(/浏览器听写正单独使用/).waitFor()
  await btn('关闭浏览器听写').click()
  await inactive(1)
  await btn('撤销会议授权').click()
  await p.getByText(/确认后才停止本场听会/).waitFor()
  assert.equal((await api('meetings')).room.state,'listening')
  await btn('确认撤销并暂停提醒').click()
  await p.getByText(/会议授权已撤回/).waitFor()
  assert.equal((await api('meetings')).room.state,'revoked')
  assert.deepEqual(meetingOps,['invite','caption','revoke'])
  assert.deepEqual(posts,['/v1/meetings','/v1/meetings','/v1/chat/start','/v1/chat/start','/v1/meetings'])
  await inactive(1)
  console.log('✓ 本机重新检查、区分远端和现场、离页关闭音轨、返回不恢复授权、独立停止浏览器听写和明确撤销')
})
