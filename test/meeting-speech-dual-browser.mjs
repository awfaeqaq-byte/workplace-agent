// Two synthetic MediaStreams in a disposable Chrome profile. Neither API
// falls back to hardware. The page uses real worklets, HTTP and local ASR.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdir, mkdtempDisposable, readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {withTestWorkbench} from './meeting-server.mjs'

if(process.platform!=='darwin')throw Error('此测试使用 macOS 的中文语音合成。')
await mkdir('.local',{recursive:true})
await using tmp=await mkdtempDisposable('.local/dual-speech-')
async function synth(key,text){
  const aiff=resolve(tmp.path,key+'.aiff'), file=resolve(tmp.path,key+'.wav')
  execFileSync('/usr/bin/say',['-v','Tingting','-r','165','-o',aiff,text])
  execFileSync('/usr/bin/afconvert',['-f','WAVE','-d','LEI16@16000','-c','1',aiff,file])
  const wav=await readFile(file),i=wav.indexOf('data')+8
  assert.ok(i>8)
  let end=i+wav.readUInt32LE(i-4)
  while(end>i&&Math.abs(wav.readInt16LE(end-2))<400)end-=2
  return wav.subarray(i,end).toString('base64')
}
const data={tab:await synth('tab','我们决定采用新的测试方案。'),mic:await synth('mic','我明天下午三点核对库存。')}

await withTestWorkbench(async({p,root,api,btn,clip})=>{
  assert.ok((await api('meetings/speech')).ready,'请先安装本机普通话模型')
  await p.route('**/v1/local/meetings/livekit',r=>r.abort())
  await p.addInitScript(clips=>{
    const state=window.fakeAudio={requests:[],streams:{},mode:'ok',release:null}
    const Worklet=window.AudioWorkletNode
    window.AudioWorkletNode=class extends Worklet{
      constructor(...args){super(...args);state.context=this.context}
    }
    let audio
    const buffers={}
    async function create(source){
      audio??=new AudioContext({sampleRate:16000})
      await audio.resume()
      const output=audio.createMediaStreamDestination()
      buffers[source]=output
      if(source==='tab'){
        const video=document.createElement('canvas').captureStream().getVideoTracks()[0]
        Object.defineProperty(video,'getSettings',{value:()=>({displaySurface:state.mode==='monitor'?'monitor':'browser'})})
        if(state.mode==='silent')output.stream.getAudioTracks()[0].stop()
        output.stream.addTrack(video)
      }
      state.streams[source]=output.stream
      return output.stream
    }
    Object.defineProperty(navigator.mediaDevices,'getDisplayMedia',{value:()=>{
      state.requests.push('tab')
      return create('tab')
    }})
    Object.defineProperty(navigator.mediaDevices,'getUserMedia',{value:async constraints=>{
      state.requests.push('mic')
      state.micConstraints=constraints
      if(state.mode==='deny')throw new DOMException('denied','NotAllowedError')
      if(state.mode==='late')await new Promise(resolve=>{state.release=resolve})
      return create('mic')
    }})
    state.end=(source,emit=true)=>{
      const track=state.streams[source].getAudioTracks()[0]
      track.stop()
      if(emit)track.dispatchEvent(new Event('ended'))
    }
    state.stopped=()=>Object.values(state.streams).every(s=>s.getTracks().every(t=>t.readyState==='ended'))
    state.speak=async(only)=>{
      const nodes=Object.entries(clips).filter(([key])=>!only||only===key).map(([key,clip])=>{
        const pcm=new Int16Array(Uint8Array.from(atob(clip),c=>c.charCodeAt(0)).buffer)
        const node=audio.createBufferSource()
        node.buffer=audio.createBuffer(1,pcm.length,16000)
        node.buffer.getChannelData(0).set(Float32Array.from(pcm,x=>x/32768))
        node.connect(buffers[key])
        return node
      })
      // End both active utterances together, before the ordinary silence
      // threshold, so a missing final flush will lose both transcripts.
      const end=audio.currentTime+0.12+Math.max(...nodes.map(n=>n.buffer.duration))
      await Promise.all(nodes.map(node=>{
        node.start(end-node.buffer.duration)
        return new Promise(resolve=>{node.onended=resolve})
      }))
    }
  },data)
  const packets=[]
  p.on('request',req=>{
    if(req.method()!=='POST'||!req.url().endsWith('/meetings/speech'))return
    const {source,speaker,consent,eventId}=req.postDataJSON()
    packets.push({source,speaker,consent,eventId})
  })
  await p.goto(root+'/#/meeting-desk')
  async function invite(){
    await p.getByRole('button',{name:/共享会议声音/}).click()
    await p.getByLabel(/我已获准将本场/).check()
    await btn('邀请入会').click()
    await p.locator('.mc-ready').waitFor()
  }
  await invite()
  const room=(await api('meetings')).room
  const mic=p.getByRole('checkbox',{name:/同时收录我的麦克风/})
  const consent=p.getByRole('checkbox',{name:/已取得参会人同意/})
  const start=btn('选择会议标签页')
  const stopped=async()=>{
    await start.waitFor()
    assert.ok(await p.evaluate(()=>window.fakeAudio.stopped()))
    assert.equal(await mic.isChecked(),false)
    assert.equal(await consent.isChecked(),false)
  }
  const begin=async(mode='ok',withMic=true)=>{
    await p.evaluate(mode=>{Object.assign(window.fakeAudio,{mode,requests:[],streams:{},release:null})},mode)
    assert.equal(await mic.isChecked(),false)
    if(withMic)await mic.check()
    assert.ok(await start.isDisabled())
    await consent.check()
    await start.click()
    if(mode==='ok')await btn('停止采集').waitFor()
  }
  await consent.check()
  await mic.check()
  assert.ok(await start.isDisabled(),'改变音源后需重新核对同意范围')
  await mic.uncheck()
  await p.setViewportSize({width:360,height:780})
  await clip('meeting-dual-prepare',p.locator('.mc-capture'))
  await p.setViewportSize({width:1350,height:1000})
  await begin('ok',false)
  assert.deepEqual(await p.evaluate(()=>window.fakeAudio.requests),['tab'])
  await p.getByText('等候声音',{exact:true}).waitFor()
  await p.getByText('尚未收到声音',{exact:true}).waitFor({timeout:18000})
  assert.ok(await btn('停止采集').isVisible())
  assert.equal(packets.length,0)
  await clip('meeting-silent-tab',p.locator('.mc-capture'))
  await p.evaluate(()=>{window.fakeAudio.streams.tab.getAudioTracks()[0].enabled=false})
  await p.getByText('音轨暂不可用',{exact:true}).waitFor()
  await p.evaluate(()=>{window.fakeAudio.streams.tab.getAudioTracks()[0].enabled=true})
  await p.evaluate(()=>window.fakeAudio.context.suspend())
  await btn('恢复音频处理').click()
  await p.evaluate(()=>{void window.fakeAudio.speak('tab')})
  await p.getByText('收到声音',{exact:true}).waitFor()
  await btn('选错标签页，立即停止').click()
  await stopped()
  assert.equal(packets.length,0,'误选取消时丢弃两路未提交的声音')
  await p.getByText(/若误收了其他内容/).waitFor()
  await p.getByRole('button',{name:/现场听会/}).click()
  await p.evaluate(()=>{window.fakeAudio.mode='deny'})
  await consent.check()
  await btn('开启麦克风').click()
  await p.getByText(/未获麦克风许可/).waitFor()
  await p.getByRole('button',{name:/共享会议声音/}).click()
  for(const invalid of ['monitor','silent','deny']){
    await begin(invalid)
    await p.locator('.mc-capture [role=alert]').waitFor()
    await stopped()
    assert.deepEqual(await p.evaluate(()=>window.fakeAudio.requests),invalid==='deny'?['tab','mic']:['tab'])
  }
  await begin('late')
  await p.waitForFunction(()=>!!window.fakeAudio.release)
  await p.evaluate(()=>window.fakeAudio.end('tab'))
  await stopped()
  await p.evaluate(()=>window.fakeAudio.release())
  await p.waitForFunction(()=>window.fakeAudio.streams.mic&&window.fakeAudio.stopped())
  assert.equal(packets.length,0)
  await begin()
  assert.deepEqual(await p.evaluate(()=>window.fakeAudio.requests),['tab','mic'])
  assert.equal(await p.evaluate(()=>window.fakeAudio.micConstraints.audio.echoCancellation),true)
  assert.equal(await p.locator('.mc-running meter').count(),2)
  await p.setViewportSize({width:360,height:780})
  await clip('meeting-dual',p.locator('.mc-capture'))
  await p.setViewportSize({width:1350,height:1000})
  await p.evaluate(()=>window.fakeAudio.speak())
  assert.equal(packets.length,0,'两路均须尚未达到静音分段阈值')
  assert.ok(await p.evaluate(()=>{window.fakeAudio.end('tab');return window.fakeAudio.stopped()}),'必须同步停止另一路')
  await stopped()
  const lines=(await api('meetings/transcript/'+room.id)).lines
  assert.deepEqual(lines.map(l=>l.source).sort(),['mic','tab'])
  assert.match(lines.find(l=>l.source==='tab').text,/测试方案/)
  assert.match(lines.find(l=>l.source==='mic').text,/库存/)
  assert.ok(lines.every(l=>!l.speaker&&!l.reviewed))
  assert.ok(packets.every(q=>q.consent&&!q.speaker))
  assert.equal(new Set(packets.map(q=>q.eventId)).size,2)
  assert.equal((await api('live')).jobs.length,0)
  await begin()
  await p.evaluate(()=>window.fakeAudio.end('mic',false))
  await stopped()
  await p.getByText(/麦克风已断开/).waitFor()
  await begin()
  await p.evaluate(()=>window.dispatchEvent(new Event('offline')))
  assert.ok(await p.evaluate(()=>window.fakeAudio.stopped()),'断网时应立即关掉两路音轨')
  await btn('重新连接').click()
  await stopped()
  assert.equal(packets.length,2)
  await begin()
  await p.evaluate(()=>window.fakeAudio.speak('mic'))
  await btn('停止收录麦克风').click()
  assert.deepEqual(await p.evaluate(()=>Object.values(window.fakeAudio.streams).map(s=>s.getAudioTracks()[0].readyState)),['live','ended'])
  assert.equal(await p.locator('.mc-running meter').count(),1)
  await p.evaluate(()=>window.fakeAudio.speak('tab'))
  await btn('停止采集').click()
  await stopped()
  assert.deepEqual(packets.slice(2).map(q=>q.source),['mic','tab'])
  await begin()
  await p.evaluate(()=>window.fakeAudio.speak())
  assert.equal(packets.length,4)
  await btn('结束并整理纪要').click()
  await p.locator('.mm').filter({hasText:'测试方案'}).waitFor()
  const raw=await p.getByLabel('会议原文',{exact:true}).inputValue()
  assert.equal((raw.match(/测试方案/g)??[]).length,3)
  assert.equal((raw.match(/库存/g)??[]).length,3)
  assert.equal(packets.length,6)
  assert.ok(await p.evaluate(()=>window.fakeAudio.stopped()))
  await invite()
  await begin()
  await btn('撤销会议授权').click()
  await p.evaluate(()=>{void window.fakeAudio.speak()})
  await p.waitForFunction(()=>[...document.querySelectorAll('.mc-running meter')].some(m=>m.value>0))
  await btn('确认撤销并暂停提醒').click()
  await btn('邀请入会').waitFor()
  assert.equal((await api('meetings')).room.state,'revoked')
  assert.equal(packets.length,6,'撤销授权必须丢弃两路缓冲')
  assert.ok(await p.evaluate(()=>window.fakeAudio.stopped()))
  console.log('PASS 标签页和麦克风分别授权、并行转写、设备中断、迟到授权、断网和双路尾段收齐。没有请求真实设备。')
})
