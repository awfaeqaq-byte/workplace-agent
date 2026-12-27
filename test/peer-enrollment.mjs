// Run after the UI build. Only a temporary local hub is used. Model, DNS,
// privileged SSH, system clipboard and the default browser stay out of this test.
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {once} from 'node:events'
import {mkdtempDisposable,readFile,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {syncBuiltinESMExports} from 'node:module'
import childProcess from 'node:child_process'
import dns from 'node:dns/promises'
import https from 'node:https'
import http from 'node:http'
import {chromium} from 'playwright'
import {openHub} from '../server/peers/hub.ts'

await using tmp=await mkdtempDisposable(join(tmpdir(),'nexus-group-ui-'))
const hub=openHub(join(tmp.path,'hub'))
hub.server.listen(0,'127.0.0.1')
await once(hub.server,'listening')
const origin='https://group.example.org'
const calls=[]
const originals={execFile:childProcess.execFile,lookup:dns.lookup,request:https.request}
const reset=()=>{
  childProcess.execFile=originals.execFile
  dns.lookup=originals.lookup
  https.request=originals.request
  syncBuiltinESMExports()
}
for(const key of Object.keys(process.env))if(key.startsWith('NEXUS_')&&key!=='NEXUS_UI_DIR')delete process.env[key]
process.env.NEXUS_UI_DIR??='dist'
Object.assign(process.env,{NEXUS_DATA_DIR:join(tmp.path,'db'),NEXUS_CODEX_CHAT:'1',
  NEXUS_CODEX_BIN:join(tmp.path,'no-codex'),NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LIVE_MODEL:'0'})

let db,app,browser
try{
  // Only capture the admin adapter's SSH runner, not PostgreSQL's execFile.
  childProcess.execFile=(bin,args,options,callback)=>{
    assert.equal(bin,'/usr/bin/ssh')
    assert.equal(options.shell,false)
    assert.equal(args.at(-2),'ubuntu@192.0.2.10')
    assert.match(args.at(-1),/hub-cli\.ts invite teammate$/)
    calls.push('teammate')
    callback(null,{stdout:hub.invite('teammate')+'\n'})
  }
  syncBuiltinESMExports()
  const {deviceHash}=await import('../server/peers/admin.ts')
  reset()
  const {openCluster,localRoot}=await import('../server/postgres.ts')
  const {initSchema}=await import('../server/store.ts')
  const {createApi}=await import('../server/api.ts')
  db=await openCluster()
  await initSchema(db.pool)
  app=await createApi(db.pool,0)
  const base=await app.listen({host:'127.0.0.1',port:0})
  browser=await chromium.launch({channel:'chrome'}).catch(()=>chromium.launch())
  dns.lookup=async host=>{
    assert.equal(host,'group.example.org')
    return [{family:4,address:'93.184.216.34'}]
  }
  https.request=(url,options,cb)=>{
    assert.equal(url.origin,origin)
    return http.request({host:'127.0.0.1',port:hub.server.address().port,path:url.pathname,
      method:options.method,headers:options.headers,signal:options.signal},cb)
  }
  syncBuiltinESMExports()
  const errors=[]
  const pageFor=async width=>{
    const ctx=await browser.newContext({viewport:{width,height:820},serviceWorkers:'block'})
    await ctx.addInitScript(()=>{
      Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.testCopy=text}}})
    })
    const page=await ctx.newPage()
    page.setDefaultTimeout(7000)
    page.on('pageerror',e=>errors.push(e.message))
    await page.route('**/*',route=>new URL(route.request().url()).origin===base?route.continue():route.abort())
    const pair=randomBytes(24).toString('hex')
    await writeFile(join(localRoot,'.codex-pair-'+pair),'',{mode:0o600,flag:'wx'})
    await page.goto(base+'/codex-pair/'+pair+'?to=peers')
    const button=name=>page.getByRole('button',{name,exact:true})
    const paste=async text=>page.getByLabel('中继地址').evaluate((el,text)=>{
      const data=new DataTransfer()
      data.setData('text/plain',text)
      el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}))
    },text)
    return {page,button,paste}
  }
  const a=await pageFor(1340)
  await a.page.goto(base+'/#/today')
  await a.page.getByRole('link',{name:'小组管家',exact:true}).click()
  assert(await a.button('加入小组').isDisabled())
  await a.paste(origin+'\n'+hub.invite('operator'))
  await a.button('加入小组').click()
  await a.page.getByText('已加入 · operator').waitFor()
  assert.equal(await a.button('邀请队友').count(),0)
  const device=JSON.parse(await readFile(join(localRoot,'peer-device.json'),'utf8'))
  await writeFile(join(localRoot,'peer-admin.json'),JSON.stringify({origin,host:'192.0.2.10',member:'operator',
    deviceHash:deviceHash(device)}),{mode:0o600,flag:'wx'})
  await a.button('刷新小组').click()
  await a.button('邀请队友').click()
  await a.page.getByLabel('队友代号').fill('operator')
  assert(await a.button('预览邀请').isDisabled())
  await a.page.getByLabel('队友代号').fill('teammate')
  await a.button('预览邀请').click()
  assert.equal(calls.length,0)
  await a.button('确认生成邀请码').click()
  await a.button('复制邀请').click()
  await a.button('已复制邀请').waitFor()
  const copied=await a.page.evaluate(()=>window.testCopy)
  assert(copied.startsWith(origin+'\n')&&copied.length===origin.length+33)
  assert.equal(calls.length,1)
  await a.button('关闭邀请').click()
  assert(!(await a.page.locator('body').textContent()).includes(copied.slice(-32)))
  assert(!await a.page.evaluate(code=>JSON.stringify([localStorage,sessionStorage,location.href]).includes(code),copied.slice(-32)))
  assert(!(await readFile(join(localRoot,'peer-device.json'),'utf8')).includes(copied.slice(-32)))
  console.log('PASS 侧栏进入、首次粘贴加入、设备授权、预览不发码、确认后生成一次、复制与关闭清除')
  await a.button('解绑本机管家').click()
  await a.button('确认解绑').click()
  await a.button('加入小组').waitFor()
  await a.page.context().close()
  const b=await pageFor(360)
  await b.paste(copied)
  assert.equal(await b.page.getByLabel('中继地址').inputValue(),origin)
  await b.button('加入小组').click()
  await b.page.getByText('已加入 · teammate').waitFor()
  assert.equal(await b.button('邀请队友').count(),0)
  assert.equal(calls.length,1)
  assert(await b.page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  await b.page.reload()
  await b.page.getByText('已加入 · teammate').waitFor()
  assert.equal(await b.button('邀请队友').count(),0)
  assert.deepEqual(errors,[])
  console.log('PASS 新浏览器 360px 两行邀请加入、刷新保留身份、未继承管理员权限')
}finally{
  reset()
  await browser?.close()
  await app?.close()
  await db?.stop()
  await hub.close()
}
