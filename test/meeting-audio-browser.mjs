// macOS + Chrome, isolated test service. Chrome receives a generated WAV as
// its sole microphone. A fresh browser plays the same WAV in an empty local
// tab. No real microphones or user tabs are selected in this test.
import {execFileSync} from 'node:child_process'
import {resolve} from 'node:path'
import {readFile,mkdtempDisposable,truncate,writeFile} from 'node:fs/promises'
import assert from 'node:assert/strict'
import {chromium} from 'playwright'
import {withTestWorkbench} from './meeting-server.mjs'

if(process.platform!=='darwin')throw Error('此测试需要 macOS 自带的普通话语音。')
await using tmp=await mkdtempDisposable('.local/meeting-capture-')
const file=resolve(tmp.path,'input.wav'),aiff=resolve(tmp.path,'voice.aiff')
execFileSync('/usr/bin/say',['-v','Tingting','-r','162','-o',aiff,'我们决定采用新的测试方案。'])
execFileSync('/usr/bin/afconvert',['-f','WAVE','-d','LEI16@16000','-c','1',aiff,file])
const wav=await readFile(file)
const data=wav.indexOf(Buffer.from('data')),pcm=wav.subarray(data+8,data+8+wav.readUInt32LE(data+4))
const header=Buffer.alloc(44)
header.write('RIFF');header.write('WAVEfmt ',8);header.writeUInt32LE(16,16);header.writeUInt16LE(1,20);header.writeUInt16LE(1,22)
header.writeUInt32LE(16000,24);header.writeUInt32LE(32000,28);header.writeUInt16LE(2,32);header.writeUInt16LE(16,34);header.write('data',36)
const body=Buffer.concat([Buffer.alloc(14000),pcm,Buffer.alloc(58000)])
header.writeUInt32LE(body.length+36,4);header.writeUInt32LE(body.length,40)
const testWave=Buffer.concat([header,body])
await writeFile(file,testWave)
const getButton=(page,name)=>page.getByRole('button',{name,exact:true})
const grant=async()=>{}
async function room(page,root,method){
  await page.goto(root+'/#/meeting-desk')
  await page.getByText('其他参会方式',{exact:true}).click()
  await page.getByRole('button',{name:method}).click()
  await getButton(page,'开始记录').click()
  await page.locator('.mc-ready').waitFor()
}
async function verifyMinutes(page){
  await page.locator('.mm').filter({hasText:'测试方案'}).waitFor()
  const text=await page.getByLabel('会议原文',{exact:true}).inputValue()
  assert.match(text,/测试方案/)
  console.log('recognized',text.slice(0,120))
}
await withTestWorkbench(async({root,p,api,btn,clip,out,settled})=>{
  const {ready}=await api('meetings/speech')
  assert.ok(ready,'请先运行 node scripts/meeting-speech.mjs install --accurate --punctuation')
  const jobs=async()=>assert.equal((await api('live')).jobs.length,0)
  await p.addInitScript(()=>{
    const decode=OfflineAudioContext.prototype.decodeAudioData
    window.decodeCount=0
    OfflineAudioContext.prototype.decodeAudioData=function(...args){
      window.decodeCount++
      return decode.apply(this,args)
    }
    // File import cannot depend on microphone support or permission.
    Object.defineProperty(navigator,'mediaDevices',{value:undefined})
  })
  await room(p,root,/转写录音/)
  const first=(await api('meetings')).room
  const args={id:first.id,eventId:crypto.randomUUID(),consent:true,source:'file',at:0,pcm:pcm.toString('base64')}
  await api('meetings/speech',{...args,consent:false},422)
  await api('meetings/speech',{...args,pcm:'ABCD'},422)
  await api('meetings/speech',{...args,speaker:'许宁'},422)
  await api('meetings/speech',{...args,id:crypto.randomUUID()},404)
  assert.ok(await btn('开始记录').isEnabled())
  const fake=resolve(tmp.path,'check.wav')
  const upload=async(bytes,message)=>{
    await writeFile(fake,bytes)
    await grant(p)
    await p.getByLabel('选择会议录音',{exact:true}).setInputFiles(fake)
    await p.locator('.mc-capture').getByText(message).waitFor()
    assert.equal((await api('meetings')).room.batches,0)
  }
  await upload(Buffer.alloc(0),/录音是空文件/)
  await truncate(fake,100*1024*1024+1)
  await grant(p)
  await p.getByLabel('选择会议录音',{exact:true}).setInputFiles(fake)
  await p.locator('.mc-capture').getByText(/录音超过 100 MB/).waitFor()
  const speechless=Buffer.from(header)
  const longBytes=61*60*8000
  speechless.writeUInt32LE(8000,24);speechless.writeUInt32LE(8000,28)
  speechless.writeUInt16LE(1,32);speechless.writeUInt16LE(8,34)
  speechless.writeUInt32LE(longBytes+36,4);speechless.writeUInt32LE(longBytes,40)
  await upload(Buffer.concat([speechless,Buffer.alloc(longBytes,128)]),/录音超过 60 分钟/)
  assert.equal(await p.evaluate(()=>window.decodeCount),0)
  await upload(Buffer.from('truncated audio'),/无法解码该录音/)
  await upload(Buffer.concat([header,Buffer.alloc(body.length)]),/录音解码后没有声音/)
  await clip('meeting-silent-recording',p.locator('.mc-capture'))
  const weak=Buffer.alloc(body.length)
  for(let i=0;i<weak.length;i+=2)weak.writeInt16LE(i%80<40?40:-40,i)
  await upload(Buffer.concat([header,weak]),/录音音量偏低/)
  console.log('PASS 无麦克风接口，空文件、超过 100 MB、61 分钟、损坏录音、静音与微弱录音')
  await grant(p)
  await p.getByLabel('选择会议录音',{exact:true}).setInputFiles(file)
  await p.locator('.mc-lines').filter({hasText:'测试方案'}).waitFor()
  await p.getByText(/录音已转写为/).waitFor()
  await clip('meeting-file',p.locator('.mr'))
  await btn('结束并生成纪要').click()
  await verifyMinutes(p);await jobs()
  await api('meetings/speech',args,409)
  await btn('开始记录').click()
  await btn('结束并生成纪要').waitFor()
  const second=(await api('meetings')).room
  const event={...args,id:second.id,source:'room',speaker:'小刘'}
  await api('meetings/speech',event)
  await api('meetings/speech',event)
  assert.equal((await api('meetings')).room.batches,1)
  await api('meetings/speech',{...event,speaker:'小陈'},409)
  const verify={op:'verify',id:second.id,rev:second.rev+1,eventId:crypto.randomUUID(),text:'小刘：会议决定采用新的测试方案。',index:0,confirmed:true,process:true}
  await api('meetings',{...verify,confirmed:false},422)
  await api('meetings/speech',{...event,speaker:'小周',eventId:crypto.randomUUID()})
  await api('meetings',verify,409)
  await api('meetings',{...verify,rev:second.rev+2},409)
  const corrected={...verify,rev:second.rev+2,process:false}
  await api('meetings',corrected)
  const replay=await api('meetings',corrected)
  assert.equal(replay.room.batches,2)
  assert.equal(replay.room.edits,1)
  await api('meetings',{...corrected,text:'同号不可改写'},409)
  const correctedText=await api('meetings/transcript/'+second.id)
  assert.equal(correctedText.lines[0].text,verify.text)
  assert.equal(correctedText.lines[0].reviewed,true)
  await btn('撤销会议授权').click()
  await btn('确认撤销并暂停提醒').click()
  await btn('开始记录').waitFor()
  await api('meetings/transcript/'+second.id,undefined,409)
  assert.equal((await api('meetings')).room.state,'revoked');await jobs()
  console.log('PASS 录音转写 · 单场授权 · 拒绝伪造来源 · 幂等 · 收回后不可访问')
  await p.getByText('高级设置',{exact:true}).click()
  await p.getByLabel(/为明确承诺建提醒/).check()
  await btn('开始记录').click()
  await btn('结束并生成纪要').waitFor()
  const third=(await api('meetings')).room
  const spoken='我明天下午三点核对库存。'
  execFileSync('/usr/bin/say',['-v','Tingting','-r','162','-o',aiff,spoken])
  execFileSync('/usr/bin/afconvert',['-f','WAVE','-d','LEI16@16000','-c','1',aiff,resolve(tmp.path,'task.wav')])
  await p.getByRole('button',{name:/转写录音/}).click()
  await grant(p)
  await p.getByLabel('选择会议录音',{exact:true}).setInputFiles(resolve(tmp.path,'task.wav'))
  await p.locator('.mc-lines').filter({hasText:'库存'}).waitFor()
  await jobs()
  await btn('校对这句').click()
  await p.getByRole('textbox',{name:'发言人和原话'}).fill('小林：'+spoken)
  await p.getByLabel(/同时按本场权限/).check()
  assert.ok(await btn('确认并按本场权限处理').isDisabled())
  await p.getByLabel(/我已核对发言人/).check()
  await btn('确认并按本场权限处理').click()
  const followed=await settled(j=>j.goal.includes('小林')&&j.goal.includes('库存'))
  assert.equal((await api('live')).jobs.length,1)
  assert.equal((await api('meetings/transcript/'+third.id)).lines.length,1)
  await clip('meeting-speech-followup',p.locator('.mr'))
  await btn('撤销会议授权').click()
  await btn('确认撤销并暂停提醒').click()
  await btn('开始记录').waitFor()
  assert.equal((await api('live')).jobs.find(j=>j.id===followed.id).status,'paused')
  console.log('PASS 校对后建立本机职责 · 同一段无重复 · 撤销后暂停')

  const title='Nexus synthetic audio '+crypto.randomUUID()
  for(const method of ['mic','tab']){
    if(process.argv.includes('--file-only'))break
    // Playwright's default headless mute zeros the input of Chrome tab
    // capture. Suppress playback in the selected tab instead. This browser
    // contains only our two temporary pages and no user profile.
    const browser=await chromium.launch({channel:'chrome',ignoreDefaultArgs:method==='tab'?['--mute-audio']:[],args:method==='mic'?
      ['--use-fake-device-for-media-stream','--use-file-for-fake-audio-capture='+file+'%noloop','--use-fake-ui-for-media-stream']:
      ['--auto-select-tab-capture-source-by-title='+title,'--autoplay-policy=no-user-gesture-required']})
    const ctx=await browser.newContext({viewport:{width:1380,height:940},serviceWorkers:'block'})
    const page=await ctx.newPage(),errors=[],packets=[]
    await ctx.route('**/*',route=>new URL(route.request().url()).origin===root?route.continue():route.abort())
    page.on('pageerror',e=>errors.push(e.message))
    page.on('request',q=>{if(q.method()==='POST'&&q.url().endsWith('meetings/speech'))packets.push(q.postDataJSON().source)})
    page.setDefaultTimeout(12_000)
    const button=name=>getButton(page,name)
    try{
      let voice
      if(method==='tab'){
        await page.addInitScript(()=>{
          const choose=navigator.mediaDevices.getDisplayMedia.bind(navigator.mediaDevices)
          navigator.mediaDevices.getDisplayMedia=async constraints=>{
            const actual=await choose({...constraints,audio:{suppressLocalAudioPlayback:true}})
            if(!actual.getAudioTracks()[0]?.getSettings().suppressLocalAudioPlayback)throw Error('须在抑制本地回放后测试')
            return actual
          }
        })
        voice=await ctx.newPage()
        await voice.route(root+'/test-call.html',r=>r.fulfill({status:200,contentType:'text/html',body:'<title>'+title+'</title>'}))
        await voice.goto(root+'/test-call.html')
        await voice.evaluate(async encoded=>{
          const ctx=new AudioContext()
          const data=Uint8Array.from(atob(encoded),c=>c.charCodeAt(0))
          const buf=await ctx.decodeAudioData(data.buffer)
          window.play=async()=>{
            await ctx.resume()
            const source=ctx.createBufferSource()
            source.buffer=buf;source.connect(ctx.destination);source.start()
          }
        },testWave.toString('base64'))
        await page.bringToFront()
      }
      await room(page,root,method==='mic'?/现场听会/:/共享会议声音/)
      const start=button('开始记录')
      assert.ok(await start.isEnabled())
      await grant(page)
      await start.click()
      await button('停止采集').waitFor()
      const waveform=page.locator('.mc-voice-wave')
      await waveform.waitFor()
      assert.equal(await waveform.getAttribute('data-active'),'true')
      if(method==='mic'){
        const second=await ctx.newPage()
        await second.goto(root+'/#/meeting-desk')
        await second.getByRole('button',{name:/现场听会/}).click()
        await grant(second)
        await getButton(second,'开始记录').click()
        await second.getByText(/另一标签页正在采集/).waitFor({timeout:4200})
        await second.close()
      }
      if(voice){await voice.bringToFront();await voice.evaluate(()=>window.play())}
      await page.bringToFront()
      const changed=await waveform.evaluate(async canvas=>{
        const first=canvas.toDataURL()
        return new Promise(resolve=>{
          let attempts=0
          const check=()=>{
            if(canvas.toDataURL()!==first)return resolve(true)
            if(++attempts>=120)return resolve(false)
            requestAnimationFrame(check)
          }
          requestAnimationFrame(check)
        })
      })
      assert.ok(changed,'实时波形应随麦克风输入变化')
      await page.locator('.mc-lines').filter({hasText:'测试方案'}).waitFor({timeout:17000})
      await page.bringToFront()
      await page.locator('.mc-capture').screenshot({path:out+'/meeting-'+method+'.png'})
      await button('结束并整理纪要').click()
      await verifyMinutes(page)
      assert.deepEqual([...new Set(packets)],[method])
      assert.deepEqual(errors,[])
      console.log('PASS',method,'Chrome 实际采集到结束')
    }catch(e){
      console.log('capture error',method,(await page.locator('.mc-capture').innerText().catch(()=>'' )).slice(0,280),packets,errors)
      throw e
    }finally{await browser.close()}
  }
})
