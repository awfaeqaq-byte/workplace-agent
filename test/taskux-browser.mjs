// Exercise only the task drawer and a record card. No application server,
// profile, real task, files or external service are needed.
import assert from 'node:assert/strict'
import {resolve} from 'node:path'
import {chromium} from 'playwright'
import {build} from 'vite'

const entry=resolve('test/taskux-harness.tsx')
const harness=`
  import {createRoot} from 'react-dom/client'
  import {RuntimeTasks} from '../src/RuntimeTasks.tsx'
  import {HomeCalculation} from '../src/HomeCalculation.tsx'
  import {bindWorkspace} from '../src/workspace-intent.ts'
  import '../src/base.css'
  bindWorkspace('fixture','test-scope')
  const root=createRoot(document.getElementById('root'))
  window.showTasks=(initial='tasks')=>root.render(<RuntimeTasks initial={initial} canUseMac canUsePeers
    revision={7} onClose={()=>root.render(null)} openDesktop={()=>{}} openWork={item=>window.selected=item.href}/>)
  window.showRecord=()=>root.render(<HomeCalculation id="record" sessionRev={7}/>)
  window.showTasks()
`
const bundle=await build({configFile:false,logLevel:'error',publicDir:false,envFile:false,
  plugins:[{name:'taskux-test',resolveId:id=>id===entry?entry:null,load:id=>id===entry?harness:null}],
  define:{'process.env.NODE_ENV':'"production"'},build:{write:false,lib:{entry,formats:['iife'],name:'TaskTest'}}})
const assets=(Array.isArray(bundle)?bundle[0]:bundle).output
const origin='https://nexus.invalid'
const now=Date.now(),id='a0cf12ee-7354-48ef-8dab-9876ee7bb0e7'
const paused={source:'live',id:'job:'+id,href:'#/live?job='+id,title:'工作文件跟进',detail:'已暂停跟进',state:'stopped',updatedAt:now}
const review={source:'bridge',id:'action:abc',href:'#/bridge?action=abc',title:'工单备注',detail:'核对回执',state:'review',updatedAt:now}
const approval={...review,id:'action:xyz',href:'#/bridge?action=xyz',title:'客户备注',detail:'请批准',updatedAt:now-8000,expiresAt:now+60_000}
const running={source:'studio',id:'run:def',href:'#/studio?run=def',title:'执行委托',detail:'正在执行',state:'running',updatedAt:now}
const desktop={id:'operation',kind:'browse',state:'running',step:'awaiting_verification',updatedAt:now-1000}
const record={id:'record',rev:4,name:'设备.csv',skillName:'已核对底稿',status:'waiting',history:[]}
const peer={source:'peer',id:'peer:'+id,href:'#/handoff?peers=1&ticket='+id,title:'小组委托',detail:'队友已答复',state:'review',updatedAt:now}
const errors=[],requests=[]
const history=Array.from({length:20},(_,i)=>({...running,id:'run:archive-'+i,title:'已归档 '+i,state:'done',detail:'执行完成',updatedAt:now-i}))
const work={items:[running,review,approval,paused,...history]}
let tasks=[desktop],watch=record,peers={items:[peer]}
const browser=await chromium.launch({channel:'chrome'}).catch(()=>chromium.launch())
try{
  const p=await browser.newPage({locale:'zh-CN',serviceWorkers:'block'})
  p.setDefaultTimeout(4000)
  p.on('pageerror',e=>errors.push(e.message))
  await p.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url())
    if(url.origin!==origin){errors.push(url.origin);return route.abort()}
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="zh-CN"><body><div id="root"></div></body></html>'})
    const body=req.postDataJSON()
    if(req.headers()['x-workspace-scope']!=='test-scope'||req.headers()['x-session-revision']!=='7')errors.push('missing scope')
    requests.push([url.pathname+url.search,body])
    if(url.pathname==='/v1/runtime/tasks')return route.fulfill({json:work})
    if(url.pathname==='/v1/chat/peers/tasks')return route.fulfill({json:peers})
    if(url.pathname==='/v1/chat/desktop'&&body?.op==='tasks')return route.fulfill({json:{tasks}})
    if(url.pathname==='/v1/chat/desktop'&&body?.op==='cancel'){
      tasks=[{...desktop,id:'other'},{...desktop,state:'stopped'}]
      return route.abort('failed')
    }
    if(url.pathname==='/v1/studio/watch'&&req.method()==='GET')return route.fulfill({json:watch})
    errors.push(req.url())
    return route.abort()
  })
  await p.goto(origin)
  for(const file of assets){
    if(file.type==='chunk')await p.addScriptTag({content:file.code})
    else if(file.fileName.endsWith('.css'))await p.addStyleTag({content:file.source})
  }
  const panel=p.getByRole('dialog',{name:'任务进度'})
  const search=panel.getByRole('searchbox',{name:'搜索任务'})
  const rows=panel.locator('.rt-link')
  const button=name=>p.getByRole('button',{name,exact:true})
  const fire=name=>p.evaluate(name=>window.dispatchEvent(new Event(name)),name)
  const changed=()=>fire('nexus-runtime-changed')
  await panel.getByText('等你处理').waitFor()
  await panel.getByText(running.title).waitFor()
  await search.waitFor()
  assert.match(await rows.first().innerText(),/等你处理/)
  const reads=requests.length
  await search.fill('持续跟进　Ａ０ＣＦ12ee')
  await rows.getByText('已暂停',{exact:true}).waitFor()
  assert.equal(await rows.count(),1)
  await search.fill('核对回执')
  await rows.getByText(review.title).waitFor()
  await search.fill('no # matches')
  await panel.getByText(/没有匹配/).waitFor()
  assert.equal(await rows.count(),0)
  await search.press('Escape')
  assert.equal(await search.inputValue(),'')
  await panel.getByText('等你处理').waitFor()
  await panel.getByRole('button',{name:/^待核对/}).click()
  assert.match(await rows.first().innerText(),/客户备注/,'expiring approval before newer reviews')
  await search.fill('跟进')
  await button('清空搜索').click()
  assert.match(await rows.first().innerText(),/客户备注/,'clearing returns to the selected group')
  await panel.getByRole('button',{name:/^近期记录/}).click()
  const viewport=panel.locator('.modal-body')
  await viewport.evaluate(el=>{el.scrollTop=el.scrollHeight})
  assert.ok(await viewport.evaluate(el=>el.scrollTop>200))
  await search.fill('归档')
  await panel.getByText(/有 20 项匹配/).waitFor()
  assert.equal(await viewport.evaluate(el=>el.scrollTop),0,'see the first match when searching a long list')
  await search.press('Escape')
  await panel.getByRole('button',{name:/^进行中/}).click()
  assert.ok(requests.slice(reads).every(([path,body])=>path==='/v1/chat/desktop'&&body?.op==='tasks'),'search must stay local')
  for(const width of [320,390,1280]){
    await p.setViewportSize({width,height:710})
    assert.deepEqual(await panel.locator('.modal-body,.rt-tasks,.rt-toolbar,.rt-link,.rt-search').evaluateAll(els=>
      els.filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>el.className)),[])
  }

  // A stale approval must not spring back after losing visibility or access.
  await button('停止任务').click()
  await button('确认停止').waitFor()
  await fire('offline')
  await panel.getByText(/离线/).first().waitFor()
  await button('确认停止').waitFor({state:'hidden'})
  assert.equal(await rows.count(),0)
  await fire('online')
  await button('停止任务').waitFor()
  assert.equal(await button('确认停止').count(),0)
  assert.equal(requests.some(([,body])=>body?.op==='cancel'),false)
  await button('停止任务').click()
  await button('确认停止').click()
  await panel.getByText('已停止这项云电脑任务。').waitFor()
  assert.deepEqual(requests.flatMap(([,body])=>body?.op==='cancel'?[body]:[]),[{op:'cancel',id:desktop.id}])
  await button('停止任务').waitFor()
  await button('停止任务').click()
  await button('取消').click()

  // Delay one read past the notification, then hold the authoritative
  // response as well to detect even a temporary flash of stale content.
  async function staleRead(path,refresh,old,next,obsolete){
    const started=Promise.withResolvers(),release=Promise.withResolvers(),again=Promise.withResolvers(),finish=Promise.withResolvers()
    const timeout=AbortSignal.timeout(4500)
    const failed=new Promise((_,reject)=>timeout.addEventListener('abort',()=>reject(Error('no refresh at '+path))))
    let count=0
    await p.route(origin+path,async route=>{
      if(++count===1){started.resolve();await release.promise;return route.fulfill({json:old})}
      again.resolve()
      await finish.promise
      return route.fulfill({json:next})
    },{times:2})
    try{
      await refresh()
      await Promise.race([started.promise,failed])
      await changed()
      release.resolve()
      await Promise.race([again.promise,failed])
      await p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
      assert.doesNotMatch(await p.locator('body').innerText(),obsolete)
    }finally{release.resolve();finish.resolve()}
  }
  await search.fill('跟进')
  await staleRead('/v1/runtime/tasks',()=>button('刷新任务进度').click(),
    {items:[{...paused,title:'已撤回的跟进'}]},work,/已撤回的跟进/)
  await rows.getByText(paused.title).click()
  assert.equal(await p.evaluate(()=>window.selected),paused.href)
  await p.evaluate(()=>window.showTasks('pending'))
  await panel.getByText('未办结事项',{exact:true}).waitFor()
  await search.fill('跟进')
  await panel.getByText(/没有匹配/).waitFor()
  await button('全部任务').click()
  await panel.getByText('查看恢复选项').click()
  const peerReads=()=>requests.filter(([url])=>url==='/v1/chat/peers/tasks').length
  assert.equal(peerReads(),0,'peer history must be requested explicitly')
  await p.evaluate(()=>window.showTasks('cooperation'))
  await panel.getByText('队友已答复').waitFor()
  await search.fill('已答复')
  assert.equal(await rows.count(),1)
  peers={items:[],offline:true}
  await p.evaluate(()=>{for(let i=0;i<5;i++)window.dispatchEvent(new Event('nexus-peers-changed'))})
  await panel.getByText(/小组中继暂时离线/).waitFor()
  assert.equal(await rows.count(),0)
  assert.equal(peerReads(),2,'coalesce updates in the current tab')
  await button('任务').click()
  assert.equal(await search.inputValue(),'')
  await fire('nexus-peers-changed')
  await p.evaluate(()=>window.showRecord())
  await button('停止复算').click()
  await button('确认停止').waitFor()
  watch={...record,rev:5,name:'新设备.csv',status:'stopped'}
  await staleRead('/v1/studio/watch?id=record',changed,
    {...record,name:'撤回的旧底稿.csv'},watch,/撤回的旧底稿/)
  await p.getByText('新设备.csv').waitFor()
  assert.equal(await button('确认停止').count(),0)
  assert.equal(peerReads(),2,'leaving cooperation must unsubscribe')
  assert.deepEqual(errors,[])
  console.log('PASS 任务跨组本地查找、恢复入口、窄屏、断网清除确认、丢失停止回执只读恢复、协作合并刷新、列表与复算丢弃过时响应')
}finally{await browser.close()}
