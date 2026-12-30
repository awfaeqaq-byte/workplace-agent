import {emptyNotices} from './fixtures/empty-notices.mjs'
import {currentSource,openChatMenu,selectSource} from './chat-menu.mjs'
// Exercise the production shell and all three destinations entirely in memory.
// No service, model, workspace, external page or persistent browser profile.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {chromium} from 'playwright'
import {build} from 'vite'

const result=await build({configFile:false,logLevel:'silent',publicDir:false,
  define:{'process.env.NODE_ENV':JSON.stringify('production')},
  build:{lib:{entry:resolve('src/main.tsx'),name:'ChatTest',formats:['iife']},write:false}})
const assets=(Array.isArray(result)?result[0]:result).output
const js=assets.find(f=>f.type==='chunk').code
const css=assets.find(f=>f.type==='asset'&&f.fileName.endsWith('.css')).source
const origin='https://nexus.invalid'
const html='<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script src="/app.js"></script></body></html>'
const session={actor:'director',rev:41,workers:2,localScope:'first'}
const chat={id:'thread',rev:1,turns:[],engine:{state:'missing',model:'fixture',detail:'测试环境没有本机模型'}}
const studio={actor:'director',files:[],jobs:[],runs:[],watches:[],skills:[],servers:[],
  models:[{id:'rules',title:'本地规则',available:true,location:'builtin',model:'rules',profile:'rules'}]}
const errors=[],messages=[],saves=[]
let offline=false,hold,cut=false
function answer(key,text,mail=false){
  return {key,text,model:'fixture',created:'2026-01-03T10:00:00.000Z',elapsed:1250,
    steps:[{title:'核对历史询价',detail:'查看询价单'}],refs:[{id:'Q17',title:'最新报价',quote:'交期周五。'}],
    ...mail?{title:'回访邮件',desk:'sales',kind:'mail',output:'您好！\n\n请核对二号线的设备报价。',proposal:{generation:'a',rev:1,replaces:false}}:
      {title:'答复',desk:'general',kind:'answer',output:'**复核结果**\n\n- 生产组核对计划。\n- 采购组确认报价。'}}
}
async function handle(route){
  const r=route.request(),url=new URL(r.url()),path=url.pathname
  const json=(value,status=200)=>route.fulfill({json:value,status})
  const body=r.method()==='POST'?r.postDataJSON():undefined
  if(url.origin!==origin){errors.push('unexpected origin '+url.origin);return route.abort()}
  if(path==='/')return route.fulfill({contentType:'text/html',body:html})
  if(path==='/app.js')return route.fulfill({contentType:'text/javascript',body:js})
  if(path==='/app.css')return route.fulfill({contentType:'text/css',body:css})
  if(path==='/nexus.svg')return route.fulfill({contentType:'image/svg+xml',body:readFileSync('public/nexus.svg')})
  if(path==='/v1/chat/notices')return json(emptyNotices(r))
  if(!body){
    if(path==='/v1/session')return json(session)
    if(path==='/v1/live/badges')return json([])
    if(['/v1/studio/count','/v1/companion/badge','/v1/live/handoffs/count'].includes(path))return json({count:0})
    if(path==='/v1/live')return json({jobs:[]})
    if(path==='/v1/studio')return json(studio)
    if(path==='/v1/chat')return offline?json({message:'连接中断'},503):json(chat)
  }
  if(path==='/v1/chat/start'||path==='/v1/chat/status')return json(chat.engine)
  if(path==='/v1/chat/reset'){
    chat.turns=[];chat.rev++;chat.id='thread'+chat.rev
    return json(chat)
  }
  if(path==='/v1/chat/save'){
    saves.push(body)
    const mail=chat.turns.find(t=>t.key===body.key)
    mail.saved={version:1,content:body.content};chat.rev++
    return json(chat)
  }
  if(path==='/v1/chat/send'){
    messages.push(body)
    if(hold)await hold.promise
    const turn=answer('turn'+chat.rev,body.text,body.text.includes('邮件'))
    chat.turns.push(turn);chat.rev++
    const events=[{type:'start',kind:turn.kind,title:turn.title},{type:'step',step:turn.steps[0]},
      {type:'token',text:turn.output}]
    if(!cut)events.push({type:'done',view:chat})
    return route.fulfill({contentType:'application/x-ndjson',body:events.map(e=>JSON.stringify(e)).join('\n')})
  }
  errors.push('unexpected request '+r.method()+' '+path)
  return route.abort()
}
const browser=await chromium.launch({channel:'chrome',headless:true}).catch(()=>chromium.launch({headless:true}))
async function open(touch=false){
  const host=await browser.newContext({locale:'zh-CN',serviceWorkers:'block',isMobile:touch,hasTouch:touch,
    viewport:touch?{width:360,height:740}:{width:1360,height:860}})
  await host.addInitScript(()=>{
    window.EventSource=class extends EventTarget{close(){}}
    window.dictation={starts:0,stops:0}
    class SpeechFixture{
      start(){window.dictation.starts++;window.dictation.active=this}
      abort(){window.dictation.stops++}
    }
    for(const name of ['SpeechRecognition','webkitSpeechRecognition'])
      Object.defineProperty(window,name,{value:SpeechFixture})
  })
  await host.route('**/*',handle)
  const page=await host.newPage()
  page.on('pageerror',e=>errors.push(e.message))
  page.setDefaultTimeout(6000)
  await page.goto(origin+'/#/assistant')
  await page.getByLabel('给管家发消息').waitFor()
  return page
}
async function fits(page,width,height){
  await page.setViewportSize({width,height})
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
  const over=await page.evaluate(()=>[document.documentElement,...document.querySelectorAll('.nx-chat,.nx-box,.nx-toolbar,#nx-shortcuts,.nx-controls,.nx-document,.nx-search,.nx-thread')].
    filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>[el.className,el.clientWidth,el.scrollWidth]))
  assert.deepEqual(over,[],'overflow at '+width+'x'+height+' '+JSON.stringify(over))
}

try{
  const p=await open()
  const btn=name=>p.getByRole('button',{name,exact:true})
  const msg=p.getByLabel('给管家发消息')
  assert.match(await p.locator('.nx-model-issue summary').innerText(),/未配置本机模型/)
  assert.equal(await p.locator('#nx-codex-scope').count(),0)
  const toggle=()=>p.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')))
  const back=async()=>{await p.goto(origin+'/#/assistant');await msg.waitFor()}

  // Missing runtime leaves the drafting paths usable. Nothing is posted by either hand-off.
  await msg.fill('请每天关注 https://example.org/ 的更新')
  assert(await btn('发送消息').isDisabled())
  await openChatMenu(p)
  await btn('转为长期职责').click()
  await p.locator('#lv-goal').waitFor()
  assert.equal(await p.locator('#lv-minutes').inputValue(),'1440')
  assert.equal(await p.locator('#lv-urls').inputValue(),'https://example.org/')
  assert.equal(await p.locator('#lv-query').inputValue(),'')
  await back()
  await openChatMenu(p)
  await btn('持续跟进').click()
  const watch=p.getByLabel('填写跟进目标')
  await watch.fill('字'.repeat(307))
  assert(await btn('核对跟进设置').isDisabled())
  assert.match(await p.getByRole('alert').innerText(),/删减 7 字/)
  await watch.fill('复核产线报价')
  await p.getByLabel('复查周期').selectOption('10080')
  await p.getByRole('button',{name:/设备运行与报价/}).click()
  await btn('撤销替换').click()
  assert.equal(await p.getByLabel('复查周期').inputValue(),'10080')
  await fits(p,320,625)
  await btn('核对跟进设置').click()
  await p.locator('#lv-goal').waitFor()
  assert.equal(await p.locator('#lv-goal').inputValue(),'复核产线报价')
  assert.equal(await p.locator('#lv-minutes').inputValue(),'10080')
  assert.equal(await p.locator('#lv-urls').inputValue(),'')
  await back()
  await openChatMenu(p)
  await btn('执行任务').click()
  await p.getByRole('button',{name:/汇总停机时长/}).click()
  await btn('转到执行中心').click()
  const goal=p.getByLabel('委托目标')
  await goal.waitFor()
  assert.equal(await goal.inputValue(),'按产线汇总停机分钟')
  assert.deepEqual(messages,[])

  // The user owns their text and the selected data scope. Inputs are never sent by a shortcut card.
  chat.engine.state='ready'
  await back()
  await msg.fill('正在编写')
  await selectSource(p,'general')
  await p.getByRole('button',{name:/跟进老客户/}).click()
  assert.equal(await currentSource(p),'general')
  await btn('撤销替换').click()
  assert.equal(await msg.inputValue(),'正在编写')
  await msg.press('Shift+Enter')
  assert.equal(await msg.inputValue(),'正在编写\n')
  await msg.dispatchEvent('compositionstart')
  await msg.press('Enter')
  await msg.dispatchEvent('compositionend')
  assert.deepEqual(messages,[])
  await selectSource(p,'auto')
  await msg.fill('请准备回访邮件')
  await msg.press('Enter')
  await btn('编辑').waitFor()
  assert.equal(messages[0].source,'auto')
  await p.locator('.nx-evidence summary').click()
  assert.match(await p.locator('.nx-evidence section').innerText(),/交期周五/)
  await p.locator('.nx-evidence summary').click()
  await btn('编辑').click()
  await p.getByLabel('编辑文稿').fill('请核对明天的批次。')
  await btn('完成编辑').click()
  await msg.fill('再整理一次')
  await openChatMenu(p)
  await btn('转到执行中心').click()
  await btn('取消').click()
  await btn('保存到客户跟进').click()
  await btn('返回修改').click()
  assert.deepEqual(saves,[])
  await btn('保存到客户跟进').click();await btn('确认保存私稿').click()
  await p.locator('.nx-saved').waitFor()
  assert.equal(saves[0].content,'请核对明天的批次。')
  assert.equal(saves[0].confirmed,true)
  for(const width of [320,390,768,1024,1280,1440])await fits(p,width,800)

  // A lost final event is ambiguous. Keep the next draft and reconcile by reading once.
  cut=true
  hold=Promise.withResolvers()
  await msg.fill('核对交期')
  await btn('发送消息').click()
  await btn('停止生成').waitFor()
  await msg.fill('下一条提问')
  hold.resolve();hold=undefined
  await btn('核对记录').waitFor()
  assert.equal(await msg.inputValue(),'下一条提问')
  assert.equal(messages.length,2)
  await btn('恢复上条提问').click()
  await btn('撤销替换').click()
  await btn('核对记录').click()
  await p.getByText(/最新记录有相同提问/).waitFor()
  assert.equal(messages.length,2)
  assert.equal(await msg.inputValue(),'下一条提问')
  await btn('恢复上条提问').click()
  assert.equal(await msg.inputValue(),'核对交期')
  await btn('撤销替换').click()
  assert.equal(await msg.inputValue(),'下一条提问')
  cut=false
  await btn('新对话').click();await btn('清空并开始').click()
  await p.locator('.nx-hello').waitFor()
  assert.equal(await msg.inputValue(),'')

  // Full shell unmount on a temporary read error must be reversible only for the same owner.
  await openChatMenu(p)
  await btn('持续跟进').click()
  await watch.fill('只在本设备恢复')
  await p.getByLabel('复查周期').selectOption('60')
  offline=true;await toggle()
  await btn('重新连接').waitFor()
  offline=false;await btn('重新连接').click()
  await watch.waitFor()
  assert.equal(await watch.inputValue(),'只在本设备恢复')
  assert.equal(await p.getByLabel('复查周期').inputValue(),'60')
  session.localScope='another-device'
  await toggle()
  await msg.waitFor()
  assert.equal(await msg.inputValue(),'')
  assert.equal(await p.evaluate(()=>[...Object.values(localStorage),...Object.values(sessionStorage)].some(s=>s.includes('只在本设备恢复'))),false)

  // Search operates on complete, visible rounds. A reader can leave the live edge and jump back.
  chat.turns=Array.from({length:15},(_,n)=>answer('q'+n,n===1||n===9?'第'+n+'轮 A+B':'第'+n+'轮'))
  chat.rev++;await toggle()
  await btn('查找当前对话').click()
  const find=p.getByLabel('搜索提问和回复')
  await find.fill('a+b')
  const hit=p.locator('[data-current-hit] .nx-human')
  assert.match(await hit.innerText(),/第1轮/)
  await find.press('Enter')
  assert.match(await hit.innerText(),/第9轮/)
  await find.press('Shift+Enter')
  assert.match(await hit.innerText(),/第1轮/)
  const mark=p.locator('[data-current-hit] mark')
  assert.equal(await mark.innerText(),'A+B')
  await fits(p,320,645)
  await btn('下一条匹配').press('Escape')
  assert(await btn('查找当前对话').evaluate(el=>el===document.activeElement))
  await btn('回到最新').click()
  await fits(p,1160,710)
  hold=Promise.withResolvers()
  await msg.fill('再核对')
  await msg.press('Control+Enter')
  await btn('停止生成').waitFor()
  const thread=p.getByLabel('当前对话记录')
  await thread.evaluate(el=>{el.scrollTop=0})
  await btn('回到最新').waitFor()
  hold.resolve();hold=undefined
  await btn('停止生成').waitFor({state:'hidden'})
  assert((await thread.evaluate(el=>el.scrollTop))<5,'new output stole the reading position')
  await btn('回到最新').click()
  assert((await thread.evaluate(el=>el.scrollHeight-el.clientHeight-el.scrollTop))<5)

  // Revocation can leave the same thread revision. Private text and match snippets must disappear.
  await btn('查找当前对话').click()
  await find.fill('A+B')
  await mark.waitFor()
  await p.getByRole('button',{name:'重新编辑这条提问'}).nth(1).click()
  assert.match(await msg.inputValue(),/A\+B/)
  chat.expired=true;chat.turns=[];await toggle()
  await p.locator('.nx-expired').waitFor()
  assert.equal(await msg.inputValue(),'')
  assert.equal(await find.count(),0)
  assert.equal(await p.getByText(/A\+B/).count(),0)
  chat.expired=false
  await p.close()

  const phone=await open(true)
  const mobile=phone.getByLabel('给管家发消息')
  const dictation=name=>phone.getByRole('button',{name,exact:true})
  const heard=text=>phone.evaluate(transcript=>window.dictation.active.onresult({
    resultIndex:0,results:[{isFinal:true,0:{transcript}}]
  }),text)
  await mobile.fill('请整理')
  await dictation('语音输入').click()
  assert.match(await phone.getByRole('dialog').innerText(),/麦克风.*服务商.*草稿/s)
  await dictation('取消').click()
  assert.equal(await phone.evaluate(()=>window.dictation.starts),0)
  await dictation('语音输入').click()
  await dictation('开始听写').click()
  await dictation('停止听写').waitFor()
  await heard('最新记录')
  await dictation('语音输入').waitFor()
  assert.equal(await mobile.inputValue(),'请整理最新记录')
  await dictation('语音输入').click()
  await dictation('开始听写').click()
  await dictation('停止听写').click()
  await heard('过期的识别结果')
  assert.equal(await mobile.inputValue(),'请整理最新记录')
  assert.equal(await phone.evaluate(()=>window.dictation.stops),2)
  assert.equal(messages.length,3,'语音只写草稿')
  await mobile.fill('留在手机上');await mobile.press('Enter')
  assert.equal(await mobile.inputValue(),'留在手机上\n')
  for(const [width,height] of [[320,570],[375,812],[390,410],[412,880]])await fits(phone,width,height)
  assert.equal(messages.length,3)
  await phone.close()

  // A Codex check only refreshes the connection. No prompt is posted until send.
  chat.engine={provider:'codex',state:'error',model:'Codex · GPT-6.1 Sol',detail:'未登录 Codex'}
  chat.turns=[{...answer('one','起草邮件',true),model:chat.engine.model}]
  const cloud=await open(true)
  const action=name=>cloud.getByRole('button',{name,exact:true})
  const field=cloud.getByLabel('给管家发消息')
  const scope=cloud.locator('#nx-codex-scope')
  const status=cloud.locator('.nx-engine')
  await field.fill('检查草稿')
  assert(await action('发送消息').isDisabled())
  assert.match(await status.innerText(),/暂不可用/)
  assert.doesNotMatch(await cloud.locator('body').innerText(),/本机运行|本机模型|不外发/)
  assert.match(await scope.innerText(),/获准引用.*Codex.*账户额度/)
  assert.match(await field.getAttribute('aria-describedby'),/nx-codex-scope/)
  await fits(cloud,320,570)
  await action('发送范围').click()
  const scopeInfo=cloud.getByRole('dialog')
  assert.match(await scopeInfo.innerText(),/允许 Codex 引用记忆.*最多四条.*操作规划/s)
  assert.doesNotMatch(await scopeInfo.innerText(),/不会读取个人记忆/)
  assert.match(await scopeInfo.innerText(),/按需选择资料.*页面内容和工具结果.*无人值守的定时巡查不会调用 Codex.*执行中心须另选 Codex 并确认范围.*仍需批准/s)
  await scopeInfo.getByRole('button',{name:'关闭'}).click()
  chat.engine.state='ready'
  await action('重新检查').click()
  await status.getByText('联网就绪').waitFor()
  assert.equal(messages.length,3)
  assert.equal(await field.inputValue(),'检查草稿')
  await openChatMenu(cloud)
  await action('持续跟进').click()
  assert.match(await scope.innerText(),/不会调用/)
  await openChatMenu(cloud)
  await action('对话').click()
  await action('编辑').click()
  await cloud.getByLabel('编辑文稿').fill('未授权的业务修改')
  await action('完成编辑').click()
  await selectSource(cloud,'general')
  assert.match(await scope.innerText(),/通用问答或文稿/)
  await action('发送范围').click()
  assert.match(await scopeInfo.innerText(),/允许 Codex 引用记忆.*普通问答.*最多四条/s)
  await scopeInfo.getByRole('button',{name:'关闭'}).click()
  for(const [width,height] of [[320,570],[375,812],[390,410],[768,840],[1360,860]]){
    await fits(cloud,width,height)
    assert(await scope.isVisible())
    assert(await status.locator('b').evaluate(el=>el.offsetWidth>0&&el.scrollWidth<=el.clientWidth+1),'model clipped at '+width)
  }
  hold=Promise.withResolvers()
  const request=cloud.waitForRequest(r=>r.url().endsWith('/v1/chat/send'))
  await action('发送消息').click()
  await request
  assert.equal(messages.at(-1).source,'general')
  assert.equal(messages.at(-1).edited,undefined)
  await status.getByText('正在回答').waitFor()
  await action('停止生成').click()
  hold.resolve();hold=undefined
  await cloud.getByText(/已停止生成。已发给 Codex/).waitFor()
  assert.equal(await currentSource(cloud),'general','中断重试不可扩大资料权限')
  assert.equal(await field.inputValue(),'检查草稿')
  assert.equal(messages.length,4)
  const inbox={rev:1,historyRev:1,asOf:new Date().toISOString(),items:[],quiet:false,timeZone:'UTC',
    settings:{recall:true,collect:false,decisions:false,quiet:false,from:'22:00',to:'07:00'}}
  await cloud.route(origin+'/v1/companion',route=>{
    if(route.request().method()==='POST'){
      const cmd=route.request().postDataJSON()
      assert.equal(cmd.op,'configure')
      assert.equal(cmd.rev,inbox.rev)
      inbox.rev++
      inbox.settings=cmd.settings
    }
    return route.fulfill({json:inbox})
  })
  await action('发送范围').click()
  await cloud.getByRole('link',{name:'管理记忆设置'}).click()
  const primary=cloud.getByRole('checkbox',{name:'在新对话中引用记忆'})
  const share=cloud.getByRole('checkbox',{name:'允许 Codex 引用记忆'})
  await primary.waitFor()
  await cloud.locator('#cm-settings:focus').waitFor()
  const withCodex=cloud.getByRole('button',{name:'开启并允许 Codex 引用',exact:true})
  assert.equal(await withCodex.count(),0)
  assert.equal(await share.count(),0,'旧版或未配对的收件箱不能开启联网引用')
  inbox.canShareRecall=true
  await cloud.reload()
  await share.waitFor()
  assert.equal(await primary.isChecked(),true)
  assert.equal(await share.isChecked(),false,'已有本机记忆授权不能自动扩展到 Codex')
  await fits(cloud,320,570)
  assert.match(await cloud.locator('.cm-settings').innerText(),/允许 Codex 引用记忆.*普通问答和选择工具.*最多 8 条.*自动记住.*不会增加操作权限/s)
  const change=async(control,local,external)=>{
    const done=cloud.waitForResponse(r=>r.url()===origin+'/v1/companion'&&r.request().method()==='POST')
    await control.click()
    await done
    await cloud.locator('.cm-settings input:enabled').first().waitFor()
    assert.equal(inbox.settings.recall,local)
    assert.equal(!!inbox.settings.externalRecall,external)
    assert.equal(await primary.isChecked(),local)
    assert.equal(await share.isChecked(),external)
  }
  const quickLocal=cloud.getByRole('button',{name:'开启本地记忆',exact:true})
  const legacy={...inbox.settings}
  await change(withCodex,true,true)
  assert.deepEqual(inbox.settings,{...legacy,collect:true,autoSave:true,externalRecall:true,planningRecall:true})
  inbox.settings={...legacy}
  await cloud.reload()
  await change(primary,false,false)
  await change(quickLocal,true,false)
  assert.deepEqual(inbox.settings,{...legacy,collect:true,recall:true,autoSave:true})
  assert.equal(await quickLocal.count(),0)
  // Upgrading a previously paired notebook must preserve its narrower grant.
  inbox.settings={...legacy,externalRecall:true}
  await cloud.reload()
  await change(quickLocal,true,true)
  assert.deepEqual(inbox.settings,{...legacy,collect:true,autoSave:true,externalRecall:true})
  assert.match(await cloud.locator('.cm-settings').innerText(),/最多 4 条手动确认/)
  await change(primary,false,false)
  await change(primary,true,false)
  await change(primary,false,false)
  await change(share,true,true)
  const planning=cloud.getByRole('checkbox',{name:'同时用于选择工具'})
  assert.ok(await planning.isChecked())
  await change(planning,true,true)
  assert.equal(inbox.settings.planningRecall,false)
  assert.match(await cloud.locator('.cm-settings').innerText(),/最多 4 条手动确认/)
  await change(planning,true,true)
  await change(share,true,false)
  assert.ok(!inbox.settings.planningRecall)
  await change(share,true,true)
  await change(primary,false,false)
  await cloud.close()
  Object.assign(session,{localDesktop:true,desktopAgent:true})
  const desktop=await open()
  await desktop.getByLabel('给管家发消息').fill('给我一个建议')
  const editor=desktop.locator('.nx-editor')
  assert.doesNotMatch(await editor.innerText(),/启用看图|仅对话|自动选择资料|电脑模式|用已有职责办理/)
  assert.equal(await editor.getByLabel('选择资料来源').count(),0)
  await desktop.getByRole('button',{name:'发送范围',exact:true}).click()
  const desktopScope=desktop.getByRole('dialog')
  assert.match(await desktopScope.innerText(),/允许 Codex 引用记忆.*最多四条.*操作规划/s)
  assert.match(await desktopScope.innerText(),/截图/)
  await desktopScope.getByRole('button',{name:'关闭'}).click()
  await openChatMenu(desktop)
  await desktop.getByRole('button',{name:'用已有职责办理'}).waitFor()
  await fits(desktop,320,570)
  await desktop.keyboard.press('Escape')
  assert.equal(await desktop.getByRole('button',{name:'快捷操作',exact:true}).getAttribute('aria-expanded'),'false')
  await fits(desktop,320,570)
  assert(await desktop.locator('#nx-codex-scope').isVisible())
  assert.equal(messages.length,4,'修改设置和查看提示不发送问题')
  assert.deepEqual(errors,[])
  console.log('PASS  chat, drafts, transfers, reconnection, owner isolation, search, keyboard, scroll, revocation, phone and Codex scope/retry/stop')
}finally{
  hold?.resolve()
  await browser.close()
}
