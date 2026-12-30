// Exercise the real navigation shell in a disposable, offline browser.
import assert from 'node:assert/strict'
import {mkdtempDisposable} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import test from 'node:test'
import {chromium} from 'playwright'
import {build} from 'vite'
import {emptyNotices} from './fixtures/empty-notices.mjs'

test('查找工作台 · 按代号打开管家、身份切换、窄屏和原草稿',async()=>{
  await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-entry-'))
  const bundle=await build({configFile:false,envDir:false,publicDir:false,logLevel:'error',
    define:{'process.env.NODE_ENV':'"production"'},
    build:{lib:{entry:resolve('src/main.tsx'),name:'Entry',formats:['iife']},write:false,outDir:dir.path}})
  const assets=(Array.isArray(bundle)?bundle[0]:bundle).output
  const browser=await chromium.launch().catch(()=>chromium.launch({channel:'chrome'}))
  try{
    const page=await browser.newPage({offline:true,serviceWorkers:'block',hasTouch:true,locale:'zh-CN'})
    page.setDefaultTimeout(5000)
    const site='https://entry.invalid',errors=[],mail=[],paths=[]
    const session={actor:'director',rev:9,localScope:'first',workers:2,peerContacts:true}
    const chat={id:'room',rev:1,turns:[],engine:{state:'ready',model:'fixture',detail:''}}
    const longName='service_abcdefghijklmnopqrstuv_7'
    const contacts=['bobby','bob','lucx',longName,'harness'].map(name=>({name,pending:name==='harness'?2:0}))
    let directory={enabled:true,name:'alice',peerBinding:'group-1',contacts}
    page.on('pageerror',e=>errors.push(e.message))
    await page.addInitScript(()=>{window.EventSource=class extends EventTarget{close(){}}})
    await page.route('**/*',route=>{
      const req=route.request(),url=new URL(req.url()),path=url.pathname
      if(url.origin!==site){errors.push('external');return route.abort()}
      const file=(contentType,body)=>route.fulfill({contentType,body})
      const json=json=>route.fulfill({json})
      if(path==='/')return file('text/html','<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/app.css"><div id="root"></div><script src="/app.js"></script>')
      if(path==='/app.js')return file('text/javascript',assets.find(f=>f.type==='chunk').code)
      if(path==='/app.css')return file('text/css',assets.find(f=>f.fileName.endsWith('.css')).source)
      if(path==='/nexus.svg')return file('image/svg+xml','<svg xmlns="http://www.w3.org/2000/svg"/>')
      paths.push(path+url.search)
      if(path==='/v1/session')return json(session)
      if(path==='/v1/chat/notices')return json(emptyNotices(req))
      if(path==='/v1/live/badges')return json([])
      if(['/v1/studio/count','/v1/companion/badge','/v1/live/handoffs/count'].includes(path))return json({count:0})
      if(['/v1/chat/start','/v1/chat/status'].includes(path))return json(chat.engine)
      if(req.method()!=='GET')errors.push(req.method()+' '+path)
      if(path==='/v1/chat')return json(chat)
      if(path==='/v1/today')return json({actor:session.actor,focus:[],history:[],next:[]})
      if(path==='/v1/chat/peers/contacts')return json(directory)
      if(path==='/v1/chat/peers'){
        mail.push(req.headers()['x-peer-binding'])
        return json({...directory,peers:directory.contacts.map(c=>c.name),tickets:[],origin:'https://group.invalid'})
      }
      errors.push(path)
      return route.abort()
    })
    const dialog=page.getByRole('dialog',{name:'查找工作台'})
    const field=dialog.getByRole('combobox')
    const results=dialog.getByRole('option')
    const peers=dialog.getByRole('button',{name:'只看小组管家'})
    const draft=page.getByLabel('给管家发消息',{exact:true})
    const open=()=>page.keyboard.press('Control+k')
    const refresh=()=>page.evaluate(()=>window.dispatchEvent(new Event('nexus-peers-changed')))
    await page.goto(site+'/#/assistant')
    await page.getByRole('button',{name:'全部管家'}).waitFor()
    await draft.fill('仍在编辑')
    await draft.press('Shift+ArrowLeft')
    await open()
    await field.fill('ＨＡＲＮＥＳＳ')
    await results.getByText('@harness').waitFor()
    assert.match(await results.innerText(),/2 条来信待答复/)
    await field.fill('＠ＢＯＢ')
    assert.match(await results.first().innerText(),/^@bob\b/)
    await field.dispatchEvent('keydown',{key:'Enter',isComposing:true})
    await dialog.waitFor()
    await field.press('Escape')
    await page.waitForFunction(()=>document.activeElement?.selectionStart===3&&document.activeElement.selectionEnd===4)
    assert.deepEqual(mail,[])
    assert.equal(paths.filter(p=>p==='/v1/chat/peers/contacts').length,1)

    // The same guard as a sidebar contact must be able to cancel navigation.
    await page.evaluate(()=>window.addEventListener('nexus-before-contact',e=>e.preventDefault(),{once:true}))
    await open()
    await field.fill('@bob')
    await field.press('Enter')
    await dialog.waitFor({state:'hidden'})
    assert.deepEqual(mail,[])
    await open()
    await peers.click()
    assert.equal(await results.count(),5)
    await field.press('ArrowUp')
    await results.getByText('@harness').waitFor()
    directory={...directory,contacts:contacts.slice(0,-1)}
    await refresh()
    await results.getByText('@harness').waitFor({state:'hidden'})
    await field.press('Enter')
    await dialog.waitFor()
    assert.deepEqual(mail,[],'已选联系人消失，不能自动跳到其他联系人')
    await field.fill('@bob')
    directory={...directory,contacts:directory.contacts.filter(c=>c.name!=='bob')}
    await refresh()
    await results.getByText('@bob',{exact:true}).waitFor({state:'hidden'})
    await field.press('Enter')
    await dialog.waitFor()
    assert.deepEqual(mail,[],'原精确匹配消失，不能自动跳到前缀相同的联系人')
    directory={...directory,contacts}
    await refresh()
    await results.getByText('@bob',{exact:true}).waitFor()
    await field.clear()
    await field.fill('@bob')
    await field.press('Enter')
    await page.getByRole('region',{name:'和 bob 的对话'}).waitFor()
    await page.getByText('给 bob 发一条消息').waitFor()
    assert.deepEqual(mail,['group-1'])
    assert.equal(page.url(),site+'/#/assistant')
    await open()
    await field.fill('和管家对话')
    await field.press('Enter')
    await draft.waitFor()
    assert.equal(await draft.inputValue(),'仍在编辑')

    await page.setViewportSize({width:320,height:580})
    await page.getByRole('button',{name:'搜索功能与近期事项'}).tap()
    await peers.tap()
    assert.equal(await field.inputValue(),'@')
    assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth))
    assert.ok(await results.getByText('@'+longName).evaluate(el=>el.scrollWidth<=el.clientWidth),'相近代号要能看到完整后缀')
    await page.keyboard.insertText('lu')
    assert.equal(await field.inputValue(),'@lu')
    await results.getByText('@lucx').tap()
    await page.getByText('给 lucx 发一条消息').waitFor()
    assert.ok(!paths.some(p=>/bob|lucx|harness|%EF/i.test(p)))
    assert.ok(await page.evaluate(()=>![localStorage,sessionStorage].some(s=>/bob|lucx|harness/i.test(JSON.stringify(s)))))

    await open()
    await peers.click()
    directory={...directory,revoked:true}
    await refresh()
    await peers.waitFor({state:'hidden'})
    assert.equal(await results.count(),0)
    await field.fill('联系人')
    await results.getByText('小组管家').waitFor()
    directory={...directory,revoked:false}
    await refresh()
    await peers.waitFor()
    await field.fill('lucx')
    await results.getByText('@lucx').waitFor()
    session.localScope='second'
    session.peerContacts=false
    await page.evaluate(()=>window.dispatchEvent(new Event('nexus-session-stale')))
    await dialog.waitFor({state:'hidden'})
    await draft.waitFor()
    await open()
    await field.fill('lucx')
    await dialog.getByText('没有找到匹配项').waitFor()
    assert.equal(await peers.count(),0)
    assert.deepEqual(errors,[])
  }finally{await browser.close()}
})
