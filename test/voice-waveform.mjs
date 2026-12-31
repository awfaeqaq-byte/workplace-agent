import assert from 'node:assert/strict'
import {mkdtempDisposable,writeFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {chromium} from 'playwright'
import react from '@vitejs/plugin-react'
import {build} from 'vite'

await using scratch=await mkdtempDisposable('.local/voice-waveform-')
const entry=resolve(scratch.path,'fixture.tsx')
const component=resolve('src/VoiceWaveform.tsx').replaceAll('\\','/')
const styles=resolve('src/meeting-media.css').replaceAll('\\','/')
await writeFile(entry,`
  import {createRoot} from 'react-dom/client'
  import {useState} from 'react'
  import {VoiceWaveform} from '${component}'
  import '${styles}'
  const audio=new AudioContext()
  const destination=audio.createMediaStreamDestination()
  const oscillator=audio.createOscillator()
  const gain=audio.createGain()
  gain.gain.value=0
  oscillator.connect(gain);gain.connect(destination);oscillator.start()
  const track=destination.stream.getAudioTracks()[0]
  window.micRequests=0
  Object.defineProperty(navigator,'mediaDevices',{configurable:true,value:{getUserMedia:()=>{
    window.micRequests++
    return Promise.reject(Error('不应申请麦克风'))
  }}})
  window.startAudio=()=>audio.resume()
  window.setVolume=value=>gain.gain.setTargetAtTime(value,audio.currentTime,.015)
  function Fixture(){
    const [active,setActive]=useState(true)
    window.stopWave=()=>setActive(false)
    return <VoiceWaveform audio={audio} track={track} active={active}/>
  }
  createRoot(document.getElementById('root')).render(<Fixture/>)
`)
const result=await build({configFile:false,publicDir:false,logLevel:'silent',plugins:[react()],
  define:{'process.env.NODE_ENV':JSON.stringify('production')},
  build:{lib:{entry,name:'VoiceWaveformFixture',formats:['iife']},write:false}})
const assets=(Array.isArray(result)?result[0]:result).output
const js=assets.find(file=>file.type==='chunk').code
const css=assets.find(file=>file.type==='asset'&&file.fileName.endsWith('.css'))?.source??''
const browser=await chromium.launch({channel:'chrome',headless:true}).catch(()=>chromium.launch({headless:true}))
const page=await browser.newPage()
const errors=[]
page.on('pageerror',error=>errors.push(error.message))
const pixels=()=>page.locator('.mc-voice-wave').evaluate(canvas=>canvas.toDataURL())
try{
  await page.setContent('<div id="root"></div>')
  await page.addScriptTag({content:js})
  await page.addStyleTag({content:css})
  await page.locator('.mc-voice-wave').waitFor({timeout:5000})
  await page.evaluate(()=>window.startAudio())
  await page.waitForTimeout(220)
  const quiet=await pixels()
  await page.evaluate(()=>window.setVolume(.35))
  await page.waitForFunction(previous=>document.querySelector('.mc-voice-wave').toDataURL()!==previous,quiet,{timeout:3000})
  assert.notEqual(await pixels(),quiet)
  assert.equal(await page.evaluate(()=>window.micRequests),0)
  assert.equal(await page.locator('.mc-voice-wave').getAttribute('data-active'),'true')
  await page.evaluate(()=>{window.setVolume(0);window.stopWave()})
  assert.equal(await page.locator('.mc-voice-wave').getAttribute('data-active'),'false')
  const stopping=await pixels()
  await page.waitForTimeout(70)
  assert.notEqual(await pixels(),stopping)
  await page.waitForTimeout(700)
  const stopped=await pixels()
  await page.waitForTimeout(100)
  assert.equal(await pixels(),stopped)
  await page.evaluate(()=>document.documentElement.style.setProperty('--accent','rgb(12, 34, 56)'))
  assert.equal(await page.locator('.mc-voice-wave').evaluate(canvas=>getComputedStyle(canvas).color),'rgb(12, 34, 56)')
  await page.evaluate(()=>document.documentElement.style.setProperty('--accent','rgb(65, 43, 21)'))
  assert.equal(await page.locator('.mc-voice-wave').evaluate(canvas=>getComputedStyle(canvas).color),'rgb(65, 43, 21)')
  assert.deepEqual(errors,[])
  console.log('PASS 实时音量驱动、零权限申请、停止平滑回收、主题变量继承')
}finally{await browser.close()}
