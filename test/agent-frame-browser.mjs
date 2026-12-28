// npm run build && node --test test/agent-frame-browser.mjs
// Real production UI, temporary PostgreSQL, isolated Chromium and no external sites.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {chromium} from 'playwright'
import {setTimeout as wait} from 'node:timers/promises'

test('网页接管 · 真实服务同址刷新后，迟到画面未点中新记录，新画面上直接重试成功',{timeout:40_000},async t=>{
  if(!['darwin','linux'].includes(process.platform)){t.skip('本机隔离浏览器专用');return}
  const dir=await mkdtemp(join(tmpdir(),'nexus-frame-test-'))
  const original=process.env
  process.env={...Object.fromEntries(Object.entries(original).filter(([key])=>!key.startsWith('NEXUS_'))),
    NEXUS_UI_DIR:original.NEXUS_UI_DIR||'dist',NEXUS_DATA_DIR:dir,NEXUS_LIVE_MODEL:'0',NEXUS_DISABLE_LOCAL_MODEL:'1'}
  t.after(()=>{process.env=original})
  let app,db,browser,p,remote,revision=0,hold
  const errors=[],requests=[],delays=[]
  function next(){
    const captured=Promise.withResolvers(),send=Promise.withResolvers()
    const timer=setTimeout(()=>{captured.reject(Error('No frame arrived'));send.resolve()},7500)
    timer.unref()
    const pending={captured,send}
    delays.push(pending)
    hold=pending
    return pending
  }
  try{
    const {openCluster,localRoot}=await import('../server/postgres.ts')
    const {initSchema}=await import('../server/store.ts')
    const {Sandbox}=await import('../server/agent/sandbox.ts')
    const start=Sandbox.prototype.start
    t.mock.method(Sandbox.prototype,'start',async function(){
      const c=await start.call(this)
      await c.setOffline(true)
      c.on('page',page=>{
        remote=page
        void page.route('**/*',route=>{
          const u=new URL(route.request().url())
          if(u.hostname==='start.nexus.test'&&u.pathname==='/'){
            revision++
            return route.fulfill({contentType:'text/html;charset=utf-8',body:'<title>资料</title><a href="/target'+revision+'" style="position:fixed;display:block;inset:0">记录 '+revision+'</a>'})
          }
          if(u.hostname==='start.nexus.test'&&u.pathname.startsWith('/target')){
            requests.push(u.pathname)
            return route.fulfill({contentType:'text/html;charset=utf-8',body:'<title>已选记录</title>已回读'})
          }
          return route.abort()
        })
      })
      return c
    })
    const {createApi}=await import('../server/api.ts')
    assert.equal(localRoot,dir)
    db=await openCluster()
    await initSchema(db.pool)
    app=await createApi(db.pool,0)
    const site=await app.listen({host:'127.0.0.1',port:0})
    const options={headless:true,args:['--disable-background-networking','--disable-component-update','--disable-sync']}
    browser=await chromium.launch(options).catch(()=>chromium.launch({...options,channel:'chrome'}))
    const ctx=await browser.newContext({viewport:{width:1370,height:910},serviceWorkers:'block'})
    await ctx.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url())
      if(url.origin!==site)return route.abort()
      if(hold&&url.pathname==='/v1/workspace/frame'){
        const pending=hold
        hold=undefined
        const response=await route.fetch({maxRedirects:0,timeout:5000})
        const code=response.headers()['x-nexus-frame']
        pending.captured.resolve(code)
        await pending.send.promise
        return route.fulfill({response}).catch(()=>{})
      }
      return route.continue()
    })
    p=await ctx.newPage()
    p.on('pageerror',e=>errors.push(e.message))
    p.setDefaultTimeout(8000)
    await p.goto(site+'/#/desk')
    const button=name=>p.getByRole('button',{name,exact:true}).click()
    await button('接管')
    const screen=p.locator('.ws-screen.interactive canvas')
    await screen.waitFor()
    const old=next()
    const v1=await old.captured.promise
    assert.ok(v1)
    await remote.reload()
    const fresh=next()
    old.send.resolve()
    const v2=await fresh.captured.promise
    assert.notEqual(v1,v2)
    const click=async()=>{
      const result=p.waitForResponse(r=>r.url().endsWith('/v1/workspace/input')&&r.request().postDataJSON().input.type==='click')
      await screen.click()
      return result
    }
    const rejected=await click()
    assert.equal(rejected.request().postDataJSON().frame,v1)
    assert.equal(rejected.status(),409)
    await p.getByText('画面已变化，这次操作已取消。请核对新画面后再操作。').waitFor()
    await wait(300)
    assert.deepEqual(requests,[])
    // Do not manually dismiss the alert or ask for a refresh before retrying.
    const newer=next()
    fresh.send.resolve()
    await newer.captured.promise
    const accepted=await click()
    assert.equal(accepted.request().postDataJSON().frame,v2)
    assert.equal(accepted.status(),200)
    newer.send.resolve()
    for(let i=0;i<60&&!requests.length;i++)await wait(25)
    assert.deepEqual(requests,['/target2'])
    await p.getByText(/画面已变化，这次操作已取消/).waitFor({state:'hidden',timeout:2000})
    assert.deepEqual(errors,[])
  }finally{
    delays.forEach(d=>d.send.resolve())
    await browser?.close()
    await app?.close()
    await db?.stop()
    await rm(dir,{recursive:true,force:true,maxRetries:3})
  }
})
