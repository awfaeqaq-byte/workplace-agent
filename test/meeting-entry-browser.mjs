// Isolated workbench. Never enumerate real applications or open audio devices.
import assert from 'node:assert/strict'
import {withTestWorkbench} from './meeting-server.mjs'

await withTestWorkbench(async({p,root,btn})=>{
  const unexpected=[]
  await p.addInitScript(()=>{
    Object.defineProperty(navigator,'platform',{value:'MacIntel'})
    window.mediaRequests=0
    for(const method of ['getUserMedia','getDisplayMedia']){
      Object.defineProperty(navigator.mediaDevices,method,{value:()=>{
        window.mediaRequests++
        throw Error('Unexpected media request')
      }})
    }
  })
  await p.route('**/v1/meetings/speech',route=>route.fulfill({json:{ready:true,model:'fixture',detail:''}}))
  const zoom={name:'Zoom',choice:'zoom',pid:1}
  const tencent={name:'腾讯会议',choice:'tencent',pid:2,speakerHints:true}
  let apps=[zoom,tencent]
  await p.route('**/v1/chat/meeting-mac-audio',route=>{
    const op=route.request().postDataJSON().op
    if(op!=='list'){unexpected.push(op);return route.abort()}
    return route.fulfill({json:{apps}})
  })
  const mic=p.getByRole('checkbox',{name:/同时收录我的麦克风/})
  const app=pid=>p.locator('.mac-choices').getByRole('button',{name:new RegExp('PID '+pid)})
  const entry=async(text,tab=false)=>{
    const input=p.getByLabel('给管家发消息')
    await input.fill(text)
    await input.press('Enter')
    await btn('邀请入会').waitFor()
    assert.equal(p.url(),root+'/#/home')
    assert.ok(await btn('邀请入会').isDisabled())
    const method=tab?/共享会议声音/:/Mac 应用.*腾讯会议/
    assert.equal(await p.getByRole('button',{name:method}).getAttribute('aria-pressed'),'true')
    await p.getByLabel(/我已获准将本场/).check()
    await btn('邀请入会').click()
    if(tab)return
    await btn('查看可用应用').click()
    await app(2).waitFor()
    assert.ok(await btn('确认应用并开始').isDisabled())
  }
  await p.goto(root+'/#/home')
  await entry('现在帮我开启监听腾讯会议')
  assert.equal(await app(2).getAttribute('aria-pressed'),'true')
  assert.equal(await mic.isChecked(),false)
  assert.equal(await p.evaluate(()=>window.mediaRequests),0)
  await btn('结束并生成纪要').click()
  await btn('设置邀请').waitFor()
  await btn('关闭此操作').click()
  await entry('腾讯会议和我的麦克风一起听')
  assert.equal(await mic.isChecked(),true)
  await app(1).click()
  assert.equal(await mic.isChecked(),false)
  await app(2).click()
  assert.equal(await mic.isChecked(),true)
  await mic.uncheck()
  apps=[zoom,tencent,{...tencent,choice:'second',pid:3}]
  await btn('刷新应用').click()
  await app(3).waitFor()
  assert.equal(await app(2).getAttribute('aria-pressed'),'false')
  assert.equal(await app(3).getAttribute('aria-pressed'),'false')
  await app(2).click()
  assert.equal(await mic.isChecked(),false,'手动取消后刷新不能恢复麦克风预选')
  assert.ok(await btn('确认应用并开始').isDisabled())
  await btn('结束并生成纪要').click()
  await btn('设置邀请').waitFor()
  await btn('关闭此操作').click()
  await entry('用网页听会，腾讯会议和我的麦克风一起听',true)
  await mic.waitFor()
  assert.equal(await mic.isChecked(),true)
  assert.ok(await btn('选择会议标签页').isDisabled())
  await btn('结束并生成纪要').click()
  await btn('设置邀请').click()
  await p.getByLabel(/我已获准将本场/).check()
  await btn('邀请入会').click()
  await mic.waitFor()
  assert.equal(await mic.isChecked(),false,'上一场的双路偏好不能带到下一场')
  await btn('结束并生成纪要').click()
  await btn('设置邀请').waitFor()
  assert.equal(await p.evaluate(()=>window.mediaRequests),0)
  assert.deepEqual(unexpected,[])
  console.log('PASS 主页腾讯会议单路、双路、网页、换场、切换应用、多个实例和取消预选。无真实应用、收音或模型调用。')
})
