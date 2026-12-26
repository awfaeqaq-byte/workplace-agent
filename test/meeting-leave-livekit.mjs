// Optional integration with the installed local SFU. Both tabs share one
// disposable workspace. Only a silent synthetic Web Audio input is permitted.
import assert from 'node:assert/strict'
import {createServer} from 'node:net'
import {createSocket} from 'node:dgram'
import {once} from 'node:events'
import {withTestWorkbench} from './meeting-server.mjs'

async function checkPorts(){
  const http=createServer(),udp=createSocket('udp4')
  http.listen(17880,'127.0.0.1')
  await once(http,'listening')
  await new Promise(ok=>http.close(ok))
  udp.bind(17881,'127.0.0.1')
  await once(udp,'listening')
  udp.close()
}
const click=(page,name)=>page.getByRole('button',{name,exact:true}).click()
const home=page=>page.getByRole('link',{name:'管家主页',exact:true}).click()
const stopped=page=>page.waitForFunction(()=>window.mics.length>0&&window.mics.every(t=>t.readyState==='ended'))
const live=page=>page.evaluate(()=>window.mics.filter(t=>t.readyState==='live').length)
const unload=page=>page.evaluate(()=>!window.dispatchEvent(new Event('beforeunload',{cancelable:true})))
async function cancelReload(page){
  const modal=page.waitForEvent('dialog',{timeout:5000})
  await page.evaluate(()=>{setTimeout(()=>location.reload(),0)})
  const dialog=await modal
  assert.equal(dialog.type(),'beforeunload')
  await dialog.dismiss()
}
async function prepare(page){
  await page.getByRole('checkbox',{name:/已取得参会人同意/}).check()
  await click(page,'打开本机会议室')
}
async function speak(page){
  await page.getByLabel('我的参会姓名').fill('合成发言人')
  await page.getByRole('checkbox',{name:/我同意管家接收并转写/}).check()
  await click(page,'以本人身份开麦')
  await page.getByText('管家已接入你的音轨',{exact:true}).waitFor()
  assert.equal(await live(page),1)
}
await checkPorts()
await withTestWorkbench(async({ctx,p,root,api})=>{
  const errors=[]
  const {room}=await api('meetings',{op:'invite',grant:{consent:true,minutes:true,auto:false}})
  const key='nexus-meeting-audio-'+room.id
  const guest=await ctx.newPage()
  guest.on('pageerror',e=>errors.push(e.message))
  guest.setDefaultTimeout(12000)
  await ctx.addInitScript(()=>{
    window.mics=[]
    Object.defineProperty(navigator.mediaDevices,'getDisplayMedia',{value:()=>Promise.reject(Error('No external audio'))})
    Object.defineProperty(navigator.mediaDevices,'getUserMedia',{value:async info=>{
      if(!info.audio||info.video!==false)throw Error('Unsupported input')
      const audio=new AudioContext()
      await audio.resume()
      const stream=audio.createMediaStreamDestination().stream
      window.mics.push(...stream.getTracks())
      return stream
    }})
  })
  await Promise.all([p,guest].map(page=>page.goto(root+'/#/meeting-desk')))
  await prepare(p)
  await click(p,'请管家入会')
  await p.getByText(/正在等待发言人开麦/).waitFor()
  assert.equal(await unload(p),true)
  await cancelReload(p)
  await prepare(guest)
  await guest.getByText(/已在另一页入会/).waitFor()
  assert.equal(await unload(guest),false,'被动观察管家状态不能拦截离开')
  await speak(guest)
  assert.equal(await unload(guest),true)
  await cancelReload(guest)
  await p.getByText('合成发言人 · 音轨已接入').waitFor()
  await home(guest)
  await guest.getByText(/管家页继续听会/).waitFor()
  await click(guest,'留在此页')
  assert.equal(await live(guest),1)
  await home(guest)
  await click(guest,'停止并离开')
  await stopped(guest)
  await p.getByText(/正在等待发言人开麦/).waitFor()
  assert.equal(await p.evaluate(async key=>(await navigator.locks.query()).held.some(l=>l.name===key),key),true)
  assert.equal((await api('meetings')).room.state,'listening')
  console.log('✓ 发言页单独离开只关闭该页麦克风，管家继续等待参会者')
  await guest.getByRole('link',{name:'会议管家',exact:true}).click()
  await prepare(guest)
  await guest.getByText(/已在另一页入会/).waitFor()
  assert.equal(await live(guest),0)
  await speak(guest)
  await p.getByText('合成发言人 · 音轨已接入').waitFor()
  await home(p)
  await p.getByText(/断开本场各路麦克风/).waitFor()
  await p.keyboard.press('Escape')
  assert.equal(await live(guest),1)
  await home(p)
  await click(p,'停止并离开')
  await p.locator('.meet-desk').waitFor({state:'detached'})
  await stopped(guest)
  await guest.waitForFunction(async key=>!(await navigator.locks.query()).held.some(l=>l.name===key),key)
  await guest.getByText('管家尚未入会',{exact:true}).waitFor()
  assert.equal(await unload(guest),false)
  assert.equal(await live(p),0)
  assert.equal((await api('meetings')).room.state,'listening')
  await p.getByRole('link',{name:'会议管家',exact:true}).click()
  assert.equal(await p.getByRole('checkbox',{name:/已取得参会人同意/}).isChecked(),false)
  assert.equal(await live(guest),0)
  await prepare(p)
  await click(p,'请管家入会')
  await p.getByText(/正在等待发言人开麦/).waitFor()
  await guest.getByText(/已在另一页入会/).waitFor()
  await speak(guest)
  await p.getByText('合成发言人 · 音轨已接入').waitFor()
  const modal=p.waitForEvent('dialog',{timeout:5000})
  const navigation=p.waitForEvent('load',{timeout:12000})
  await p.evaluate(()=>{setTimeout(()=>location.reload(),0)})
  const dialog=await modal
  assert.equal(dialog.type(),'beforeunload')
  await dialog.accept()
  await navigation
  await stopped(guest)
  await guest.getByText('管家尚未入会',{exact:true}).waitFor()
  assert.equal(await p.getByRole('checkbox',{name:/已取得参会人同意/}).isChecked(),false)
  assert.equal(await live(p),0)
  console.log('✓ 取消浏览器刷新不会断线，确认刷新后真实 pagehide 释放发言页音轨')
  assert.deepEqual(errors,[])
})
await checkPorts()
console.log('✓ 管家页离开让所有发言人停麦，释放锁和端口，返回不自动接入')
