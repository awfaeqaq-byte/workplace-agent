import assert from 'node:assert/strict'
import test from 'node:test'
import {BrowserHandoff,HandoffTimeout} from '../server/desktop/handoff.ts'

test('手动交还 · 超时或停止清理令牌，重试不继承权限',async()=>{
  const hold=new BrowserHandoff()
  const checkpoint={gate:'login' as const,cleared:async()=>true}
  const controller=new AbortController()
  const wait=hold.wait(checkpoint,async step=>{assert.equal(step,'awaiting_login')},controller.signal,10)
  await Promise.resolve()
  const before=hold.current!
  assert.ok(before.token)
  await assert.rejects(wait,HandoffTimeout)
  assert.equal(hold.current,undefined)
  const retry=hold.wait(checkpoint,async()=>{},controller.signal)
  await Promise.resolve()
  assert.equal(await hold.resume(before.token,'v',async()=>{}),false)
  controller.abort()
  await assert.rejects(retry,{name:'AbortError'})
  assert.equal(hold.current,undefined)
})

test('手动交还 · 同时点两次只核对一次，核对中取消优先',async()=>{
  const hold=new BrowserHandoff(),controller=new AbortController()
  const gate=Promise.withResolvers<boolean>()
  const wait=hold.wait({gate:'verification',cleared:()=>gate.promise},async()=>{},controller.signal)
  await Promise.resolve()
  const token=hold.current!.token
  assert.equal(hold.acceptingInput,true)
  const resume=hold.resume(token,'v',async()=>{})
  assert.equal(hold.acceptingInput,false)
  assert.equal(await hold.resume(token,'v',async()=>{}),false)
  controller.abort()
  await assert.rejects(wait,{name:'AbortError'})
  gate.resolve(true)
  assert.equal(await resume,false)
})

test('看图授权 · 登录和看图不能互相确认，核对原页面、令牌与当前身份，只消费一次',async()=>{
  const hold=new BrowserHandoff(),controller=new AbortController()
  const ok=async()=>{}
  const login=hold.wait({gate:'login',cleared:async()=>true},ok,controller.signal)
  await Promise.resolve()
  const loginToken=hold.current!.token
  assert.equal(await hold.imageConsent(loginToken,'v',true,ok),false)
  assert.equal(await hold.resume(loginToken,'v',ok),true)
  assert.equal(await login,'v')
  for(const allow of [false,true]){
    const wait=hold.waitForImage('v',async step=>assert.equal(step,'awaiting_image'),controller.signal)
    await Promise.resolve()
    const token=hold.current!.token
    assert.equal(hold.step,'awaiting_image')
    assert.equal(hold.acceptingInput,false)
    assert.equal(await hold.resume(token,'v',ok),false)
    assert.equal(await hold.imageConsent(loginToken,'v',allow,ok),false)
    assert.equal(await hold.imageConsent(token,'other',allow,ok),false)
    await assert.rejects(hold.imageConsent(token,'v',allow,async()=>{throw Error('身份失效')}),/身份失效/)
    const resolve=hold.imageConsent(token,'v',allow,ok)
    assert.equal(await hold.imageConsent(token,'v',!allow,ok),false)
    assert.equal(await resolve,true)
    assert.equal(await wait,allow)
    assert.equal(hold.current,undefined)
    assert.equal(await hold.imageConsent(token,'v',allow,ok),false)
  }
})

test('看图授权 · 超时和取消清除能力，迟到的确认不生效',async()=>{
  const hold=new BrowserHandoff(),controller=new AbortController(),ok=async()=>{}
  await assert.rejects(hold.waitForImage('v',ok,controller.signal,10),e=>e instanceof HandoffTimeout&&e.image)
  assert.equal(hold.current,undefined)
  const pause=hold.waitForImage('v',ok,controller.signal)
  await Promise.resolve()
  const check=Promise.withResolvers<void>()
  const late=hold.imageConsent(hold.current!.token,'v',true,()=>check.promise)
  controller.abort()
  await assert.rejects(pause,{name:'AbortError'})
  check.resolve()
  assert.equal(await late,false)
  assert.equal(hold.current,undefined)
})
