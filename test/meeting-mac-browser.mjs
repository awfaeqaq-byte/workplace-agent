// Uses the real client and streaming server with a synthetic helper. No OS audio capture.
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {mkdir, mkdtempDisposable, writeFile} from 'node:fs/promises'
import {resolve, relative, join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import Fastify from 'fastify'
import serve from '@fastify/static'
import react from '@vitejs/plugin-react'
import {build} from 'vite'
import {chromium} from 'playwright'
import {registerMacAudio} from '../server/meetings/mac-audio.ts'
import {parseTargets} from '../server/meetings/mac-audio-stream.ts'
import {speechStatus,transcribeSpeech,closeSpeech} from '../server/meetings/speech.ts'

async function run(){
  await mkdir('.local/speech-review',{recursive:true})
  await using scratch=await mkdtempDisposable('.local/speech-review/native-')
  const dir=resolve(scratch.path)
  const id=randomUUID()
  const src=relative(dir,resolve('src')).replaceAll('\\','/')
  await writeFile(join(dir,'index.html'),'<meta name="viewport" content="width=device-width"><div id="root"></div><script type="module" src="/test.tsx"></script>')
  await writeFile(join(dir,'test.tsx'),`
    import {createRoot} from "react-dom/client"
    import {createRef} from "react"
    import MacMeetingAudio from "${src}/MacMeetingAudio.tsx"
    import "${src}/base.css"
    import "${src}/meeting-desk.css"
    const capture=createRef()
    const root=createRoot(document.getElementById('root'))
    window.finish=()=>capture.current.finish()
    window.leave=()=>root.unmount()
    root.render(<MacMeetingAudio ref={capture} roomId="${id}" sessionRev={1} refresh={()=>{}}/>)
  `)
  await build({root:dir,configFile:false,publicDir:false,plugins:[react()],logLevel:'error'})
  const app=Fastify({logger:false,forceCloseConnections:true})
  await app.register(serve,{root:join(dir,'dist')})
  const lines=[]
  const real=speechStatus().ready
  let children=0,launches=0,allowed=true,axAvailable=false
  const stop=registerMacAudio(app,async(req,room)=>{
    if(req.headers['x-session-revision']!=='1'||room!==id||!allowed)throw Object.assign(Error('模拟配对已失效'),{statusCode:403})
    return {id,minutes:true,state:'listening',started:new Date().toISOString(),expires:new Date(Date.now()+60000).toISOString()}
  },async(_req,_id,_event,line)=>lines.push(line),{
    list:async()=>parseTargets(JSON.stringify([{bundle:'us.zoom.xos',pid:7351,launch:1700333300000},
      {bundle:'com.tencent.meeting',pid:7352,launch:1700333300000}])),
    start:(_target,hints)=>{
      launches++
      const mode=hints?(axAvailable?(real?'sample-tencent':'tencent'):'ax-denied'):real?'sample':'tone'
      const child=spawn(process.execPath,['test/meeting-mac-helper.mjs',mode],{stdio:'pipe'})
      children++
      child.once('close',()=>children--)
      return child
    },
    transcribe:real?transcribeSpeech:async()=> '合成声音已收到',tickMs:250,leaseMs:12000
  })
  const url=await app.listen({host:'127.0.0.1',port:0})
  const browser=await chromium.launch({channel:'chrome'}).catch(()=>chromium.launch())
  const errors=[]
  try{
    const ctx=await browser.newContext({viewport:{width:720,height:540},permissions:[],serviceWorkers:'block'})
    await ctx.route('**/*',route=>route.request().url().startsWith(url+'/') ? route.continue() : route.abort())
    const p=await ctx.newPage()
    p.setDefaultTimeout(7000)
    p.on('pageerror',e=>errors.push(e.message))
    await p.addInitScript(()=>{
      for(const key of ['getDisplayMedia','getUserMedia']){
        Object.defineProperty(navigator.mediaDevices,key,{value:()=>{throw Error('Unexpected hardware access')}})
      }
    })
    const btn=name=>p.getByRole('button',{name})
    const prepare=async()=>{
      await btn('查看可用应用').click()
      const consent=p.getByRole('checkbox',{name:/已获参会人许可/})
      await consent.waitFor()
      assert.equal(await consent.isDisabled(),true)
      await btn(/Zoom/).click()
      assert.equal(await btn('确认应用并开始').isDisabled(),true)
      await consent.check()
    }
    const begin=async()=>{
      await prepare()
      await btn('确认应用并开始').click()
      await p.getByText(/正在听会/).waitFor()
    }
    await p.goto(url)
    await prepare()
    assert.equal(launches,0)
    await p.setViewportSize({width:350,height:690})
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    await p.locator('.mac-meeting').screenshot({path:'.local/speech-review/mac-ready.png'})
    await btn('确认应用并开始').click()
    await p.getByText(/已转写 1 段/).waitFor()
    assert.equal(lines[0].source,'mac')
    if(real)assert.match(lines[0].text,/大家如果对我的研究感兴趣/)
    assert.ok(!await p.locator('body').innerText().then(t=>t.includes(lines[0].text)))
    await p.locator('.mac-meeting').screenshot({path:'.local/speech-review/mac-live.png'})
    assert.equal(await p.evaluate(()=>window.finish()),true)
    await btn('查看可用应用').waitFor()
    await btn('查看可用应用').click()
    await btn(/腾讯会议/).click()
    const speaker=p.getByRole('checkbox',{name:/正在讲话/})
    assert.equal(await speaker.isChecked(),false)
    await speaker.check()
    await btn(/Zoom/).click()
    assert.equal(await speaker.count(),0)
    await btn(/腾讯会议/).click()
    assert.equal(await speaker.isChecked(),false)
    await speaker.check()
    await p.getByRole('checkbox',{name:/已获参会人许可/}).check()
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    await btn('确认应用并开始').click()
    await p.getByText(/未获辅助功能/).waitFor()
    await btn('立即暂停').click()
    axAvailable=true
    await btn('查看可用应用').click()
    await btn(/腾讯会议/).click()
    assert.equal(await speaker.isChecked(),false)
    await speaker.check()
    await p.getByRole('checkbox',{name:/已获参会人许可/}).check()
    await btn('确认应用并开始').click()
    await p.getByText(/正在按「正在讲话」/).waitFor()
    await p.getByText(/已转写 1 段/).waitFor()
    assert.equal(lines.at(-1).speaker,'林岚')
    if(real)assert.match(lines.at(-1).text,/大家如果对我的研究感兴趣/)
    assert.doesNotMatch(await p.locator('.mac-meeting').innerText(),/林岚|张明/)
    assert.equal(await p.evaluate(()=>window.finish()),true)
    await btn('查看可用应用').waitFor()
    await begin()
    await btn('立即暂停').click()
    await btn('查看可用应用').waitFor()
    await begin()
    await p.evaluate(()=>window.dispatchEvent(new Event('offline')))
    await p.getByText(/连接已断开/).waitFor()
    await begin()
    allowed=false
    await p.getByText(/页面或本场授权已失效/).waitFor()
    allowed=true
    await begin()
    await p.evaluate(()=>window.leave())
    for(let n=0;n<50&&children;n++)await wait(25)
    assert.equal(children,0)
    assert.equal(launches,7)
    assert.deepEqual(errors,[])
    console.log('Mac 听会页面回放通过。模拟腾讯会议发言人匹配、缺少权限、应用选择、确认、暂停、断网、撤权和离页均按预期。'+
      (real?'使用真实本机模型和公开普通话样音。':'仅使用模拟转写。')+'未启动原生采集。')
  }finally{
    await stop(id)
    await browser.close()
    await app.close()
    closeSpeech()
  }
}
await run()
