// Render in memory with a disposable browser profile. No backend or model.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {chromium} from 'playwright'
import {build} from 'vite'
import {emptyNotices} from './fixtures/empty-notices.mjs'
import {currentSource,openChatMenu,selectSource} from './chat-menu.mjs'
import {nxSelectOption} from './nexus-select.mjs'


const result=await build({configFile:false,envFile:false,logLevel:'silent',publicDir:false,
  define:{'process.env.NODE_ENV':JSON.stringify('production')},
  build:{lib:{entry:resolve('src/main.tsx'),name:'ChatRecovery',formats:['iife']},write:false}})
const assets=(Array.isArray(result)?result[0]:result).output
const origin='https://chat.invalid'
const chat={id:'room',rev:1,turns:[],engine:{state:'ready',model:'fixture',detail:''}}
const session={actor:'director',rev:2,localScope:'device',workers:2}
const errors=[],sent=[]
let hold=Promise.withResolvers(),offline=false,checking
const browser=await chromium.launch({channel:'chrome'}).catch(()=>chromium.launch())
try{
  const ctx=await browser.newContext({locale:'zh-CN',serviceWorkers:'block',viewport:{width:1120,height:740}})
  await ctx.addInitScript(()=>{window.EventSource=class extends EventTarget{close(){}}})
  await ctx.route('**/*',async route=>{
    const r=route.request(),url=new URL(r.url()),path=url.pathname
    const json=(json,status=200)=>route.fulfill({json,status})
    if(url.origin===origin){
      if(path==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><div id="root"></div><script src="/app.js"></script>'})
      if(path==='/app.js')return route.fulfill({contentType:'text/javascript',body:assets.find(f=>f.type==='chunk').code})
      if(path==='/app.css')return route.fulfill({contentType:'text/css',body:assets.find(f=>f.fileName.endsWith('.css')).source})
      if(path==='/nexus.svg')return route.fulfill({contentType:'image/svg+xml',body:readFileSync('public/nexus.svg')})
      if(path==='/v1/session')return json(session)
      if(path==='/v1/chat/notices')return json(emptyNotices(r))
      if(path==='/v1/live/badges')return json([])
      if(['/v1/studio/count','/v1/companion/badge','/v1/live/handoffs/count'].includes(path))return json({count:0})
      if(['/v1/chat/start','/v1/chat/status'].includes(path))return json(chat.engine)
      if(path==='/v1/chat'&&r.method()==='GET'){
        if(checking){
          const current=checking,receipt=structuredClone(chat)
          checking=undefined
          await current.promise
          return json(receipt)
        }
        return offline?json({},503):json(chat)
      }
      if(path==='/v1/chat/send'){
        const request=r.postDataJSON()
        sent.push(request)
        if(hold){await hold.promise;return json({message:'服务暂不可用。'},503)}
        chat.rev++
        chat.turns.push({key:'t'+chat.rev,text:request.text,desk:'general',kind:'answer',title:'答复',output:'完成',
          model:'fixture',created:'2026-01-03T10:00:00.000Z',elapsed:200,steps:[],refs:[]})
        return route.fulfill({contentType:'application/x-ndjson',body:JSON.stringify({type:'done',view:chat})+'\n'})
      }
    }
    errors.push(r.method()+' '+path)
    return route.abort()
  })
  const p=await ctx.newPage()
  p.on('pageerror',e=>errors.push(e.message))
  p.setDefaultTimeout(4500)
  const button=name=>p.getByRole('button',{name,exact:true})
  const field=p.getByLabel('给管家发消息')
  const watch=p.getByLabel('填写跟进目标')
  const toggle=()=>p.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')))
  await p.goto(origin+'/#/assistant')
  await field.fill('整理这个问题')
  await selectSource(p,'general')
  const first=p.waitForRequest(r=>r.url().endsWith('/v1/chat/send'))
  await button('发送消息').click()
  await first
  await field.fill('稍后要跟进的事')
  hold.resolve();hold=undefined
  await button('核对记录').click()
  await p.getByText(/暂时没有更新/).waitFor()
  await selectSource(p,'auto')
  await openChatMenu(p)
  await button('持续跟进').click()
  await nxSelectOption(p.getByLabel('复查周期'),'10080')
  // A transient page failure after reconciliation must not discard the
  // failed question, nor revive it with this watch's new source and mode.
  offline=true;await toggle()
  await button('重新连接').waitFor()
  offline=false;await button('重新连接').click()
  await watch.waitFor()
  assert.equal(await button('恢复上条提问').count(),1)
  assert.equal(await button('核对记录').count(),0)
  await button('恢复上条提问').click()
  assert.equal(await field.count(),1,'恢复上条提问同时恢复对话模式')
  assert.equal(await currentSource(p),'general','恢复上条提问不得扩大资料范围')
  await button('撤销替换').click()
  assert.equal(await watch.inputValue(),'稍后要跟进的事')
  assert.equal(await p.getByLabel('复查周期').getAttribute('data-value'),'10080')
  await button('恢复上条提问').click()
  await field.fill('整理这个问题，分成两点')
  assert.equal(sent.length,1)
  await button('发送消息').click()
  await p.locator('.nx-turn').getByText('完成',{exact:true}).waitFor()
  assert.deepEqual(sent.map(({text,source})=>[text,source]),[['整理这个问题','general'],['整理这个问题，分成两点','general']])
  await button('继续编辑草稿').waitFor()
  await field.fill('另一个想法')
  await p.setViewportSize({width:320,height:568})
  await button('交换草稿').click()
  assert.equal(await watch.inputValue(),'稍后要跟进的事')
  assert.equal(await p.getByLabel('复查周期').getAttribute('data-value'),'10080')
  assert(await p.locator('.nx-chat, .nx-alert, .nx-box').evaluateAll(els=>els.every(el=>el.scrollWidth<=el.clientWidth+1)))
  offline=true;await toggle()
  await button('重新连接').waitFor()
  offline=false;await button('重新连接').click()
  await watch.waitFor()
  await button('交换草稿').click()
  assert.equal(await field.inputValue(),'另一个想法')
  assert.equal(await currentSource(p),'auto')
  assert.equal(await p.evaluate(()=>[...Object.values(localStorage),...Object.values(sessionStorage)].some(s=>s.includes('稍后要跟进'))),false)
  session.localScope='another-device'
  await toggle()
  await button('交换草稿').waitFor({state:'hidden'})
  assert.equal(await field.inputValue(),'')
  assert.equal(sent.length,2)

  // A delayed pre-revocation check cannot put a private question back in
  // the composer after a newer refresh has hidden that conversation.
  hold=Promise.withResolvers()
  await field.fill('旧会话的提问')
  const sending=p.waitForRequest(r=>r.url().endsWith('/v1/chat/send'))
  await button('发送消息').click();await sending
  await field.fill('草稿')
  hold.resolve();hold=undefined
  const gate=checking=Promise.withResolvers()
  const read=p.waitForRequest(r=>r.url()===origin+'/v1/chat')
  await button('核对记录').click();await read
  chat.expired=true;chat.turns=[]
  await toggle()
  await p.locator('.nx-expired').waitFor()
  gate.resolve()
  await p.locator('.nx-box textarea:not([readonly])').waitFor()
  assert.equal(await button('恢复上条提问').count(),0,'旧回执不可恢复已撤销的提问')
  assert.equal(await field.inputValue(),'')
  assert.equal(sent.length,3)
  assert.deepEqual(errors,[])
  console.log('PASS  chat draft recovery, original source, retry, draft swap, reconnection and device isolation')
}finally{
  hold?.resolve()
  await browser.close()
}
