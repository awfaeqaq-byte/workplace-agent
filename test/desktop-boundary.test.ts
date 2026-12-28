import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import dns from 'node:dns/promises'
import fs from 'node:fs/promises'
import {syncBuiltinESMExports} from 'node:module'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {setImmediate as nextTurn} from 'node:timers/promises'
import fastify from 'fastify'
import {chromium,type Page} from 'playwright'
import {fail,initSchema,type Context} from '../server/store.ts'

function gate(){
  const arrived=Promise.withResolvers<void>(),resume=Promise.withResolvers<void>()
  return {ready:arrived.promise,release:resume.resolve,hold:async()=>{arrived.resolve();await resume.promise}}
}

// Use a private profile, a real Chromium document and a temporary local API.
// Requests never leave the fixture, and no model is started.
test('云电脑 · 换岗时撤回进行中请求的读取权限和未派发的输入',
  {skip:process.platform!=='darwin',timeout:45000},async t=>{
    await using dir=await fs.mkdtempDisposable(join(tmpdir(),'nexus-desk-handoff-'))
    for(const k of Object.keys(process.env))if(k.startsWith('NEXUS_'))delete process.env[k]
    Object.assign(process.env,{NEXUS_DATA_DIR:dir.path,NEXUS_CODEX_CHAT:'1',NEXUS_CODEX_BIN:join(dir.path,'disabled')})
    const {openCluster,localRoot}=await import('../server/postgres.ts')
    const {registerDesktop}=await import('../server/desktop/http.ts')
    const {LocalDesktopBrowser}=await import('../server/desktop/browser.ts')
    assert.equal(localRoot,dir.path)
    const app=fastify(),db=await openCluster()
    const lookup=t.mock.method(dns,'lookup',async()=>[{address:'127.0.0.1',family:4}])
    syncBuiltinESMExports()
    try{
      await initSchema(db.pool)
      let s:Context={tenant:randomUUID(),actor:'director',rev:1}
      await db.pool.query('INSERT INTO sessions(id,actor) VALUES ($1,$2)',[s.tenant,s.actor])
      let page:Page
      const launch=chromium.launchPersistentContext.bind(chromium)
      const root=await fs.realpath(dir.path)
      t.mock.method(chromium,'launchPersistentContext',async(...args:Parameters<typeof launch>)=>{
        assert.ok(args[0].startsWith(root+'/desktops/'))
        assert.equal(args[1]?.headless,true)
        const context=await launch(...args)
        await context.route('**/*',route=>route.fulfill({contentType:'text/html; charset=utf-8',
          body:'<title>核对清单</title><body style="height:300vh">旧岗位交付清单 128</body>'}))
        page=context.pages()[0]
        return context
      })
      const manager=registerDesktop(app,db.pool,async req=>{
        if(req.headers['x-session-revision']!==String(s.rev))fail(409,'身份已更新')
        return s
      },()=>true,'fixture')
      assert.ok(manager)
      const {expire}=manager
      const origin=await app.listen({host:'127.0.0.1',port:0})
      const post=(body:object)=>fetch(origin+'/v1/chat/desktop',{method:'POST',body:JSON.stringify(body),
        headers:{origin,'content-type':'application/json','sec-fetch-site':'same-origin',
          'x-session-revision':String(s.rev),'x-workspace-scope':'fixture'},signal:AbortSignal.timeout(10000)})
      const ok=async(body:object)=>{
        const response=await post(body)
        const result=await response.json()
        assert.equal(response.status,200,JSON.stringify(result))
        return result
      }
      async function openPage(){
        const {ticket}=await ok({op:'state'})
        await ok({op:'open',ticket,confirmed:true,url:'https://screen.example.org/list'})
      }
      async function changeRole(block?:ReturnType<typeof gate>){
        await block?.ready
        const old=s
        s={...old,rev:old.rev+1,actor:old.actor==='lin'?'director':'lin'}
        await db.pool.query('UPDATE sessions SET actor=$1,rev=$2 WHERE id=$3',[s.actor,s.rev,s.tenant])
        const closed=expire(old)
        await nextTurn()
        block?.release()
        await closed
      }
      async function changeDuringFileAccess(path:string,request:object){
        const block=gate()
        const open=fs.open
        const delayed=t.mock.method(fs,'open',async(...args:Parameters<typeof open>)=>{
          if(String(args[0]).endsWith('/'+path))await block.hold()
          return open(...args)
        })
        syncBuiltinESMExports()
        try{
          const response=post(request)
          await changeRole(block)
          const result=await response
          assert.equal(result.status,409)
          assert.equal(result.headers.get('x-nexus-session-stale'),'1')
          return result.text()
        }finally{
          delayed.mock.restore()
          syncBuiltinESMExports()
        }
      }
      await t.test('页面正文已读取但还未返回时切换身份，旧请求拿不到内容',async child=>{
        await openPage()
        const block=gate()
        const read=LocalDesktopBrowser.prototype.read
        child.mock.method(LocalDesktopBrowser.prototype,'read',async function(this:InstanceType<typeof LocalDesktopBrowser>){
          const result=await read.call(this)
          assert.match(result.text,/交付清单/)
          await block.hold()
          return result
        })
        const response=post({op:'read'})
        await changeRole(block)
        const result=await response
        assert.equal(result.status,409)
        assert.equal(result.headers.get('x-nexus-session-stale'),'1')
        assert.doesNotMatch(await result.text(),/交付清单/)
        assert.equal((await ok({op:'state'})).connected,false)
      })
      await t.test('鼠标定位期间换岗，旧画面的滚轮事件不得送达',async child=>{
        await openPage()
        const response=await post({op:'frame'})
        const view=response.headers.get('x-desktop-view')
        assert.ok(view)
        await response.arrayBuffer()
        const block=gate()
        const move=page.mouse.move.bind(page.mouse)
        child.mock.method(page.mouse,'move',async(x:number,y:number)=>{
          await move(x,y)
          await block.hold()
        })
        const wheel=child.mock.method(page.mouse,'wheel')
        const action=post({op:'input',view,input:{kind:'wheel',x:0.4,y:0.6,deltaX:0,deltaY:500}})
        await changeRole(block)
        const result=await action
        assert.equal(wheel.mock.callCount(),0)
        assert.equal(result.status,409)
        assert.equal(result.headers.get('x-nexus-session-stale'),'1')
      })
      await t.test('专属文件只由原岗位重新登录后读取，不交给换岗前仍在等待的请求',async()=>{
        const path='交接记录.csv'
        const base64=Buffer.from('条目,金额\nA,63').toString('base64')
        await ok({op:'import',path,base64})
        const response=await changeDuringFileAccess(path,{op:'file',path})
        assert.ok(!response.includes(base64))
        assert.deepEqual((await ok({op:'state'})).files,[])
        assert.equal((await post({op:'file',path})).status,422)
        await changeRole()
        assert.equal((await ok({op:'file',path})).base64,base64)
      })
      await t.test('换岗时尚未开始写入的导入请求不得留下内容或空文件',async()=>{
        const path='未完成导入.csv'
        const before=(await ok({op:'state'})).files
        await changeDuringFileAccess(path,{op:'import',path,base64:Buffer.from('订单,数量\nA,59').toString('base64')})
        assert.deepEqual((await ok({op:'state'})).files,[])
        await changeRole()
        assert.deepEqual((await ok({op:'state'})).files,before)
      })
    }finally{
      lookup.mock.restore()
      syncBuiltinESMExports()
      await app.close()
      await db.stop()
    }
  })
