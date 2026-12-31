// Two independent loopback applications, PostgreSQL clusters and cookie jars.
// The only model executable is the local fixture below. All relays are temporary.
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {randomBytes,randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {mkdtempDisposable,readFile,writeFile} from 'node:fs/promises'
import {createServer} from 'node:net'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {setTimeout as wait} from 'node:timers/promises'
import {chromium} from 'playwright'
import {openHub} from '../server/peers/hub.ts'
import {workspaceStamp} from '../shared/workspace-stamp.ts'
import {nxSelectOption} from './nexus-select.mjs'


const host='127.0.0.1',endpoint='/v1/chat/peers'
const modelDraft='仅留在答复方的联调草稿'
const findings='原调查已完成，留在本机的核查意见'

async function until(probe){
  for(let i=0;i<200;i++){
    const value=await probe()
    if(value)return value
    await wait(100)
  }
  assert.fail('等待本机管家状态变化超时')
}

test('两台本机管家与两份浏览器，断网、重启、撤回与换组',{timeout:120000},async t=>{
  await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-peer-reconnect-'))
  const fixture=join(dir.path,'fixture.cjs'),log=join(dir.path,'model-calls')
  await writeFile(fixture,`#!${process.execPath}
const args=process.argv.slice(2),fs=require('node:fs')
if(args[0]==='login'&&args[1]==='status')process.exit(0)
if(args[0]!=='exec'||!args.includes('read-only')||!fs.readFileSync(0,'utf8').includes('联调'))process.exit(2)
fs.appendFileSync(${JSON.stringify(log)},'1')
const text=JSON.stringify(${JSON.stringify({draft:modelDraft,findings,followup:'还需复核哪些联调字段？'})})
console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text}}))
console.log(JSON.stringify({type:'turn.completed'}))
`,{mode:0o700})
  const browser=await chromium.launch({channel:'chrome'}).catch(()=>chromium.launch())
  const errors=[]
  let hub,relayPort=0
  async function listen(group='original'){
    hub=openHub(join(dir.path,group))
    hub.server.listen(relayPort,host)
    await once(hub.server,'listening')
    relayPort=hub.server.address().port
  }
  const origin=()=>'http://'+host+':'+relayPort
  const devices=[]
  async function desktop(name){
    const reserve=createServer()
    reserve.listen(0,host)
    await once(reserve,'listening')
    const port=reserve.address().port
    await new Promise(resolve=>reserve.close(resolve))
    const root='http://'+host+':'+port
    const profile=join(dir.path,name)
    const ctx=await browser.newContext({baseURL:root,locale:'zh-CN',permissions:[],serviceWorkers:'block',
      viewport:{width:1300,height:900}})
    await ctx.route('**/*',route=>{
      if(new URL(route.request().url()).origin===root)return route.continue()
      errors.push('不应访问外部地址')
      return route.abort()
    })
    const page=await ctx.newPage()
    page.setDefaultTimeout(10000)
    page.on('pageerror',e=>errors.push(e.message))
    const btn=label=>page.getByRole('button',{name:label,exact:true})
    let service,exit,session,peerBinding
    const headers=()=>({'x-session-revision':String(session.rev),'x-workspace-scope':workspaceStamp(session)})
    async function start(){
      service=spawn(process.execPath,['server/main.ts'],{stdio:'ignore',env:{
        PATH:process.env.PATH,HOME:profile,LANG:process.env.LANG,TMPDIR:dir.path,
        NEXUS_PORT:String(port),NEXUS_DATA_DIR:profile,NEXUS_UI_DIR:process.env.NEXUS_UI_DIR??'dist',
        NEXUS_PEER_ORIGIN:origin(),NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LIVE_MODEL:'0',
        NEXUS_CODEX_CHAT:'1',NEXUS_CODEX_BIN:fixture
      }})
      exit=once(service,'exit')
      const record=await until(async()=>{
        assert.equal(service.exitCode,null,'本机测试进程意外停止')
        const info=await readFile(join(profile,'service.json'),'utf8').then(JSON.parse).catch(()=>null)
        return info?.pid===service.pid&&info.port===port&&info
      })
      session=await (await ctx.request.get('/v1/session')).json()
      assert.equal((await ctx.request.get(endpoint,{headers:headers()})).status(),403)
      const id=randomBytes(24).toString('hex')
      await writeFile(join(profile,'.codex-pair-'+record.instance+'-'+id),'',{mode:0o600,flag:'wx'})
      assert.equal((await ctx.request.get('/codex-pair/'+id,{maxRedirects:0})).status(),303)
    }
    async function stop(){
      if(service?.exitCode===null&&!service.signalCode)service.kill('SIGTERM')
      await exit
    }
    async function call(data){
      const r=await ctx.request.fetch(endpoint,{method:data?'POST':'GET',data,
        headers:{...headers(),...(data&&peerBinding?{'x-peer-binding':peerBinding}:{})},maxRedirects:0})
      assert.equal(r.status(),200,name+' '+(data?.op??'读取'))
      const result=await r.json()
      peerBinding=result.peerBinding
      return result
    }
    const enter=async()=>assert.equal((await call({op:'join',code:hub.invite(name)})).name,name)
    const ticket=id=>page.goto('/#/handoff?peers=1&ticket='+id)
    const refresh=async()=>{
      const read=page.waitForResponse(r=>r.url()===root+endpoint&&r.request().method()==='GET')
      await btn('刷新小组').click()
      await (await read).finished()
    }
    const renew=async()=>{session=await (await ctx.request.get('/v1/session')).json()}
    const client={page,btn,ctx,start,stop,call,enter,ticket,refresh,root,renew}
    devices.push(client)
    await start()
    await enter()
    return client
  }
  try{
    await listen()
    const a=await desktop('alice'),b=await desktop('bob')
    const ask=async question=>{
      const id=randomUUID()
      await a.call({op:'ask',as:'alice',to:'bob',id,question})
      return id
    }
    const p=b.page
    const contact=p.locator('.pr-row[title^="alice ·"]')
    const composer=p.getByLabel('发给 alice',{exact:true})
    await t.test('本机调查完成后关掉中继和接收方，原来信可继续查看，调查不会重做',async()=>{
      const id=await ask('【委托】请核对联调清单')
      await b.ticket(id)
      await b.btn('调查并拟答').click()
      await b.btn('开始调查').click()
      await until(async()=>(await b.call()).work?.find(w=>w.id===id&&w.status==='ready'))
      await b.refresh()
      await p.getByText(findings,{exact:true}).waitFor()
      assert.equal(await readFile(log,'utf8'),'1')
      await hub.close()
      await b.refresh()
      await p.getByText(/暂时无法连接中继/).waitFor()
      assert.doesNotMatch(await p.locator('.peer-panel').innerText(),/联调|核查意见/)
      await p.goto('about:blank')
      await b.stop()
      await b.start()
      assert.equal((await b.call()).offline,true)
      await listen()
      await b.ticket(id)
      await p.locator('.ho-item[aria-current=true]').getByText(findings,{exact:true}).waitFor()
      assert.equal(await p.getByLabel('答复给 alice').inputValue(),modelDraft)
      assert.equal(await readFile(log,'utf8'),'1')
      assert.doesNotMatch(JSON.stringify(await a.call()),/核查意见|联调草稿/)
      await a.call({op:'cancel',as:'alice',id})
      await b.refresh()
      await p.locator('.ho-item[aria-current=true]').getByText('已撤回').waitFor()
      assert.ok(!(await b.call()).work?.length)
      assert.doesNotMatch(await p.locator('.peer-panel').innerText(),/联调|核查意见/)
    })
    await t.test('撤回后旧答复不再出现在对话中，独立提问草稿保留',async()=>{
      const id=await ask('请核对第二批联调范围')
      await p.goto('/#/home')
      await contact.click()
      await composer.fill('手动撰写的另一道问题')
      await b.btn('答复').click()
      await composer.fill('原工单专属的未发答复')
      await b.btn('预览发送').click()
      await b.btn('确认发送答复').waitFor()
      await hub.close()
      await p.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')))
      await b.btn('重新连接').waitFor()
      assert.equal(await composer.count(),0)
      await listen()
      await a.call({op:'cancel',as:'alice',id})
      await b.btn('重新连接').click()
      await composer.waitFor()
      assert.equal(await composer.inputValue(),'手动撰写的另一道问题')
      assert.equal(await p.locator('.pc-quote,.pc-review').count(),0)
      assert.doesNotMatch(await p.locator('.pc-log').innerText(),/第二批联调范围/)
      assert.doesNotMatch(JSON.stringify(await a.call()),/未发答复|另一道问题/)
    })
    await t.test('换岗后关闭原对话和草稿，回到原岗位也不自动恢复授权',async()=>{
      await p.goto('/#/home')
      await contact.click()
      await composer.fill('前一个岗位的草稿')
      await b.call({op:'permit',as:'bob',from:'alice',question:'只限原岗位的问题',answer:'原申请的答复'})
      const actor=async name=>{
        await p.locator('.identity').click()
        await p.locator('.actor-list button').filter({hasText:name}).click()
      }
      await actor('林岚')
      await b.btn('切换到原身份查看').waitFor()
      assert.equal(await p.locator('.pc-thread').count(),0)
      const session=await (await b.ctx.request.get('/v1/session')).json()
      assert.equal(session.actor,'lin')
      const denied=await b.ctx.request.get(endpoint,{headers:{'x-session-revision':String(session.rev)}})
      assert.equal(denied.status(),403)
      assert.doesNotMatch(await denied.text(),/联调|草稿|原岗位/)
      const change=await b.ctx.request.post('/v1/demo/actor',{headers:{'x-session-revision':String(session.rev)},data:{actor:'director'}})
      assert.equal(change.status(),200)
      await p.reload()
      await contact.click()
      assert.equal(await composer.inputValue(),'')
      await b.renew()
      assert.ok(!(await b.call()).permit)
    })
    await t.test('换组后同一地址和代号不能接收旧页面的委托，列表、对话与授权分别核对',async()=>{
      const freshQuestion='只属于新组的新消息'
      await b.call({op:'permit',as:'bob',from:'alice',question:freshQuestion,answer:'旧组限制的答复'})
      const directory=await b.ctx.newPage()
      const group=await b.ctx.newPage()
      for(const page of [directory,group]){
        page.on('pageerror',e=>errors.push(e.message))
        page.setDefaultTimeout(7000)
      }
      // Hold the last good directory and panel reads while the other tab
      // changes groups. Conversation reads and all writes use the live service.
      const delayRefresh=async(page,url)=>{
        let previous
        await page.route(url,async route=>{
          if(route.request().method()!=='GET')return route.continue()
          previous??=await route.fetch()
          await route.fulfill({response:previous})
        })
      }
      const path=b.root+endpoint+'/contacts'
      await delayRefresh(directory,path)
      await delayRefresh(group,b.root+endpoint)
      await directory.goto('/#/home')
      const row=directory.locator('.pr-row[title^="alice ·"]')
      const inputToAlice=directory.getByLabel('发给 alice',{exact:true})
      await row.click()
      await inputToAlice.fill('只为原小组起草的消息')
      await directory.getByRole('button',{name:'返回我的管家'}).click()
      await group.goto('/#/handoff?peers=1')
      await group.getByRole('button',{name:'发起委托',exact:true}).click()
      await nxSelectOption(group.getByLabel('委托给'),'alice')
      await group.getByLabel('委托内容').fill('小组列表的旧委托')
      await p.goto('/#/assistant')
      const input=p.getByRole('textbox',{name:'给管家发消息'})
      await input.fill('让 @alice 查一下联调归档条件')
      await input.press('Enter')
      await b.btn('确认发送委托').waitFor()
      await b.call({op:'leave',as:'bob'})
      await a.call({op:'leave',as:'alice'})
      await hub.close()
      await listen('new-group')
      await a.enter()
      await b.enter()
      const pending=p.waitForResponse(r=>r.url()===b.root+endpoint&&r.request().method()==='POST')
      await b.btn('确认发送委托').click()
      const response=await pending
      assert.deepEqual((await a.call()).tickets,[])
      assert.equal(response.status(),409)
      await p.locator('.nx-peer-error').filter({hasText:'刷新'}).waitFor()
      const recheck=p.waitForResponse(r=>r.url()===b.root+endpoint&&r.request().method()==='GET')
      await p.locator('.nx-peer-error').getByRole('button',{name:'重新核对'}).click()
      assert.equal((await recheck).status(),409)
      assert.equal(await b.btn('确认发送委托').count(),0)
      const staleAction=group.waitForResponse(r=>r.url()===b.root+endpoint&&r.request().method()==='POST')
      await group.getByRole('button',{name:'发送委托',exact:true}).click()
      assert.equal((await staleAction).status(),409)
      assert.deepEqual((await a.call()).tickets,[])
      assert.ok(!(await b.call()).permit)
      await group.unroute(b.root+endpoint)
      await group.getByRole('button',{name:'刷新小组',exact:true}).click()
      await group.getByRole('button',{name:'向队友提问',pressed:true}).waitFor()
      await group.getByRole('button',{name:'发起委托',exact:true}).click()
      assert.equal(await group.getByLabel('委托给').inputValue(),'')
      assert.equal(await group.getByLabel('委托内容').count(),0)
      const id=await ask(freshQuestion)
      const read=directory.waitForResponse(r=>r.url()===b.root+endpoint)
      await row.click()
      assert.equal((await read).status(),409)
      await directory.locator('.pc-empty [role="alert"]').waitFor()
      assert.equal(await inputToAlice.count(),0)
      assert.doesNotMatch(await directory.locator('.pc-thread').innerText(),/只属于新组|原小组起草/)
      await directory.unroute(path)
      const refresh=directory.waitForResponse(path)
      await directory.evaluate(()=>window.dispatchEvent(new Event('nexus-peers-changed')))
      await refresh
      await directory.getByRole('button',{name:'联系 alice，1 条待答复'}).waitFor()
      await row.click()
      await directory.locator('.pc-log').getByText(freshQuestion,{exact:true}).waitFor()
      assert.equal(await inputToAlice.inputValue(),'')
      await wait(4300)
      assert.equal((await a.call()).tickets.find(t=>t.id===id).status,'pending')
      assert.equal(await readFile(log,'utf8'),'1')
      await group.close()
      await directory.close()
    })
    assert.deepEqual(errors,[])
  }finally{
    await browser.close()
    for(const d of devices)await d.stop()
    await hub?.close()
  }
})
