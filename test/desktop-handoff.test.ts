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
