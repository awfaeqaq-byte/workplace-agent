// Build first. The browser gets an empty profile, a temporary API/PG instance
// and a loopback-only transport. Do not point this script at a running service.
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {createServer} from 'node:net'
import {access,mkdtemp,rm,symlink} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {chromium} from 'playwright'
import {openSource,sourceRoot} from './fixtures/live-http-source.ts'

const root=process.cwd(),build=resolve(process.env.NEXUS_UI_DIR??'dist')
await access(join(build,'index.html'))
const dir=await mkdtemp(join(tmpdir(),'nexus-source-ui-'))
for(const key of Object.keys(process.env))if(key.startsWith('NEXUS_'))delete process.env[key]
Object.assign(process.env,{NEXUS_DATA_DIR:join(dir,'data'),NEXUS_UI_DIR:'dist',NEXUS_LIVE_MODEL:'0',
  NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LOCAL_EVAL:'0',NEXUS_LOCAL_REVIEW:'0'})
let db,app,browser,http
try{
  await symlink(build,join(dir,'dist'),'dir')
  process.chdir(dir)
  const {localRoot,openCluster}=await import('../server/postgres.ts')
  const {initSchema}=await import('../server/store.ts')
  const {createApi}=await import('../server/api.ts')
  const {network}=await import('../server/live/sources.ts')
  assert.equal(localRoot,join(dir,'data'))
  http=await openSource()
  Object.assign(network,http.network)
  const reserve=createServer().listen(0,'127.0.0.1')
  await once(reserve,'listening')
  const {port}=reserve.address()
  await new Promise(resolve=>reserve.close(resolve))
  db=await openCluster()
  await initSchema(db.pool)
  app=await createApi(db.pool,port)
  const base=await app.listen({host:'127.0.0.1',port})
  const args=['--disable-background-networking','--disable-component-update','--disable-sync',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']
  browser=await chromium.launch({channel:'chrome',args}).catch(()=>chromium.launch({args}))
  const ctx=await browser.newContext({locale:'zh-CN',serviceWorkers:'block'})
  const errors=[],external=[]
  await ctx.route('**/*',route=>{
    if(new URL(route.request().url()).origin===base)return route.continue()
    external.push(new URL(route.request().url()).origin)
    return route.abort()
  })
  const session=await ctx.request.get(base+'/v1/session')
  assert.equal(session.status(),200)
  const headers={'x-session-revision':String((await session.json()).rev)}
  const csv=value=>'产线,良品率\n'+'A12,98%\n'.repeat(500)+'A12,'+value+'%'
  const input={goal:'跟踪产线良品率低于95%',notes:'',urls:[sourceRoot+'/main',sourceRoot+'/second'],query:'',everyMinutes:60}
  http.replies.set('/main',{body:csv(91)})
  http.replies.set('/second',{body:csv(99)})
  const created=await ctx.request.post(base+'/v1/live',{headers,data:{op:'create',input}})
  assert.equal(created.status(),200,await created.text())
  async function until(predicate){
    for(let i=0;i<125;i++){
      const response=await ctx.request.get(base+'/v1/live',{headers})
      assert.equal(response.status(),200)
      const {jobs}=await response.json()
      assert.equal(jobs.length,1)
      if(predicate(jobs[0]))return jobs[0]
      await wait(80)
    }
    assert.fail('后台未按时完成公开来源读取')
  }
  const page=await ctx.newPage()
  page.setDefaultTimeout(12_000)
  page.on('pageerror',e=>errors.push(e.message))
  const first=await until(j=>j.status==='active'&&j.runs.length===1)
  await page.goto(base+'/#/live')
  const result=page.locator('.live-results')
  const metric=result.locator('.live-metric')
  const retry=()=>page.getByRole('button',{name:'立即复查',exact:true}).click()
  await metric.getByText('91%',{exact:true}).waitFor()
  assert.equal(await metric.count(),1)
  const evidence=result.locator('.live-source')
  assert.equal(await evidence.count(),2)
  for(const i of [0,1])assert.match(await evidence.nth(i).locator('summary').innerText(),new RegExp('指定来源 '+(i+1)))
  await evidence.first().locator('summary').click()
  assert.equal(await evidence.first().locator('blockquote').textContent(),csv(91))
  await evidence.first().locator('summary').click()
  console.log('PASS 真实浏览器显示 501 行完整依据及 91% 末行，两个同站来源可区分。')
  http.replies.set('/main',{status:503,body:'维护中的内部代号'})
  await retry()
  const failed=await until(j=>j.status==='failed')
  assert.deepEqual(failed.runs,first.runs)
  await page.reload()
  await page.locator('.live-error').filter({hasText:/指定来源 1.*503/}).waitFor()
  await result.getByRole('heading',{name:'最近一次完成的调查'}).waitFor()
  assert.equal(await metric.locator('strong').innerText(),'91%')
  assert.doesNotMatch(await page.locator('body').innerText(),/维护中的内部代号/)
  for(const width of [390,1280]){
    await page.setViewportSize({width,height:850})
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'横向溢出 '+width)
  }
  console.log('PASS 503 在刷新后仍标出主表失联，91% 明确归于上次完成的调查。')
  http.replies.set('/main',{body:csv(96)})
  await retry()
  const recovered=await until(j=>j.status==='active'&&j.runs.length===2)
  assert.equal(recovered.runs[0].metrics[0].previous,91)
  await result.locator('.live-summary').filter({hasText:/已回到设定范围/}).waitFor()
  assert.equal(await metric.locator('strong').innerText(),'96%')
  assert.match(await metric.innerText(),/上次 91%/)
  assert.equal(await page.locator('.live-error').count(),0)
  assert.equal(http.hits.filter(path=>path==='/main').length,3)
  assert.deepEqual(errors,[])
  assert.deepEqual(external,[])
  console.log('PASS 恢复后本次 96%、上次 91%，旧错误已清除。未访问外部地址。')
}finally{
  await browser?.close()
  await app?.close()
  await db?.stop()
  await http?.close()
  process.chdir(root)
  await rm(dir,{recursive:true,maxRetries:3})
}
