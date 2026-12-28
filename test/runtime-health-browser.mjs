// Only the database initialized for this process by withTestWorkbench is touched.
import assert from 'node:assert/strict'
import {resolve} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import pg from 'pg'
import {withTestWorkbench} from './meeting-server.mjs'

async function until(condition,label,deadline=12_000){
  const end=performance.now()+deadline
  while(performance.now()<end){
    if(await condition())return
    await wait(120)
  }
  throw Error(label)
}
await withTestWorkbench(async({p,root,btn,api,testDataDir,pairHome,clip,ctx})=>{
  assert.ok(testDataDir.startsWith(resolve('.local/research-db-')))
  process.env.NEXUS_DATA_DIR=testDataDir
  const {localRoot,connection}=await import('../server/postgres.ts')
  assert.equal(localRoot,testDataDir)
  const db=new pg.Client({...await connection(),application_name:'isolated health test'})
  await db.connect()
  const status=async()=>await api('health')
  const report=async()=>(await api('runtime/tasks')).runtime
  const panel=p.getByRole('dialog',{name:'任务进度',exact:true})
  try{
    await pairHome()
    await btn('任务进度').waitFor()
    await until(async()=>(await status()).runtime==='ready','schedulers not ready')
    const info=await status()
    assert.equal(info.workers,2)
    assert.equal('checks' in info,false)
    const baseline=await report()
    assert.equal(baseline.checks.length,8)
    assert.ok(baseline.checks.every(c=>c.state==='ok'&&Object.keys(c).length===2))
    assert.equal((await ctx.request.get(root+'/v1/runtime/tasks')).status(),409)

    const input=p.getByLabel('给管家发消息',{exact:true})
    await input.fill('断线时保留我的草稿')
    // Observe an independent, authenticated stream through a real PG disconnect.
    await p.evaluate(async()=>await new Promise((ready,reject)=>{
      const source=new EventSource('/v1/stream')
      window.wakes=[]
      source.addEventListener('ready',()=>ready(true))
      source.addEventListener('resync',event=>{window.wakes.push(event.data);source.close()})
      source.onerror=()=>{source.close();reject(Error('stream failed'))}
    }))
    const listener=await db.query("SELECT pid FROM pg_stat_activity WHERE query='LISTEN nexus_changes' AND application_name='Nexus workbench'")
    assert.equal(listener.rowCount,1)
    await db.query("SELECT pg_notify('nexus_changes','not-json')")
    await db.query('SELECT pg_terminate_backend($1)',[listener.rows[0].pid])
    await until(async()=>(await report()).checks.find(c=>c.id==='events').state==='retrying','disconnect hidden')
    await p.waitForFunction(()=>window.wakes.length===1)
    assert.deepEqual(await p.evaluate(()=>window.wakes),['{}'])
    await until(async()=>(await status()).runtime==='ready','notification channel did not recover')
    assert.equal(await input.inputValue(),'断线时保留我的草稿')
    // Fail the queue lookup only. Other scheduling and task history must work.
    await db.query('ALTER TABLE studio_watches RENAME COLUMN next_at TO runtime_test_missing')
    try{
      await until(async()=>(await status()).runtime==='degraded','bad queue reported healthy')
      assert.equal((await status()).workers,2)
      const checks=(await report()).checks.filter(c=>c.state!=='ok')
      assert.deepEqual(checks,[{id:'watches',state:'retrying'}])
      assert.equal((await api('session')).runtime,'degraded')
      await p.locator('.nx-task-progress[data-service="degraded"]').waitFor({timeout:23000})
      await btn('任务进度').click()
      const details=panel.locator('.rt-services')
      await details.locator('summary').getByText('持续复算正在重试',{exact:true}).waitFor()
      await details.locator('summary').click()
      assert.equal(await details.locator('li').count(),8)
      assert.doesNotMatch(await details.innerText(),/runtime_test|_at|SQL|postgres/i)
      await clip('runtime-services-retrying',details)
      await p.setViewportSize({width:320,height:690})
      await p.evaluate(()=>document.fonts.ready)
      await clip('runtime-services-compact',details)
      assert.ok(await p.locator('html').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
    }finally{
      await db.query('ALTER TABLE studio_watches RENAME COLUMN runtime_test_missing TO next_at')
    }
    await until(async()=>(await status()).runtime==='ready','queue did not recover')
    await panel.getByText('后台服务正常',{exact:true}).waitFor({timeout:20000})
    assert.equal((await status()).instance,info.instance)
    assert.equal(await panel.locator('.rt-services li').count(),8)
    await p.keyboard.press('Escape')
    await panel.waitFor({state:'hidden'})
    assert.equal(await input.inputValue(),'断线时保留我的草稿')
    console.log('PASS 真实 PostgreSQL 断线后重新订阅，草稿保留。复算队列故障时 2/2 仍在，识别单项异常和恢复，320px 无溢出。')
  }finally{await db.end()}
},{codex:true})
