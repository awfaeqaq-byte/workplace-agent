// End-to-end through the real meeting desk, local SFU, Web Audio, native
// recognizer, session-scoped Postgres and minutes. Only physical mic input is
// substituted. No stored human recordings and no browser microphone permission.
import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {mkdtempDisposable,readFile,mkdir} from 'node:fs/promises'
import {join} from 'node:path'
import {promisify} from 'node:util'
import {createServer} from 'node:net'
import {createSocket} from 'node:dgram'
import {setTimeout as wait} from 'node:timers/promises'
import {withTestWorkbench} from './meeting-server.mjs'

const run=promisify(execFile)
const button=(page,name)=>page.getByRole('button',{name,exact:true})
async function verifyFreePorts(){
  const http=createServer(),udp=createSocket('udp4')
  await new Promise((ok,no)=>http.once('error',no).listen(17880,'127.0.0.1',ok))
  await new Promise(ok=>http.close(ok))
  await new Promise((ok,no)=>udp.once('error',no).bind(17881,'127.0.0.1',ok))
  await new Promise(ok=>udp.close(ok))
}
async function synthetic(dir,voice,text){
  const source=join(dir,voice+'.aiff'),target=join(dir,voice+'.wav')
  await run('/usr/bin/say',['-v','Tingting','-r','155','-o',source,text])
  await run('/usr/bin/afconvert',['-f','WAVE','-d','LEI16@16000','-c','1',source,target])
  return (await readFile(target)).toString('base64')
}
async function addMic(page,base,...audio){
  await page.addInitScript(encoded=>{
    const fixture=window.meetingFixture={tracks:[],frames:0,voiced:0}
    // Observe only energy and frame counts from the actual worklet. A source
    // finishing local playback is not evidence that its RTP reached the tap.
    const Worklet=window.AudioWorkletNode
    window.AudioWorkletNode=class extends Worklet{
      constructor(...args){
        super(...args)
        if(args[1]!=='nexus-meeting-audio')return
        this.port.addEventListener('message',event=>{
          const data=event.data
          if(!(data instanceof Float32Array))return
          let power=0
          for(const v of data)power+=v*v
          fixture.frames++
          if(Math.sqrt(power/data.length)>.005)fixture.voiced++
        })
      }
    }
    Object.defineProperty(navigator.mediaDevices,'getUserMedia',{value:async constraints=>{
      if(!constraints.audio||constraints.video!==false)throw Error('摄像头或音频请求无效')
      const context=new AudioContext()
      await context.resume()
      const out=context.createMediaStreamDestination()
      const clips=await Promise.all(encoded.map(data=>context.decodeAudioData(Uint8Array.from(atob(data),c=>c.charCodeAt(0)).buffer)))
      fixture.play=(index=0)=>new Promise(done=>{
        const voice=context.createBufferSource()
        voice.buffer=clips[index]
        voice.connect(out)
        // Strip any OS-specific trailing silence so the last segment is
        // flushed by the user's End click, before the ordinary 600 ms VAD.
        const data=voice.buffer.getChannelData(0)
        let last=data.length
        while(last>0&&Math.abs(data[last-1])<.004)last--
        voice.onended=()=>{voice.disconnect();done(true)}
        voice.start(context.currentTime+.25,0,last/voice.buffer.sampleRate)
      })
      fixture.tracks.push(...out.stream.getTracks())
      return out.stream
    }})
  },audio)
  if(page.url()===base+'/#/meeting-desk')await page.reload({waitUntil:'domcontentloaded'})
  else await page.goto(base+'/#/meeting-desk',{waitUntil:'domcontentloaded'})
}
async function prepare(page){
  const room=page.getByRole('group',{name:'选择听会方式'}).getByRole('button',{name:/独立入会/})
  await room.waitFor()
  if(await room.getAttribute('aria-pressed')!=='true')await room.click()
  const start=button(page,'打开本机会议室')
  assert.equal(await start.isDisabled(),true)
  await page.getByRole('checkbox',{name:/已取得参会人同意/}).check()
  await start.click()
  await page.getByRole('region',{name:'本机语音会议'}).waitFor()
  assert.equal(await page.evaluate(()=>window.meetingFixture.tracks.length),0)
}
async function invite(page){
  await button(page,'设置邀请').click()
  assert.equal(await button(page,'邀请入会').isDisabled(),true)
  await page.getByRole('checkbox',{name:/我已获准将本场/}).check()
  await button(page,'邀请入会').click()
  await prepare(page)
  await button(page,'请管家入会').waitFor()
  assert.equal(await button(page,'以本人身份开麦').count(),0)
  await button(page,'请管家入会').click()
  await button(page,'停听并离会').waitFor()
}
async function speak(page,name){
  await page.getByLabel('我的参会姓名').fill(name)
  const publish=button(page,'以本人身份开麦')
  assert.equal(await publish.isDisabled(),true)
  await page.getByRole('checkbox',{name:/我同意管家接收并转写/}).check()
  await publish.click()
  await button(page,'关闭麦克风').waitFor()
  await page.getByText('管家已接入你的音轨',{exact:true}).waitFor()
}
async function ensureStopped(page){
  await page.waitForFunction(()=>window.meetingFixture.tracks.length===1&&window.meetingFixture.tracks[0].readyState==='ended',null,{timeout:5000})
}
async function holdsCapture(page,id){
  return page.evaluate(async key=>(await navigator.locks.query()).held.some(l=>l.name===key),'nexus-meeting-audio-'+id)
}
if(process.platform!=='darwin')throw Error('此测试使用 macOS 自带 Tingting 合成普通话，请在 Mac 上运行。')
await mkdir('.local',{recursive:true})
await using scratch=await mkdtempDisposable('.local/livekit-asr-fixture-')
const first=await synthetic(scratch.path,'lin','我们决定采用新的采购方案。')
const second=await synthetic(scratch.path,'zhou','我明天下午三点核对库存数量。')
const tail=await synthetic(scratch.path,'tail','我们决定下周举行培训。')
await verifyFreePorts()
await withTestWorkbench(async({p,root,ctx,api,btn,clip})=>{
  let guest
  const errors=[],events=[]
  const status=await api('meetings/speech')
  assert.ok(status.ready,'请先运行 node scripts/meeting-speech.mjs install')
  p.on('request',req=>{
    if(req.method()!=='POST')return
    const path=new URL(req.url()).pathname
    if(path==='/v1/meetings/speech'){
      const data=req.postDataJSON()
      events.push({source:data.source,speaker:data.speaker,bytes:Buffer.from(data.pcm,'base64').length})
    }
    if(path==='/v1/meetings'&&req.postDataJSON().op==='caption')errors.push('测试不应注入定稿字幕')
  })
  try{
    await addMic(p,root,first,tail)
    await invite(p)
    await speak(p,'小林')
    const popup=ctx.waitForEvent('page')
    await p.getByRole('link',{name:'在新页发言'}).click()
    guest=await popup
    guest.setDefaultTimeout(15_000)
    guest.on('pageerror',err=>errors.push(err.message))
    await guest.waitForURL(root+'/#/meeting-desk')
    assert.equal(await guest.evaluate(()=>window.opener===null),true)
    await addMic(guest,root,second)
    await prepare(guest)
    await guest.getByText(/已在另一页入会/).waitFor()
    assert.equal(await button(guest,'请管家入会').count(),0)
    assert.equal(await guest.evaluate(()=>window.meetingFixture.tracks.length),0)
    await speak(guest,'小周')
    for(const name of ['小林','小周'])await p.getByText(name+' · 音轨已接入',{exact:true}).waitFor()
    assert.equal(events.length,0,'发送语音前不得写入字幕')
    await Promise.all([p,guest].map(page=>page.evaluate(()=>window.meetingFixture.play())))
    const lines=p.locator('.mc-lines')
    await lines.getByText(/采购方案/).waitFor({timeout:25_000})
    await lines.getByText(/库存数量/).waitFor({timeout:25_000})
    assert.deepEqual(events.map(e=>e.speaker).sort(),['小周','小林'].sort())
    assert.ok(events.every(e=>e.source==='room'&&e.bytes>8000))
    const {room}=await api('meetings')
    const {lines:stored}=await api('meetings/transcript/'+room.id+'?from=0')
    assert.equal(stored.length,2)
    assert.equal(room.created,0)
    assert.ok(stored.every(line=>line.source==='room'))
    assert.match(stored.find(line=>line.speaker==='小林')?.text??'',/决定.*采购方案/)
    assert.match(stored.find(line=>line.speaker==='小周')?.text??'',/明天下午三点.*库存数量/)
    console.log('✓ '+status.model+'，两条同场麦克风音轨分别识别为',stored.map(l=>l.speaker+'：'+l.text).join(' '))
    await clip('meeting-livekit-voices',p.locator('.mc-capture'))
    assert.ok(await holdsCapture(guest,room.id))
    // Delay delivery of the final *real* request. While ASR is pending both
    // microphones must already be off, but nobody may race the closing tab.
    const gate=Promise.withResolvers(),blocked=Promise.withResolvers()
    await p.route('**/v1/meetings/speech',async route=>{
      if(route.request().method()==='POST'){
        blocked.resolve()
        await gate.promise
      }
      await route.continue()
    })
    const receipts=[]
    // The server completes the first end command, but the response is lost.
    // Only the identical receipt may be retried, without reopening the room.
    await p.route('**/v1/meetings',async route=>{
      const req=route.request()
      if(req.method()==='POST'&&req.postDataJSON().op==='end'){
        receipts.push(req.postDataJSON())
        if(receipts.length===1){
          const response=await route.fetch({maxRedirects:0})
          assert.ok(response.ok())
          assert.equal((await response.json()).transcript,undefined)
          return route.abort('failed')
        }
      }
      return route.continue()
    })
    let closed
    try{
      await p.bringToFront()
      await p.getByText('管家已接入你的音轨',{exact:true}).waitFor()
      const before=await p.evaluate(()=>window.meetingFixture.voiced)
      await p.evaluate(()=>window.meetingFixture.play(1))
      await wait(180)
      const audible=await p.evaluate(()=>window.meetingFixture.voiced)
      assert.ok(audible-before>=3,'末句的真实 WebRTC 音频未送达转写处理器')
      assert.equal(events.length,2,'末句已被自然静音分段，未覆盖点击结束时的强制收尾')
      await btn('结束并生成纪要').click()
      await Promise.race([blocked.promise,wait(5000,null,{ref:false}).then(()=>assert.fail('结束没有提交末句'))])
      await Promise.all([ensureStopped(p),ensureStopped(guest)])
      assert.ok(await holdsCapture(guest,room.id),'最后一段转写完成前不能允许其他标签页抢先结束')
      await button(guest,'结束并生成纪要').click()
      await guest.getByText(/请在原标签页结束/).waitFor({timeout:4000})
      assert.equal((await api('meetings')).room?.state,'listening')
      closed=Promise.all([
        p.waitForResponse(r=>r.url()===root+'/v1/meetings/transcript/'+room.id),
        p.waitForResponse(r=>r.url()===root+'/v1/meetings'&&r.request().method()==='POST'&&r.request().postDataJSON().op==='end')
      ])
    }finally{gate.resolve()}
    const [snapshot,ended]=await closed
    const {lines:transcript,rev}=await snapshot.json(),record=await ended.json()
    assert.equal(record.room?.state,'ended')
    assert.equal(record.room.rev,rev+1)
    assert.equal(record.transcript,undefined)
    assert.equal(receipts.length,2)
    assert.ok(receipts[0].deliveryId)
    assert.deepEqual(receipts[0],receipts[1])
    assert.deepEqual(transcript.slice(0,2),stored)
    assert.equal(transcript.length,3)
    assert.equal(transcript[2].speaker,'小林')
    assert.match(transcript[2].text,/决定.*下周.*培训/)
    console.log('✓ 末句延迟送达时两页已关麦，另一页不能抢先结束。首次回执丢失后自动重试，保留末句',transcript[2].text)
    await verifyFreePorts()
    await api('meetings/transcript/'+room.id+'?from=0',undefined,409)
    const minutes=p.getByRole('region',{name:'会议纪要',exact:true})
    await minutes.getByRole('heading',{name:'本场会议纪要',exact:true}).waitFor()
    assert.equal(await holdsCapture(guest,room.id),false)
    await minutes.locator('.mm-group[data-kind=decision]').getByText(/采购方案/).first().waitFor()
    const followup=minutes.locator('.mm-group[data-kind=action]')
    await followup.getByText(/库存数量/).first().waitFor()
    assert.match(await followup.innerText(),/小周[\s\S]*明天下午三点/)
    const raw=(await p.getByRole('textbox',{name:'会议原文',exact:true}).inputValue()).split('\n')
    assert.equal(raw.length,3)
    for(const [i,line] of transcript.entries()){
      const quoted=line.speaker+'：'+line.text
      assert.ok(raw[i].endsWith(quoted),'原文中的说话人与转写结果不一致')
      const link=minutes.getByRole('button',{name:'第 '+(i+1)+' 行',exact:true}).first()
      await link.click()
      const evidence=minutes.locator('blockquote').first()
      assert.ok((await evidence.innerText()).includes(raw[i]),'引用没有回到实际发言')
    }
    await clip('meeting-livekit-minutes',minutes)
    assert.deepEqual(errors,[])
    console.log('✓ 已生成会后纪要，两位参与者的麦克风、信令和媒体端口均已释放')
  }catch(error){
    for(const page of [p,guest].filter(Boolean))console.error((await page.locator('body').innerText({timeout:1800}).catch(()=>'')).slice(0,1200))
    const probe=await p.evaluate(()=>{
      const f=window.meetingFixture
      return f?{frames:f.frames,voiced:f.voiced,local:f.tracks.map(t=>t.readyState),hidden:document.hidden}:undefined
    }).catch(()=>undefined)
    console.error('音频分段',events,'音频处理器',probe,'浏览器错误',errors)
    throw error
  }
})

// Revoke from a second tab. The first one cannot learn this from polling:
// the media session itself must terminate and release both microphones.
await withTestWorkbench(async({p,root,ctx,api})=>{
  const guest=await ctx.newPage()
  guest.setDefaultTimeout(12_000)
  await addMic(p,root,first)
  await invite(p)
  await speak(p,'小林')
  await addMic(guest,root,second)
  await prepare(guest)
  await speak(guest,'小周')
  await p.getByText('小周 · 音轨已接入',{exact:true}).waitFor()
  const {room}=await api('meetings')
  assert.ok(await holdsCapture(p,room.id))
  await p.route('**/v1/meetings',route=>route.request().method()==='GET'?route.abort('failed'):route.continue())
  let stale
  await guest.route('**/v1/meetings',async route=>{
    const req=route.request()
    if(req.method()==='POST'&&req.postDataJSON().op==='revoke'){
      // Simulate a harmless intervening caption channel update after the
      // user's click, so revocation reaches the service one revision late.
      const {id,rev}=req.postDataJSON()
      const changed=await api('meetings',{op:'disconnect',id,rev})
      stale=changed.room.rev===rev+1
    }
    await route.continue()
  })
  await button(guest,'撤销会议授权').click()
  await button(guest,'确认撤销并暂停提醒').click()
  await guest.getByText(/会议授权已撤回/).waitFor()
  assert.equal(stale,true)
  await Promise.all([ensureStopped(p),ensureStopped(guest)])
  await p.waitForFunction(async key=>!(await navigator.locks.query()).held.some(l=>l.name===key),
    'nexus-meeting-audio-'+room.id,{timeout:5000})
  assert.equal((await api('meetings')).room.state,'revoked')
  await api('meetings/transcript/'+room.id+'?from=0',undefined,409)
  await verifyFreePorts()
  console.log('✓ 第二页使用旧版本撤销，首页轮询中断仍自动停听，两个麦克风、采集锁和服务端口均释放')
})
