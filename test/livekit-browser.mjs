// Real local SFU + Chromium WebRTC. Only the microphones and parent authorization
// are fixtures. Run after node scripts/install-livekit.mjs, with ports 17880/1 free.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {resolve} from 'node:path'
import {createServer} from 'node:net'
import {createSocket} from 'node:dgram'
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
async function speak(page,name){
  const publish=button(page,'以本人身份开麦')
  await page.getByLabel('我的参会姓名').fill(name)
  assert.equal(await publish.isDisabled(),true)
  await page.getByRole('checkbox').check()
  await publish.click()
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
  await button(host,'请管家入会').click()
  await button(host,'停听并离会').waitFor()
  await captureLock(host,true)
  assert.equal(await host.evaluate(()=>window.probe.microphones.length),0)
  await speak(host,'小林')
  await hearing(host,'小林',440)
  await speak(guest,'小周')
  await hearing(host,'小周',750)
  // Independent browser profiles let us independently inspect the two
  // origins' lock managers. Only the listening page claims capture.
  await captureLock(guest,false)
  assert.deepEqual(await guest.evaluate(()=>window.probe.received),{})
  assert.equal(await host.getByText('音轨已接入',{exact:false}).count(),2)
  for(const page of [host,guest])assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
  console.log('✓ 管家只听，两个自愿发言人分别经真实 WebRTC 收到 440 Hz / 750 Hz，发言人未接收其他人音轨')
  if(process.env.NEXUS_LIVEKIT_SHOT)for(const [label,page] of [['host',host],['guest',guest]])await page.screenshot({path:'.local/livekit/'+label+'.png'})
  await button(guest,'关闭麦克风').click()
  await quiet(guest)
  await host.waitForFunction(()=>window.probe.stopped.includes('小周'))
  await hearing(host,'小林',440)
  await button(host,'停听并离会').click()
  await quiet(host)
  await captureLock(host,false)
  await host.waitForFunction(()=>window.probe.stopped.includes('小林'))
  await button(host,'请管家入会').click()
  await button(host,'停听并离会').waitFor()
  await speak(guest,'小周')
  await hearing(host,'小周',750)
  await stop(id)
  await quiet(guest)
  await captureLock(host,false)
  await host.waitForFunction(()=>Object.keys(window.probe.received).length===0)
  await portsFree()
  assert.deepEqual(errors,[])
  console.log('✓ 单人撤回、管家离场、重入和服务端撤权均实测，音轨清理，TCP/UDP 已释放')
}catch(error){
  for(const page of browser?.contexts().flatMap(ctx=>ctx.pages())??[])console.error(await page.locator('body').innerText({timeout:1500}).catch(()=>''),await page.evaluate(()=>window.probe.received).catch(()=>{}),errors)
  throw error
}finally{await browser?.close();await app.close()}
