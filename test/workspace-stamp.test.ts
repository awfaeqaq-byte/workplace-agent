import test from 'node:test'
import assert from 'node:assert/strict'
import {workspaceStamp} from '../shared/workspace-stamp.ts'
import {workspaceFetch,bindWorkspace,workspaceOwner,editorMemory,invalidateWorkspace} from '../src/workspace-intent.ts'

test('会话标签 · 区分本地工作区、岗位、版本和团队设备，匿名状态不构造标签',()=>{
  const local={actor:'director',localScope:'A',rev:1}
  const a=workspaceStamp(local)
  const team=workspaceStamp({...local,device:'A'})
  assert.notEqual(a,team)
  assert.notEqual(a,workspaceStamp({...local,rev:2}))
  assert.notEqual(a,workspaceStamp({...local,localScope:'B'}))
  assert.notEqual(team,workspaceStamp({...local,device:'B'}))
  assert.notEqual(a,workspaceStamp({...local,actor:'lin'}))
  assert.equal(workspaceStamp({actor:'guest',rev:0}),'')
})

test('工作区请求 · 保留修订与内容类型，只发到本机 API，身份变化后的旧回复不可见',async t=>{
  let deliver:(value:Response)=>void=()=>{}
  const deferred=new Promise<Response>(ok=>{deliver=ok})
  let calls=0
  t.mock.method(globalThis,'fetch',async(path:string,init:RequestInit)=>{
    calls++
    const headers=new Headers(init.headers)
    if(path==='/v1/session'){
      assert.equal(headers.get('x-workspace-scope'),null)
      return Response.json({})
    }
    assert.equal(path,'/v1/studio')
    assert.equal(headers.get('x-session-revision'),'1')
    assert.equal(headers.get('x-workspace-scope'),'local.A.director.1')
    assert.equal(headers.get('content-type'),'application/json')
    assert.equal(init.redirect,'error')
    return deferred
  })
  bindWorkspace('A','local.A.director.1')
  await assert.rejects(workspaceFetch('https://example.org/v1/studio'))
  await assert.rejects(workspaceFetch('//example.org/v1/studio'))
  const get=workspaceFetch('/v1/studio',{headers:{'x-session-revision':'1','content-type':'application/json'}})
  bindWorkspace('B','local.B.director.1')
  deliver(Response.json({content:'private'}))
  const result=await get
  assert.equal(result.status,409)
  assert.doesNotMatch(await result.text(),/private/)
  invalidateWorkspace()
  assert.equal((await workspaceFetch('/v1/studio')).status,409)
  assert.ok((await workspaceFetch('/v1/session')).ok)
  assert.equal(calls,2)
})

test('编辑草稿 · 本工作区短时恢复，清除、超时、旧回调或换设备后均不可恢复',t=>{
  let now=0
  t.mock.method(Date,'now',()=>now)
  const memory=editorMemory<string>()
  bindWorkspace('A','scope-A')
  const first=workspaceOwner()
  memory.save(first,'草稿')
  now=899999
  assert.equal(memory.read(first),'草稿')
  now++
  assert.equal(memory.read(first),undefined)
  memory.save(first,'second')
  memory.save(first,undefined)
  assert.equal(memory.read(first),undefined)
  memory.save(first,'第三份')
  bindWorkspace('B','scope-B')
  memory.save(first,'旧页面回调')
  assert.equal(memory.read(first),undefined)
  assert.equal(memory.read(workspaceOwner()),undefined)
  bindWorkspace('A','scope-A')
  assert.equal(memory.read(workspaceOwner()),undefined)
})
