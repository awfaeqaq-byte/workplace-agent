// Real meeting desk, audio worklet, streaming HTTP and in-memory meeting.
// Only the database, native helper, microphone and speech decoder are simulated.
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {copyFile,mkdtempDisposable,writeFile} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import Fastify from 'fastify'
import serve from '@fastify/static'
import react from '@vitejs/plugin-react'
import {build} from 'vite'
import {chromium} from 'playwright'
import {registerMeetings} from '../server/meetings/http.ts'

const remote='我们决定采用新的测试方案。', local='我明天下午三点核对库存。'
const mac='/v1/chat/meeting-mac-audio'
await using tmp=await mkdtempDisposable('test/fixtures/mac-dual-')
const root=resolve(tmp.path)
await writeFile(join(root,'index.html'),`<div id="root"></div><script type="module">
  import {createElement} from 'react'
  import {createRoot} from 'react-dom/client'
  import {MeetingDesk} from '../../../src/MeetingDesk.tsx'
  import '../../../src/base.css'
  createRoot(document.getElementById('root')).render(createElement(MeetingDesk,{actor:'lin',sessionRev:1}))
</script>`)
await build({root,configFile:false,publicDir:false,plugins:[react()],logLevel:'error'})
await copyFile('public/meeting-audio.js',join(root,'dist/meeting-audio.js'))

const app=Fastify({forceCloseConnections:true})
await app.register(serve,{root:join(root,'dist')})
app.get('/v1/live',async()=>({jobs:[]}))
const query=async sql=>{
  if(sql.startsWith('SELECT actor,rev'))return {rowCount:1,rows:[{actor:'lin',rev:1}]}
  assert.match(sql,/^(BEGIN|COMMIT|ROLLBACK|SET LOCAL ROLE|SELECT set_config)/)
  return {rows:[]}
}
const pool={connect:async()=>({query,release:()=>{}})}
let mode='tail',closed
const decoded=[]
await registerMeetings(app,pool,async()=>({actor:'lin',tenant:'test',rev:1}),req=>req.url===mac,undefined,undefined,{
  status:()=>({ready:true,model:'模拟识别',detail:''}),
  list:async()=>[{bundle:'com.tencent.meeting',name:'腾讯会议',pid:7352,launch:1700333300000}],
  start:(target,hints)=>{
    assert.equal(target.bundle,'com.tencent.meeting')
    assert.equal(hints,true,'腾讯会议默认匹配发言人，与是否收录麦克风无关')
    const child=spawn(process.execPath,['test/meeting-mac-helper.mjs',mode],{stdio:'pipe',env:{}})
    closed=once(child,'close')
    return child
  },
  transcribe:async pcm=>{
    // The helper's tone peaks at 5000. The synthetic mic is full scale.
    const samples=new Int16Array(pcm.buffer,pcm.byteOffset,pcm.length/2)
    assert.ok(samples.some(x=>x>4000))
    const mic=samples.some(x=>x>10000)
    decoded.push(mic?'mic':'mac')
    return mic?local:remote
  },
  tickMs:250,leaseMs:12000
})
const url=await app.listen({host:'127.0.0.1',port:0})
let browser
try{
  const args=['--use-fake-device-for-media-stream','--mute-audio']
  browser=await chromium.launch({args}).catch(()=>chromium.launch({channel:'chrome',args}))
  const p=await browser.newPage({permissions:[],serviceWorkers:'block'})
  p.setDefaultTimeout(7000)
  const errors=[],packets=[]
  p.on('pageerror',e=>errors.push(e.message))
  p.on('request',req=>{
    if(req.method()==='POST'&&req.url().endsWith('/meetings/speech')){
      const {source,consent,speaker}=req.postDataJSON()
      packets.push({source,consent,speaker})
    }
  })
  await p.route('**/*',route=>route.request().url().startsWith(url+'/')?route.continue():route.abort())
  await p.route(url+'/v1/chat/meeting-minutes',route=>route.fulfill({json:{codex:false,archive:false}}))
  await p.addInitScript(()=>{
    Object.defineProperty(navigator,'platform',{value:'MacIntel'})
    const state=window.fakeMic={requests:[],tracks:[],frames:0,permission:'allow'}
    let audio
    navigator.mediaDevices.getDisplayMedia=()=>{throw Error('不应请求屏幕共享')}
    navigator.mediaDevices.getUserMedia=async constraints=>{
      state.requests.push(constraints)
      if(state.permission==='deny')throw new DOMException('denied','NotAllowedError')
      if(state.permission==='pending')await new Promise(resolve=>{state.grant=resolve})
      audio??=new AudioContext({sampleRate:16000,sinkId:{type:'none'}})
      await audio.resume()
      const out=audio.createMediaStreamDestination()
      const tone=audio.createOscillator()
      tone.connect(out)
      tone.start()
      state.tracks.push(out.stream.getAudioTracks()[0])
      state.frames=0
      return out.stream
    }
    // Wait for three voiced worklet blocks, independent of browser speed.
    const Worklet=window.AudioWorkletNode
    window.AudioWorkletNode=class extends Worklet{
      constructor(...args){
        super(...args)
        this.port.addEventListener('message',({data})=>{
          if(data instanceof Float32Array&&data.some(x=>x>.4))state.frames++
        })
      }
    }
  })
  await p.goto(url)
  const btn=name=>p.getByRole('button',{name,exact:true})
  await p.getByRole('button',{name:/Mac 应用/}).click()
  await p.getByLabel(/我已获准将本场/).check()
  await btn('邀请入会').click()
  const mic=p.getByRole('checkbox',{name:/同时收录我的麦克风/})
  const consent=p.getByRole('checkbox',{name:/已获参会人许可/})
  const start=btn('确认应用并开始')
  const requests=()=>p.evaluate(()=>window.fakeMic.requests)
  const begin=async(withMic=true)=>{
    await btn('查看可用应用').click()
    await p.locator('.mac-choices').getByRole('button',{name:/腾讯会议/}).click()
    assert.equal(await p.locator('.mac-meeting').getByRole('checkbox').count(),2,'只保留可选麦克风和本场许可')
    assert.equal(await mic.isChecked(),false)
    assert.equal(await consent.isChecked(),false)
    if(withMic){
      await consent.check()
      await mic.check()
      assert.ok(await start.isDisabled(),'新增麦克风后须重新确认许可')
    }
    assert.equal(await p.getByRole('checkbox',{name:/已获参会人许可.*发言昵称/}).count(),1)
    await consent.check()
    const [response]=await Promise.all([
      p.waitForResponse(r=>r.url()===url+mac&&r.request().postDataJSON().op==='start'),start.click()
    ])
    assert.equal(response.status(),200)
  }
  const dual=async(resuming=false)=>{
    if(resuming)await btn('继续收音').click()
    else await begin()
    await p.getByText('麦克风正在收音',{exact:true}).waitFor()
    await p.waitForFunction(()=>window.fakeMic.frames>=3)
  }
  const released=async()=>{
    await Promise.race([closed,wait(2500,null,{ref:false}).then(()=>assert.fail('未释放应用采集进程'))])
    assert.ok(await p.evaluate(()=>window.fakeMic.tracks.every(t=>t.readyState==='ended')))
  }
  await begin(false)
  await btn('立即停止并丢弃尾段').click()
  await released()
  mode='idle'
  await begin()
  await btn('取消听会').click()
  await released()
  assert.deepEqual(await requests(),[],'默认只听应用，Mac 确认前不申请麦克风')
  mode='tail'
  await p.evaluate(()=>{window.fakeMic.permission='pending'})
  await begin()
  await p.waitForFunction(()=>!!window.fakeMic.grant)
  await btn('立即停止并丢弃尾段').click()
  await p.evaluate(()=>window.fakeMic.grant())
  await p.waitForFunction(()=>window.fakeMic.tracks[0]?.readyState==='ended')
  await released()
  await p.evaluate(()=>{window.fakeMic.permission='deny'})
  await begin()
  await p.locator('.mc-capture').getByText(/未获麦克风许可/).waitFor()
  assert.ok(await btn('停止并保留尾段').isVisible(),'麦克风被拒绝时，保留已授权的会议应用')
  await btn('立即停止并丢弃尾段').click()
  await released()
  await p.evaluate(()=>{window.fakeMic.permission='allow'})
  await dual()
  await btn('立即停止并丢弃尾段').click()
  await released()
  assert.deepEqual(packets,[],'取消时不得上传麦克风尾段')
  await dual()
  assert.deepEqual(decoded,[],'两路都未到分段阈值，取消的声音也应已丢弃')
  await btn('暂停收音').click()
  await btn('继续收音').waitFor()
  await released()
  const lines=p.locator('.mc-lines')
  await lines.locator(':scope > div').filter({hasText:remote}).getByText(/会议应用/).waitFor()
  await lines.locator(':scope > div').filter({hasText:local}).getByText(/麦克风/).waitFor()
  assert.deepEqual(decoded.toSorted(),['mac','mic'])
  await dual(true)
  await btn('停止收录麦克风').click()
  await p.getByText(/麦克风已关闭 · 只听应用/).waitFor()
  assert.ok(await p.evaluate(()=>window.fakeMic.tracks.at(-1).readyState==='ended'))
  assert.deepEqual(decoded.slice(2),['mic'])
  await btn('暂停收音').click()
  await btn('继续收音').waitFor()
  await released()
  assert.deepEqual(decoded.slice(2),['mic','mac'])
  await p.getByText(/本次已收录 4 段/).waitFor()
  const beforeResume=(await requests()).length
  await btn('继续收音').click()
  await p.getByText(/正在听会 · 腾讯会议/).waitFor()
  assert.equal((await requests()).length,beforeResume,'单独关闭的麦克风不应随应用恢复')
  await btn('停止并保留尾段').click()
  await released()
  await btn('查看可用应用').waitFor()
  assert.deepEqual(decoded.slice(4),['mac'])
  await dual()
  assert.equal(decoded.length,5)
  await btn('结束并生成纪要').click()
  await p.locator('.mm').filter({hasText:'测试方案'}).waitFor()
  await released()
  const raw=await p.getByLabel('会议原文',{exact:true}).inputValue()
  assert.equal(raw.split(remote).length-1,4)
  assert.equal(raw.split(local).length-1,3)
  assert.deepEqual(decoded.slice(5).toSorted(),['mac','mic'])
  assert.deepEqual(packets,Array(3).fill({source:'mic',consent:true,speaker:undefined}))
  const permissions=await requests()
  assert.equal(permissions.length,6)
  assert.ok(permissions.every(c=>!c.video&&c.audio.echoCancellation))
  assert.deepEqual(errors,[])
  console.log('PASS 腾讯会议默认匹配发言人、默认不开麦、拒绝和迟到授权、取消释放、单独关麦、双轨保留尾段和结束纪要。仅使用模拟音频及转写。')
}finally{
  await browser?.close()
  await app.close()
}
