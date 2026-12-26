// Real local SFU + Chromium WebRTC. Only the microphones and parent authorization
// are fixtures. Run after node scripts/install-livekit.mjs, with ports 17880/1 free.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {resolve} from 'node:path'
import {createServer} from 'node:net'
import {createSocket} from 'node:dgram'
import {setTimeout as wait} from 'node:timers/promises'
import Fastify from 'fastify'
import {chromium} from 'playwright'
import {build} from 'vite'
import {registerLiveKit} from '../server/meetings/livekit.ts'

const result=await build({configFile:false,logLevel:'silent',publicDir:false,
  define:{'process.env.NODE_ENV':JSON.stringify('production')},
  build:{lib:{entry:resolve('test/livekit-page.jsx'),name:'MeetingTest',formats:['iife']},write:false}})
const assets=(Array.isArray(result)?result[0]:result).output
const js=assets.find(f=>f.type==='chunk').code
const css=assets.find(f=>f.type==='asset'&&f.fileName.endsWith('.css')).source
const app=Fastify(),id=randomUUID(),errors=[]
const rev='7'
const stop=registerLiveKit(app,async(req,target)=>{
  if(req.headers['x-session-revision']!==rev||target!==id)throw Object.assign(Error('会话失效'),{statusCode:403})
  return {id,state:'listening',expires:new Date(Date.now()+120_000).toISOString()}
})
const csp="default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' ws://127.0.0.1:17880 http://127.0.0.1:17880"
app.get('/',async(req,reply)=>reply.header('Content-Security-Policy',csp).type('text/html')
  .send('<!doctype html><html lang="zh-CN"><head><meta name="viewport" content="width=device-width"><meta charset="utf-8"><link rel="stylesheet" href="/test.css"></head><body><div id="root"></div><script src="/test.js"></script></body></html>'))
app.get('/test.js',async(req,reply)=>reply.type('application/javascript').send(js))
app.get('/test.css',async(req,reply)=>reply.type('text/css').send(css))
const base=await app.listen({host:'127.0.0.1',port:0})
const button=(p,name)=>p.getByRole('button',{name,exact:true})
const post=payload=>app.inject({method:'POST',url:'/v1/local/meetings/livekit',
  headers:{host:'127.0.0.1:4223','x-session-revision':rev},payload:{id,...payload}})
const status=async()=>(await post({op:'status'})).json()
let browser
async function portsFree(){
  const signal=createServer(),media=createSocket('udp4')
  await new Promise((ok,no)=>signal.once('error',no).listen(17880,'127.0.0.1',ok))
  await new Promise(ok=>signal.close(ok))
  await new Promise((ok,no)=>media.once('error',no).bind(17881,'127.0.0.1',ok))
  await new Promise(ok=>media.close(ok))
}
async function open(frequency,width){
  const page=await browser.newPage({viewport:{width,height:780}})
  page.setDefaultTimeout(12_000)
  page.on('pageerror',e=>errors.push(e.message))
  page.on('request',req=>{if(!['127.0.0.1'].includes(new URL(req.url()).hostname))errors.push('非本机请求')})
  await page.goto(base+'/?id='+id+'&frequency='+frequency)
  await button(page,'请管家入会').waitFor()
  assert.equal(await page.evaluate(()=>window.probe.microphones.length),0)
  return page
}
async function ask(page,name){
  const publish=button(page,'以本人身份开麦')
  await page.getByLabel('我的参会姓名').fill(name)
  assert.equal(await publish.isDisabled(),true)
  await page.getByRole('checkbox').check()
  await publish.click()
}
async function speak(page,name){
  await ask(page,name)
  await button(page,'关闭麦克风').waitFor()
}
async function hearing(page,name,tone){
  await page.waitForFunction(([speaker,freq])=>Math.abs(window.probe.received[speaker]-freq)<30,[name,tone])
}
async function quiet(page){
  await page.waitForFunction(()=>window.probe.microphones.every(t=>t.readyState==='ended'))
}
async function captureLock(page,held){
  await page.waitForFunction(async([name,present])=>(await navigator.locks.query()).held.some(l=>l.name===name)===present,
    ['nexus-meeting-audio-'+id,held],{timeout:3000})
}
try{
  await portsFree()
  try{browser=await chromium.launch({channel:'chrome'})}catch{browser=await chromium.launch()}
  const host=await open(440,850),guest=await open(750,355)
  assert.equal(await button(guest,'以本人身份开麦').count(),0,'管家到场前不能请求开麦')
  await button(host,'请管家入会').click()
  await button(host,'停听并离会').waitFor()
  await guest.getByText('销售管家 · 已在另一页入会').waitFor()
  assert.equal(await button(guest,'请管家入会').count(),0)
  assert.equal(await host.getByText(/正在听会/).count(),0,'没有接入音轨时不得显示正在听会')
  await captureLock(host,true)
  assert.equal(await host.evaluate(()=>window.probe.microphones.length),0)
  await speak(host,'小林')
  await hearing(host,'小林',440)
  await host.getByText('管家已接入你的音轨').waitFor()
  const lobby=await status()
  assert.deepEqual(lobby,{state:'ready',name:'销售管家',generation:lobby.generation,full:false})
  assert.ok(lobby.generation)
  const holdAck=Promise.withResolvers(),sentAck=Promise.withResolvers()
  await host.route('**/v1/local/meetings/livekit',async route=>{
    if(route.request().postDataJSON().op==='receiving'){
      sentAck.resolve()
      await holdAck.promise
    }
    return route.continue()
  })
  await speak(guest,'小周')
  try{
    await Promise.race([sentAck.promise,wait(3000,null,{ref:false}).then(()=>assert.fail('管家未回报接入'))])
    await guest.getByText(/等待管家确认接入/).waitFor({timeout:1000})
    assert.equal(await guest.getByText('管家已接入你的音轨').count(),0)
  }finally{holdAck.resolve()}
  await hearing(host,'小周',750)
  await guest.getByText('管家已接入你的音轨').waitFor()
  // Independent browser profiles let us independently inspect the two
  // origins' lock managers. Only the listening page claims capture.
  await captureLock(guest,false)
  assert.deepEqual(await guest.evaluate(()=>window.probe.received),{})
  assert.equal(await host.getByText('音轨已接入',{exact:false}).count(),2)
  for(const page of [host,guest])assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
  console.log('✓ 管家只听，两个自愿发言人分别经真实 WebRTC 收到 440 Hz / 750 Hz，发言人未接收其他人音轨')
  if(process.env.NEXUS_LIVEKIT_SHOT)for(const [label,page] of [['host',host],['guest',guest]])await page.screenshot({path:'.local/join-round-check/'+label+'.png'})
  await guest.evaluate(()=>window.probe.microphones.at(-1).stop())
  await guest.getByText(/麦克风已断开或静音/).waitFor({timeout:2500})
  await host.waitForFunction(()=>!window.probe.received['小周'],null,{timeout:3000})
  await guest.getByRole('checkbox').waitFor()
  assert.equal(await guest.getByRole('checkbox').isChecked(),false)
  await speak(guest,'小周')
  await hearing(host,'小周',750)
  await button(guest,'关闭麦克风').click()
  await quiet(guest)
  await host.waitForFunction(()=>!window.probe.received['小周'])
  await hearing(host,'小林',440)
  await guest.getByRole('checkbox').check()
  await button(host,'停听并离会').click()
  await quiet(host)
  await captureLock(host,false)
  await host.waitForFunction(()=>window.probe.stopped.includes('小林'))
  await button(host,'请管家入会').click()
  await button(host,'停听并离会').waitFor()
  const replacement=await status()
  assert.notEqual(replacement.generation,lobby.generation)
  assert.equal((await post({op:'join',generation:lobby.generation,role:'speaker',consent:true,lease:randomUUID(),name:'小周'})).statusCode,409)
  await guest.waitForFunction(()=>document.querySelector('input[type=checkbox]')?.checked===false)
  console.log('✓ 管家到场才允许开麦；发言页等待接入确认；静默掉麦自动退出；管家重入后旧勾选和旧请求均无效')
  await speak(guest,'小周')
  await hearing(host,'小周',750)
  await stop(id)
  await quiet(guest)
  await captureLock(host,false)
  await host.waitForFunction(()=>Object.keys(window.probe.received).length===0)
  await portsFree()
  await button(guest,'请管家入会').waitFor()
  await button(host,'请管家入会').click()
  await button(host,'停听并离会').waitFor()
  // A successful microphone publish without a receiving acknowledgement
  // must not leave a participant speaking into a dead session indefinitely.
  await host.unroute('**/v1/local/meetings/livekit')
  await host.route('**/v1/local/meetings/livekit',route=>{
    if(route.request().postDataJSON().op==='receiving')return route.fulfill({json:{ok:true}})
    return route.continue()
  })
  await speak(guest,'小周')
  await guest.getByText(/管家未能接入你的音轨/).waitFor({timeout:15_000})
  await quiet(guest)
  await host.waitForFunction(()=>!window.probe.received['小周'])
  await host.unroute('**/v1/local/meetings/livekit')
  console.log('✓ 没有收到管家接入确认时，发言页超时自动关闭麦克风')
  await guest.evaluate(()=>{window.probe.hold=true})
  const before=await guest.evaluate(()=>window.probe.microphones.length)
  await ask(guest,'小周')
  await guest.waitForFunction(()=>!!window.probe.release)
  if(process.env.NEXUS_LIVEKIT_PROMPT_TIMEOUT)await guest.getByText(/等待开麦超时/).waitFor({timeout:36_000})
  else await button(guest,'取消开麦').click()
  await guest.evaluate(()=>window.probe.release())
  await guest.waitForFunction(previous=>window.probe.microphones.length===previous+1,before)
  await quiet(guest)
  assert.deepEqual(await host.evaluate(()=>window.probe.received),{})
  // Drop the pagehide/leave request. The SFU's presence check must still
  // discover the missing agent, without waiting for the 24 s lease expiry.
  let lost=false
  await host.route('**/v1/local/meetings/livekit',route=>{
    if(route.request().postDataJSON().op==='leave'){lost=true;return route.abort()}
    return route.continue()
  })
  await button(host,'停听并离会').click()
  await button(guest,'请管家入会').waitFor({timeout:8000})
  assert.equal(lost,true)
  assert.deepEqual(await status(),{state:'idle'})
  await portsFree()
  console.log('✓ '+(process.env.NEXUS_LIVEKIT_PROMPT_TIMEOUT?'超时':'取消')+'后迟到的麦克风授权立即终止，离会请求丢失后自动回收，另一页可以重新邀请')
  if(process.env.NEXUS_LIVEKIT_LEASE_TIMEOUT){
    // A transcription tab may stop reaching the workbench while the
    // speaker and a passive status viewer remain online. Neither renews
    // the missing listener's lease. Leave the RTC link itself untouched.
    await host.unroute('**/v1/local/meetings/livekit')
    let skipped=0
    await host.route('**/v1/local/meetings/livekit',route=>{
      if(route.request().postDataJSON().op==='heartbeat'){
        skipped++
        return route.fulfill({json:{ok:true}})
      }
      return route.continue()
    })
    await guest.evaluate(()=>{window.probe.hold=false})
    await button(host,'请管家入会').click()
    await button(host,'停听并离会').waitFor()
    await speak(guest,'小周')
    await guest.getByText('管家已接入你的音轨').waitFor()
    const until=Date.now()+30_000
    while(Date.now()<until&&(await status()).state!=='idle')await wait(1000)
    assert.ok(skipped>=2)
    assert.deepEqual(await status(),{state:'idle'})
    await quiet(guest)
    await captureLock(host,false)
    await portsFree()
    console.log('✓ 管家心跳停止后自动撤席。发言页在线和持续状态查询均没有代替管家续租')
  }
  assert.deepEqual(errors,[])
  console.log('✓ 单人撤回、管家离场、重入和服务端撤权均实测，音轨清理，TCP/UDP 已释放')
}catch(error){
  for(const page of browser?.contexts().flatMap(ctx=>ctx.pages())??[])console.error(await page.locator('body').innerText({timeout:1500}).catch(()=>''),await page.evaluate(()=>window.probe.received).catch(()=>{}),errors)
  throw error
}finally{await browser?.close();await app.close()}
