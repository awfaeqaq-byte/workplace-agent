// One isolated UI, a PostgreSQL workspace, and four real mailbox clients.
// The 200-peer mailbox and 201 handoffs have different limits and permissions.
import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {mkdir,mkdtempDisposable,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {chromium} from 'playwright'
import {peerClient} from '../server/peers/client.ts'
import {openHub} from '../server/peers/hub.ts'
import {workspaceStamp} from '../shared/workspace-stamp.ts'

test('批量小组来信和岗位提醒 · 本机浏览器',{timeout:90_000},async t=>{
  await using temp=await mkdtempDisposable(join(tmpdir(),'nexus-notice-browser-'))
  const hub=openHub(join(temp.path,'hub'))
  const host='127.0.0.1'
  hub.server.listen(0,host)
  await once(hub.server,'listening')
  const port=hub.server.address().port
  const origin='http://'+host+':'+port
  const bin=join(temp.path,'login.cjs')
  await writeFile(bin,'#!'+process.execPath+"\nprocess.exit(process.argv[2]==='login'?0:2)\n",{mode:0o700})
  for(const k of Object.keys(process.env))if(k.startsWith('NEXUS_')&&k!=='NEXUS_UI_DIR')delete process.env[k]
  Object.assign(process.env,{NEXUS_DATA_DIR:join(temp.path,'db'),NEXUS_UI_DIR:process.env.NEXUS_UI_DIR??'dist',
    NEXUS_CODEX_CHAT:'1',NEXUS_CODEX_BIN:bin,NEXUS_PEER_ORIGIN:origin,NEXUS_LIVE_MODEL:'0',NEXUS_DISABLE_LOCAL_MODEL:'1'})
  const {openCluster,localRoot}=await import('../server/postgres.ts')
  const {initSchema}=await import('../server/store.ts')
  const {createApi}=await import('../server/api.ts')
  const clients=[]
  let db,app,browser
  try{
    db=await openCluster()
    const {pool}=db
    await initSchema(pool)
    app=await createApi(pool,0)
    const base=await app.listen({host,port:0})
    browser=await chromium.launch({channel:'chrome'}).catch(()=>chromium.launch())
    const ctx=await browser.newContext({baseURL:base,locale:'zh-CN',permissions:[],serviceWorkers:'block',
      viewport:{width:1400,height:900}})
    const errors=[],writes=[]
    await ctx.route('**/*',route=>{
      const request=route.request(),url=new URL(request.url())
      if(url.origin!==base){errors.push('外部请求');return route.abort()}
      if(request.method()==='POST')writes.push(url.pathname)
      return route.continue()
    })
    const p=await ctx.newPage()
    p.setDefaultTimeout(8500)
    p.on('pageerror',e=>errors.push(e.message))
    const btn=name=>p.getByRole('button',{name,exact:true})
    const session=await (await ctx.request.get('/v1/session')).json()
    assert.equal(session.actor,'director')
    const headers={'x-session-revision':String(session.rev),'x-workspace-scope':workspaceStamp(session)}
    const {rows:[{id:tenant}]}=await pool.query("SELECT id FROM sessions WHERE actor='director'")
    await pool.query("INSERT INTO flows(tenant,scope,body) VALUES($1,'companion-director',$2)",
      [tenant,{entries:[],ignored:[],settings:{quiet:false}}])
    const get=async path=>{
      const result=await ctx.request.get(path,{headers})
      assert.equal(result.status(),200)
      return result.json()
    }
    const peer='/v1/chat/peers'
    const notices='/v1/chat/notices'
    const pair=randomBytes(24).toString('hex')
    await writeFile(join(localRoot,'.codex-pair-'+pair),'',{mode:0o600,flag:'wx'})
    assert.equal((await ctx.request.get('/codex-pair/'+pair,{maxRedirects:0})).status(),303)
    const joined=await ctx.request.post(peer,{headers,data:{op:'join',code:hub.invite('desk')}})
    assert.equal(joined.status(),200)
    await t.test('200 封中继来信在侧栏和任务面板对齐，信箱满时明确拒绝，重连后去掉已撤回项目',async()=>{
      const user={tenant:'fixture',actor:'director',rev:1}
      for(const name of ['north','east','south','west']){
        const path=join(temp.path,name)
        await mkdir(path)
        const client=peerClient(path,origin,async()=>true)
        clients.push(client)
        await client.invoke(user,{op:'join',code:hub.invite(name)})
      }
      const old=randomUUID()
      const ask=(client,id,question)=>client.invoke(user,{op:'ask',id,to:'desk',question})
      await ask(clients[0],old,'最早的一份未处理委托')
      await Promise.all(clients.map(async(client,k)=>{
        for(let n=k===0?1:0;n<50;n++)await ask(client,randomUUID(),'联调来信 '+k+'-'+n)
      }))
      await assert.rejects(ask(clients[0],randomUUID(),'第二百零一封'),{statusCode:429})
      const tasks=await get(peer+'/tasks')
      assert.equal(tasks.items.length,200)
      assert.ok(tasks.items.some(item=>item.id==='peer:'+old))
      assert.doesNotMatch(JSON.stringify(tasks),/最早的|联调来信|第二百/)
      const sum=data=>data.contacts.reduce((n,item)=>n+item.pending,0)
      assert.equal(sum(await get(peer+'/contacts')),200)
      await p.goto('/#/home')
      await p.locator('.pr-more').getByText('另有 50 条待答复').waitFor()
      const input=p.getByRole('textbox',{name:'给管家发消息'})
      await input.fill('谁回复了我？')
      await input.press('Enter')
      const panel=p.getByRole('dialog',{name:'任务进度',exact:true})
      const messages=panel.locator('.rt-list li').filter({hasText:'队友发来问题'})
      await messages.nth(199).waitFor()
      await messages.filter({hasText:old.slice(0,6)}).click()
      await p.locator('.peer-mail article[aria-current=true]').getByText('最早的一份未处理委托').waitFor()
      await btn('关闭此操作').click()
      await new Promise(resolve=>hub.server.close(resolve))
      assert.deepEqual(await get(peer+'/tasks'),{items:[],offline:true})
      await p.evaluate(()=>window.dispatchEvent(new Event('nexus-peers-changed')))
      await btn('重新连接小组').waitFor()
      assert.equal(await p.locator('.pr-row').count(),0)
      hub.server.listen(port,host)
      await once(hub.server,'listening')
      await clients[0].invoke(user,{op:'cancel',id:old})
      await btn('重新连接小组').click()
      await p.locator('.pr-row').first().waitFor()
      assert.equal(sum(await get(peer+'/contacts')),199)
      const fresh=await get(peer+'/tasks')
      assert.equal(fresh.items.length,199)
      assert.ok(!fresh.items.some(row=>row.id==='peer:'+old))
      assert.ok(!writes.includes(peer)&&!writes.includes('/v1/chat/send'))
    })
    await t.test('201 条协作仍能找到最老的待办，翻页不标已读，断网重连和撤回后核对状态',async()=>{
      const job=randomUUID(),old=randomUUID()
      await pool.query("INSERT INTO live_jobs(id,tenant,scope,body) VALUES($1,$2,'live-lin',$3)",
        [job,tenant,{id:job,rev:1,status:'active',goal:'仅发起人可见的原职责',runs:[]}])
      await pool.query(`INSERT INTO live_handoffs(id,tenant,job,source_rev,sender,recipient,question,excerpt,status,expires,updated)
        SELECT CASE WHEN i=0 THEN $3::uuid ELSE gen_random_uuid() END,$1,$2,1,'lin','director','核对来信 '||i,
          '原始资料','pending',now()+interval '1 day',now()-(201-i)*interval '1 minute' FROM generate_series(0,200) i`,
        [tenant,job,old])
      const work=await get('/v1/runtime/tasks')
      const handoffs=work.items.filter(row=>row.source==='handoff')
      assert.equal(handoffs.length,201)
      assert.ok(handoffs.some(row=>row.id==='handoff:'+old))
      await p.setViewportSize({width:390,height:810})
      await p.reload()
      await btn('管家提醒').click()
      const center=p.locator('.nt-center')
      const current=title=>center.getByText(title,{exact:true})
      await current('201 条未读').waitFor()
      assert.equal(await center.locator('.nt-message').count(),60)
      const href='#/handoff?ticket='+old
      const last=center.locator('.nt-message').filter({has:p.locator('a[href="'+href+'"]')})
      assert.equal(await last.count(),0)
      const turn=name=>center.getByRole('button',{name,exact:true}).first()
      assert.equal(await turn('下一页提醒').isVisible(),true,'前 60 条以外的待处理消息没有入口')
      const initial=(await get(notices)).items[0]
      await turn('下一页提醒').click()
      await current('第 2 / 4 页').waitFor()
      await turn('末页提醒').click()
      await last.waitFor()
      assert.equal(await center.locator('.nt-message').count(),21)
      assert.equal((await get(notices)).unread,201)
      assert.equal(await p.locator('.nt-inline a').getAttribute('href'),initial.href)
      assert.ok(!writes.includes(notices))
      assert.doesNotMatch(await center.innerText(),/仅发起人|原始资料|核对来信/)
      await p.setViewportSize({width:320,height:760})
      assert.ok(await center.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
      await last.getByRole('button',{name:'知道了'}).click()
      await current('200 条未读').waitFor()
      await last.getByText('已读',{exact:true}).waitFor()
      await ctx.setOffline(true)
      await center.waitFor({state:'hidden'})
      await ctx.setOffline(false)
      await btn('管家提醒').click()
      await current('200 条未读').waitFor()
      await turn('末页提醒').click()
      await last.getByText('已读',{exact:true}).waitFor()
      await pool.query("UPDATE live_handoffs SET status='withdrawn',updated=clock_timestamp() WHERE id=$1",[old])
      // Nobody clicks refresh after withdrawal. A second open window should
      // also receive read markers well before the 12-second safety poll.
      await last.waitFor({state:'detached',timeout:3000})
      assert.equal((await get(notices)).unread,200)
      assert.equal(writes.filter(path=>path===notices).length,1)
    })
    await t.test('同一岗位跨窗口已读，关窗后延迟的写入响应不能覆盖重新打开的首页',async()=>{
      const other=await ctx.newPage()
      other.setDefaultTimeout(7000)
      const center=p.locator('.nt-center')
      const active=(page,title)=>page.locator('.nt-center').getByText(title,{exact:true})
      const arrived=Promise.withResolvers(),release=Promise.withResolvers()
      const target=base+notices+'?page=4'
      try{
        await other.goto('/#/home')
        await other.getByRole('button',{name:'管家提醒',exact:true}).click()
        await active(other,'200 条未读').waitFor()
        await active(p,'第 4 / 4 页').waitFor()
        await other.locator('.nt-center .nt-message button').first().click()
        await active(other,'199 条未读').waitFor()
        await active(p,'199 条未读').waitFor({timeout:3000})
        await p.route(target,async route=>{
          if(route.request().method()!=='POST')return route.fallback()
          writes.push(notices)
          const response=await route.fetch()
          arrived.resolve(response.status())
          await release.promise
          await route.fulfill({response})
        })
        await center.locator('.nt-message button').first().click()
        assert.equal(await arrived.promise,200)
        await p.keyboard.press('Escape')
        await center.waitFor({state:'hidden'})
        await btn('管家提醒').click()
        release.resolve()
        await active(p,'198 条未读').waitFor({timeout:3000})
        await active(p,'第 1 / 4 页').waitFor({timeout:3000})
        await active(other,'198 条未读').waitFor({timeout:3000})
        assert.equal(writes.filter(path=>path===notices).length,3,'每次点击只发出一次已读操作')
      }finally{
        release.resolve()
        await p.unroute(target)
        await other.close()
      }
    })
    assert.deepEqual(errors,[])
  }finally{
    await browser?.close()
    await Promise.all(clients.map(client=>client.close()))
    await app?.close()
    await db?.stop()
    await hub.close()
  }
})
