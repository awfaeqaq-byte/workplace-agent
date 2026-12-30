import {test,before,after,type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {setTimeout as wait} from 'node:timers/promises'
import {chromium,type Browser} from 'playwright'
import {DeskBrowser} from '../server/agent/browser.ts'
import type {WebAction} from '../shared/workspace.ts'

async function start(){
  let error:unknown
  for(const channel of [undefined,'chrome','msedge']){
    try{return await chromium.launch({channel,headless:true,args:['--disable-background-networking','--disable-sync','--disable-component-update']})}
    catch(e){error=e}
  }
  throw error
}
let browser:Browser
before(async()=>{browser=await start()})
after(async()=>{await browser?.close()})

const initial='https://desk.test/'
const fixture='<!doctype html><meta charset="utf-8"><title>客户资料</title>'+
  '<h1>今日路线</h1><p>从甲仓出发到乙仓，全程 13 公里。</p>'+
  '<form id="order" action="/orders"><label>货品<input id="q" name="query" placeholder="搜索" value="人工私有字段"></label>'+
  '<select aria-label="仓库" name="depot"><option value="a">甲仓</option><option value="b">乙仓</option></select>'+
  '<button id="go">确认付款</button></form>'+
  '<input aria-label="账号口令" type="password" value="不应展示口令">'+
  '<input type="file"><input type="hidden" value="私密编号"><div hidden>不可见记录</div>'+
  '<button disabled>禁用按钮</button>'+
  '<a href="/next">站内跳转</a> <a href="/popup" target="_blank">新标签</a> '+
  '<a id="doc" download="test.csv">报表下载</a> <a id="large" download="large.csv">大文件</a> '+
  '<script>document.getElementById("doc").href=URL.createObjectURL(new Blob(["a,b\\n1,2\\n"]));'+
  'document.getElementById("large").href=URL.createObjectURL(new Blob([new Uint8Array(8388609)]));</script>'+
  '<a id="legacy" tabindex="0" style="display:inline-block" onclick="this.textContent=&quot;已展开&quot;">传统菜单</a> '+
  '<button onclick="alert(1)">提示窗口</button>'+
  '<div style="height:850px"></div><button>下方操作</button><p>尾部材料</p>'

async function setup(t:TestContext,acceptDownloads=true,validating?:(url:string)=>Promise<void>){
  // Ephemeral context, synthetic fulfilments only. No real profile, user
  // browser, listening server, external resource or operating-system files.
  const context=await browser.newContext({viewport:{width:1060,height:610},acceptDownloads,serviceWorkers:'block',offline:true})
  t.after(()=>context.close())
  await context.route('**/*',async route=>{
    const u=new URL(route.request().url())
    if(u.origin!=='https://desk.test')return route.abort()
    if(u.pathname==='/export')return route.fulfill({contentType:'application/octet-stream',body:'streamed',
      headers:{'content-disposition':'attachment; filename="paper.txt"'}})
    return route.fulfill({contentType:'text/html;charset=utf-8',body:u.pathname==='/'?fixture:
      '<title>单据明细</title><p>已到达下一页面 '+u.pathname+'</p>'})
  })
  const files:{name:string;bytes:Buffer}[]=[],log:string[]=[]
  const desk=new DeskBrowser(context,{
    validateUrl:async s=>{if(new URL(s).origin!=='https://desk.test')throw Error('禁止跨站');await validating?.(s);return s},
    download:async(name,bytes)=>{files.push({name,bytes})},status:x=>{log.push(x)}
  })
  const act=(tool:WebAction['tool'],target='',value='',signal=new AbortController().signal)=>desk.act({tool,target,value},signal)
  await desk.init(initial)
  const page=context.pages()[0]
  return {context,desk,act,files,log,page}
}
function id(text:string,name:string){
  const line=text.split('\n').find(x=>/^\[\d+\] /.test(x)&&x.includes(name))
  assert.ok(line,'没有找到控件 '+name+'\n'+text)
  return line.match(/^\[(\d+)\]/)![1]
}

test('隔离浏览器 · 只给可操作编号，隐藏表单值、禁用项和视区外记录，提供 JPEG 帧',async t=>{
  const {desk,act,page}=await setup(t)
  const s=await desk.observe()
  assert.match(s,/正文.*\n.*今日路线/)
  assert.match(s,/全程 13 公里/)
  assert.doesNotMatch(s,/人工私有字段|不应展示口令|不可见记录|私密编号|Choose File|下方操作|尾部材料/)
  assert.doesNotMatch(s.split('\n正文')[0],/禁用按钮/)
  assert.match(await desk.describe(id(s,'确认付款')),/orders/)
  assert.match(await desk.describe(id(s,'账号口令')),/password/)
  await assert.rejects(act('fill',id(s,'账号口令'),'abc'),/本人接管/)
  await assert.rejects(act('click','button'),/控件编号/)
  await assert.rejects(act('open','javascript:alert(1)'),/地址/)
  await assert.rejects(act('open','https://external.test'))
  await assert.rejects(act('open','https://u:p@desk.test/'))
  await assert.rejects(act('press','Control+V'))
  await assert.rejects(desk.input({type:'key',key:'Control+O'}))
  assert.equal(await page.evaluate(()=>typeof navigator.clipboard),'undefined')
  const jpg=await desk.frame()
  assert.deepEqual([...jpg.subarray(0,3)],[255,216,255])
  assert.equal(jpg.length<8*1024*1024,true)
  assert.equal((await desk.viewport()).width,1060)
  await act('scroll','down')
  const lower=await desk.observe()
  assert.match(lower,/下方操作/)
  assert.match(lower,/尾部材料/)
  await act('scroll','up')
  assert.match(await desk.observe(),/全程 13 公里/)
})

test('隔离浏览器 · 选择、填写与按键各自独立，确认按键取得表单上下文，旧引用失效',async t=>{
  const {desk,act,page}=await setup(t)
  const first=await desk.observe()
  await act('fill',id(first,'仓库'),'乙仓')
  assert.equal(await page.locator('select').inputValue(),'b')
  await assert.rejects(act('click',id(first,'确认付款')),/重新读取/)
  const current=await desk.observe()
  const target=id(current,'货品')
  await act('fill',target,'自定义货物')
  assert.equal(await page.locator('#q').inputValue(),'自定义货物')
  assert.equal(page.url(),initial)
  const result=await desk.observe()
  assert.doesNotMatch(result,/自定义货物/)
  assert.match(await desk.describe('Enter'),/确认付款/)
  await assert.rejects(act('press','Enter','',AbortSignal.abort()),{name:'AbortError'})
  assert.equal(page.url(),initial)
  await act('press','Enter')
  assert.match(page.url(),/\/orders\?query=/)
  await act('back')
  assert.equal(page.url(),initial)
  const ref=id(await desk.observe(),'确认付款')
  await desk.describe(ref)
  await page.locator('#go').evaluate(e=>{e.textContent='即时转账'})
  await assert.rejects(act('click',ref),/重新读取/)
  assert.equal(page.url(),initial)
})

test('隔离浏览器 · 表单已发送但新文档仍在途中，不把旧页面交给下一步，也不重复提交',async t=>{
  const {desk,act,page}=await setup(t)
  let sends=0
  await page.route('**/orders?*',async route=>{
    sends++
    await wait(650)
    await route.fulfill({contentType:'text/html;charset=utf-8',body:'<h1>已经收到</h1>'})
  })
  await act('fill',id(await desk.observe(),'货品'),'样品')
  await desk.describe('Enter')
  await act('press','Enter')
  assert.match(page.url(),/\/orders\?query=/)
  assert.match(await desk.observe(),/已经收到/)
  assert.equal(sends,1)
})

test('隔离浏览器 · 按键已发送时只中断等待，跳转未落定时不再次按键或采纳旧原文',{timeout:12000},async t=>{
  const {desk,act,page}=await setup(t)
  const sent=Promise.withResolvers<void>(),release=Promise.withResolvers<void>()
  let count=0
  await page.route('**/orders?*',async route=>{
    count++
    sent.resolve()
    await release.promise
    await route.fulfill({contentType:'text/html;charset=utf-8',body:'<h1>已接收表单</h1>'})
  })
  await act('fill',id(await desk.observe(),'货品'),'合成资料')
  const stop=new AbortController()
  const attempt=act('press','Enter','',stop.signal)
  try{
    await sent.promise
    await wait(180)
    stop.abort()
    await assert.rejects(attempt,{name:'AbortError'})
    await assert.rejects(desk.observe(),/重新读取/)
    await assert.rejects(act('press','Enter'),/重新读取/)
  }finally{release.resolve()}
  await page.waitForURL(/\/orders\?query=/)
  assert.match(await desk.observe(),/已接收表单/)
  assert.equal(count,1)
})

test('隔离浏览器 · 标签切换、控件补读、弹窗取消、人工坐标键盘与导航',async t=>{
  const {desk,act,page,log}=await setup(t)
  const before=await desk.observe()
  await act('click',id(before,'传统菜单'))
  assert.match(await desk.observe(),/已展开/)
  await act('click',id(await desk.observe(),'提示窗口'))
  assert.ok(log.some(x=>/弹窗已取消/.test(x)))
  await act('click',id(await desk.observe(),'新标签'))
  let vp=await desk.viewport()
  assert.equal(vp.tabs.length,2)
  assert.equal(vp.activeTab,1)
  assert.match(vp.url,/popup/)
  await desk.input({type:'tab',index:0})
  await desk.input({type:'closeTab',index:1})
  vp=await desk.viewport()
  assert.equal(vp.tabs.length,1)
  const box=await page.locator('#q').boundingBox()
  assert.ok(box)
  await desk.input({type:'click',x:box.x+12,y:box.y+9})
  await desk.input({type:'key',key:'Control+a'})
  await desk.input({type:'text',text:'人工输入'})
  assert.equal(await page.locator('#q').inputValue(),'人工输入')
  await desk.input({type:'wheel',x:500,y:300,deltaY:500})
  await wait(100)
  assert.ok(await page.evaluate(()=>scrollY>0))
  await desk.input({type:'navigate',url:initial+'next'})
  assert.match(await desk.observe(),/已到达下一页面/)
  await desk.input({type:'back'})
  await desk.input({type:'forward'})
  await desk.input({type:'reload'})
  assert.equal((await desk.viewport()).url,initial+'next')
  await assert.rejects(desk.input({type:'click',x:-1,y:1}))
})

test('隔离浏览器 · 下载只交付缓冲区，超过 8 MB 不保存',async t=>{
  const {desk,act,files}=await setup(t)
  const result=await act('click',id(await desk.observe(),'报表下载'))
  assert.match(result,/下载已保存/)
  assert.equal(files.length,1)
  assert.equal(files[0].name,'test.csv')
  assert.equal(files[0].bytes.toString(),'a,b\n1,2\n')
  assert.match(await act('click',id(await desk.observe(),'大文件')),/8 MB/)
  assert.equal(files.length,1)
})

test('隔离浏览器 · 截图完成前同址重载，拒绝将旧画面交给新页面',async t=>{
  const {desk,page}=await setup(t)
  const screenshot=page.screenshot.bind(page)
  t.mock.method(page,'screenshot',async(...args:Parameters<typeof screenshot>)=>{
    const old=await screenshot(...args)
    await page.reload()
    await page.evaluate(()=>{document.body.textContent='已切换到新的记录'})
    return old
  },{times:1})
  await assert.rejects(desk.frame(),/重新读取/)
  assert.ok((await desk.frame()).length>0)
  assert.match(await desk.observe(),/已切换到新的记录/)
})

test('隔离浏览器 · 读取标题期间后台标签同址重载，不混用过期标题与现有标签',async t=>{
  const {desk,page,context}=await setup(t)
  const active=await context.newPage()
  await active.goto(initial+'next')
  const title=page.title.bind(page)
  t.mock.method(page,'title',async()=>{
    const old=await title()
    await page.reload()
    await page.evaluate(()=>{document.title='新记录'})
    return old
  },{times:1})
  await assert.rejects(desk.viewport(),/重新读取/)
  const vp=await desk.viewport()
  assert.equal(vp.tabs[0].title,'新记录')
  assert.equal(vp.title,'单据明细')
})

test('隔离浏览器 · 接管画面绑定外部标签和拖放终点，编辑值与旁边的时钟更新不打断操作',async t=>{
  const {desk,page}=await setup(t)
  await page.setContent(`<article><label for="field">甲仓</label><input id="field"></article>
    <ul><li data-id="r2"><time>10</time><button aria-labelledby="caption">查看</button></li></ul><span id="caption">甲单</span>`)
  const center=async(selector:string)=>{
    const box=await page.locator(selector).boundingBox()
    assert.ok(box)
    return {x:box.x+box.width/2,y:box.y+box.height/2}
  }
  const start=await center('input'),end=await center('button')
  const code=desk.viewedFrames.code(await desk.frame(true))
  assert.ok(code)
  await page.locator('input').fill('接管时自己填入的值')
  await page.locator('time').evaluate(el=>{el.textContent='11'})
  const hit=(p:typeof start)=>desk.acceptsFrame(code,{type:'click',...p})
  assert.equal(await hit(start),true)
  assert.equal(await hit(end),true)
  await page.locator('#caption').evaluate(el=>{el.textContent='乙单'})
  assert.equal(await hit(end),false)
  assert.equal(await desk.acceptsFrame(code,{type:'drag',...start,toX:end.x,toY:end.y}),false)
  await page.locator('label').evaluate(el=>{el.textContent='乙仓'})
  assert.equal(await hit(start),false)
})

test('隔离浏览器 · 长文字编辑跨过旧截图回收仍可发送，重载和交还均撤销原画面',async t=>{
  const {desk,page}=await setup(t)
  const capture=async()=>desk.viewedFrames.code(await desk.frame(true))!
  const old=await capture()
  const typing={type:'text' as const,text:'仍在编辑'}
  for(let i=0;i<25;i++)await capture()
  assert.equal(await desk.acceptsFrame(old,typing),true)
  assert.equal(await desk.acceptsFrame(old,{type:'click',x:5,y:5}),false)
  await page.reload()
  assert.equal(await desk.acceptsFrame(old,typing),false)
  const current=await capture()
  assert.equal(await desk.acceptsFrame(current,typing),true)
  desk.viewedFrames.clear()
  assert.equal(await desk.acceptsFrame(current,typing),false)
})

test('隔离浏览器 · 拦截未完成点击时中止，不排队补点或执行其他按键',async t=>{
  const {desk,act,page}=await setup(t)
  const target=id(await desk.observe(),'确认付款')
  await page.evaluate(()=>{
    const cover=document.createElement('div')
    cover.id='cover'
    cover.style.cssText='position:fixed;inset:0;z-index:1000'
    document.body.append(cover)
  })
  const controller=new AbortController()
  const pending=act('click',target,'',controller.signal)
  await wait(90)
  await assert.rejects(act('press','Enter'),/上一条/)
  controller.abort()
  await assert.rejects(pending,{name:'AbortError'})
  await page.locator('#cover').evaluate(el=>el.remove())
  await wait(400)
  assert.equal(page.url(),initial)
})

test('隔离浏览器 · 等待遮挡完整超时，移除遮挡后不补点，必须重读后操作',async t=>{
  const {desk,act,page}=await setup(t)
  await page.setContent('<button onclick="document.title+=1">查看详情</button>')
  const target=id(await desk.observe(),'查看详情')
  await page.evaluate(()=>{
    const cover=document.createElement('div')
    cover.id='cover'
    cover.style.cssText='position:fixed;inset:0;z-index:1000'
    document.body.append(cover)
  })
  await assert.rejects(act('click',target),/重新读取/)
  await page.locator('#cover').evaluate(el=>el.remove())
  await wait(550)
  assert.equal(await page.title(),'')
  await assert.rejects(desk.describe(target),/重新读取/)
  await act('click',id(await desk.observe(),'查看详情'))
  assert.equal(await page.title(),'1')
})

test('隔离浏览器 · 同一个按钮等待遮挡解除时改变用途，不按旧名称点击新目标',async t=>{
  const {desk,act,page}=await setup(t)
  await page.setContent('<button id="go" onclick="document.title=this.textContent">查看记录甲</button>')
  const target=id(await desk.observe(),'查看记录甲')
  await desk.describe(target)
  await page.evaluate(()=>{
    const cover=document.createElement('div')
    cover.id='loading'
    cover.style.cssText='position:fixed;inset:0;z-index:1000'
    document.body.append(cover)
  })
  const pending=assert.rejects(act('click',target),/重新读取/)
  await wait(180)
  await page.evaluate(()=>{
    document.querySelector('#go')!.textContent='查看记录乙'
    document.querySelector('#loading')!.remove()
  })
  await pending
  assert.equal(await page.title(),'')
  await page.locator('#go').evaluate(e=>{e.textContent='查看记录甲'})
  await assert.rejects(desk.describe(target),/重新读取/)
  const fresh=id(await desk.observe(),'查看记录甲')
  await act('click',fresh)
  assert.equal(await page.title(),'查看记录甲')
})

test('隔离浏览器 · 按下指针时才换目标，也不能让最后的点击交给新记录',async t=>{
  const {desk,act,page}=await setup(t)
  await page.setContent(`<button onpointerdown="this.textContent='查看乙仓'" onclick="document.title=this.textContent">查看甲仓</button>`)
  const target=id(await desk.observe(),'查看甲仓')
  await desk.describe(target)
  const result=await act('click',target).then(()=>'',e=>String(e.message))
  assert.equal(await page.title(),'')
  assert.match(result,/重新读取/)
  await act('click',id(await desk.observe(),'查看乙仓'))
  assert.equal(await page.title(),'查看乙仓')
})

test('隔离浏览器 · 按下指针后目标被替换，不把未送达的点击报告为成功',async t=>{
  const {desk,act,page}=await setup(t)
  await page.setContent(`<main onclick="document.title=this.textContent">
    <button onpointerdown="this.outerHTML='<button>查看乙仓</button>'">查看甲仓</button></main>`)
  const target=id(await desk.observe(),'查看甲仓')
  await desk.describe(target)
  await assert.rejects(act('click',target),/重新读取/)
  assert.equal(await page.title(),'')
})

for(const [scenario,hook] of [
  ['聚焦改名',`onfocus="this.setAttribute('aria-label','乙仓')"`],
  ['聚焦跳到他人字段',`onfocus="document.getElementById('other').focus()"`],
  ['写入前改名',`onbeforeinput="this.setAttribute('aria-label','乙仓')"`]
])test('隔离浏览器 · '+scenario+'，旧表单不得把文字写错位置',async t=>{
  const {desk,act,page}=await setup(t)
  await page.setContent(`<label>甲仓<input ${hook}></label><label>乙仓<input id="other"></label>`)
  const target=id(await desk.observe(),'甲仓')
  await desk.describe(target)
  const values=()=>page.evaluate(()=>Array.from(document.querySelectorAll('input'),el=>el.value))
  const result=await act('fill',target,'甲仓单号').then(()=>'',e=>String(e.message))
  assert.deepEqual(await values(),['',''])
  assert.match(result,/重新读取/)
  await act('fill',id(await desk.observe(),'乙仓'),'已核对')
  assert.equal((await values()).join(''),'已核对')
})

test('隔离浏览器 · 网页明确拒绝输入，不得报告已填写',async t=>{
  const {desk,act,page}=await setup(t)
  await page.setContent('<input aria-label="编号" onbeforeinput="event.preventDefault()">')
  const target=id(await desk.observe(),'编号')
  await desk.describe(target)
  await assert.rejects(act('fill',target,'123'),/重新读取|未接受/)
  assert.equal(await page.locator('input').inputValue(),'')
  await assert.rejects(desk.describe(target),/重新读取/)
})

test('隔离浏览器 · 缺失的下拉选项不能等到控件换人后补选',async t=>{
  const {desk,act,page}=await setup(t)
  await page.setContent('<select aria-label="甲仓"><option value="a">已核对</option></select>')
  const target=id(await desk.observe(),'甲仓')
  const attempted=act('fill',target,'b').then(()=>'',e=>String(e.message))
  await wait(160)
  await page.evaluate(()=>{
    const select=document.querySelector('select')!
    select.setAttribute('aria-label','乙仓')
    select.add(new Option('待核对','b'))
  })
  const result=await attempted
  assert.equal(await page.locator('select').inputValue(),'a')
  assert.match(result,/选项|重新读取/)
  await act('fill',id(await desk.observe(),'乙仓'),'b')
  assert.equal(await page.locator('select').inputValue(),'b')
})

test('隔离浏览器 · 虚拟表格换行和输入标签换人使之前的同名控件作废',async t=>{
  const {desk,page}=await setup(t)
  await page.setContent('<table><tr><td id="r">甲仓</td><td><button>查看</button></td></tr></table>'+
    '<label for="x">甲仓数量</label><input id="x" placeholder="库存">')
  const view=await desk.observe()
  const row=id(view,'查看'),field=id(view,'甲仓数量')
  await page.evaluate(()=>{
    document.querySelector('#r')!.textContent='乙仓'
    document.querySelector('label')!.textContent='乙仓数量'
  })
  await assert.rejects(desk.describe(row),/重新读取/)
  await assert.rejects(desk.describe(field),/重新读取/)
})

for(const change of ['弹出标签','同址重载'])test('隔离浏览器 · 核验地址时'+change+'，不把导航交给变化后的标签页',async t=>{
  const checking=Promise.withResolvers<void>(),resume=Promise.withResolvers<void>()
  const {desk,page,context,act}=await setup(t,true,async url=>{
    if(url.endsWith('/next')){checking.resolve();await resume.promise}
  })
  const pending=assert.rejects(act('open',initial+'next'),/重新读取/)
  await checking.promise
  const tab=change==='弹出标签'?await context.newPage():page
  if(tab===page)await page.reload()
  const current=tab.url()
  resume.resolve()
  await pending
  assert.equal(tab.url(),current)
  assert.equal(page.url(),initial)
  await act('open',initial+'next')
  assert.equal((await desk.viewport()).url,initial+'next')
})

test('隔离浏览器 · 渲染进程崩溃后，原文档和旧编号均失效',async t=>{
  const {desk,page,context}=await setup(t)
  const target=id(await desk.observe(),'站内跳转')
  const key=desk.documentKey!,version=desk.pageVersion
  assert.equal(desk.hasDocument(key,initial),true)
  const session=await context.newCDPSession(page)
  const crashed=page.waitForEvent('crash',{timeout:5000})
  void session.send('Page.crash').catch(()=>{})
  await crashed
  assert.equal(desk.hasDocument(key,initial),false)
  assert.notEqual(desk.pageVersion,version)
  assert.equal(desk.pageExcerpt,'')
  await assert.rejects(desk.describe(target),/重新读取/)
  await desk.input({type:'reload'})
  assert.equal(context.pages().length,1)
  assert.notEqual(context.pages()[0],page)
  assert.notEqual(desk.documentKey,key)
  assert.match(await desk.observe(),/今日路线/)
})

test('隔离浏览器 · 最后一个页面关闭后旧操作失败，但不把后续新请求永久锁住',async t=>{
  const {desk,act,page}=await setup(t)
  const target=id(await desk.observe(),'站内跳转')
  await page.close()
  await assert.rejects(act('click',target),/关闭|重新读取/)
  await act('open',initial+'next')
  assert.match(await desk.observe(),/单据明细/)
  await assert.rejects(act('click',target),/重新读取/)
})

test('隔离浏览器 · 只读字段等待期间即使复用为别人的输入框也不能补写',async t=>{
  const {desk,act,page}=await setup(t)
  await page.setContent('<label for="x">甲仓</label><input id="x" readonly>')
  const target=id(await desk.observe(),'甲仓')
  await desk.describe(target)
  const pending=act('fill',target,'甲仓内容').then(()=>'',e=>String(e.message))
  await wait(180)
  await page.evaluate(()=>{
    document.querySelector('label')!.textContent='乙仓'
    document.querySelector('input')!.readOnly=false
  })
  const result=await pending
  assert.match(result,/只读|重新读取|可编辑/)
  assert.equal(await page.locator('input').inputValue(),'')
  await act('fill',id(await desk.observe(),'乙仓'),'乙仓内容')
  assert.equal(await page.locator('input').inputValue(),'乙仓内容')
})

test('隔离浏览器 · 一轮读取中内容和无障碍名称改变，不能把甲的描述指向乙的控件',async t=>{
  const {desk,act,page}=await setup(t)
  await page.setContent('<p>甲仓记录</p><button aria-label="查看甲仓" onclick="document.title=this.ariaLabel">查看</button>')
  // Pause only delivery of Chromium's real accessibility snapshot. Both
  // the DOM and the returned handle are from the actual offline page.
  const capture=page.ariaSnapshotJSON.bind(page)
  let first=true
  page.ariaSnapshotJSON=async options=>{
    const result=await capture(options)
    if(first){
      first=false
      await page.evaluate(()=>{
        document.querySelector('p')!.textContent='乙仓记录'
        document.querySelector('button')!.ariaLabel='查看乙仓'
      })
    }
    return result
  }
  const snapshot=await desk.observe()
  assert.doesNotMatch(snapshot,/甲仓/)
  assert.match(snapshot,/乙仓记录/)
  const target=id(snapshot,'查看乙仓')
  await act('click',target)
  assert.equal(await page.title(),'查看乙仓')
})

test('隔离浏览器 · 内嵌网页在读取中换人，不把旧名称绑定给新按钮',async t=>{
  const {desk,act,page}=await setup(t)
  await page.setContent('<iframe></iframe>')
  const frame=page.frames()[1]
  await frame.setContent('<button aria-label="甲仓" onclick="parent.document.title=this.ariaLabel">查看</button>')
  const capture=page.ariaSnapshotJSON.bind(page)
  t.mock.method(page,'ariaSnapshotJSON',async(...args:Parameters<typeof capture>)=>{
    const result=await capture(...args)
    await frame.locator('button').evaluate(button=>{button.ariaLabel='乙仓'})
    return result
  },{times:1})
  const snapshot=await desk.observe()
  assert.doesNotMatch(snapshot,/甲仓/)
  const target=id(snapshot,'乙仓')
  await desk.describe(target)
  await act('click',target)
  assert.equal(await page.title(),'乙仓')
})

test('隔离浏览器 · 同名内嵌表单刷新后旧的回车确认失效',async t=>{
  const {desk,act,page}=await setup(t)
  const frame='<form onsubmit="parent.document.title=\'已提交\';return false"><input name="code"><button>查询</button></form>'
  await page.setContent('<iframe></iframe>')
  const replace=async()=>{
    const ready=page.waitForEvent('framenavigated',f=>f!==page.mainFrame())
    await page.locator('iframe').evaluate((el,html)=>{(el as HTMLIFrameElement).srcdoc=html},frame)
    await ready
    await page.frameLocator('iframe').locator('input').focus()
  }
  await replace()
  await desk.describe('Enter')
  await replace()
  const result=await act('press','Enter').then(()=>'',e=>String(e.message))
  assert.equal(await page.title(),'')
  assert.match(result,/重新读取/)
  await desk.describe('Enter')
  await act('press','Enter')
  assert.equal(await page.title(),'已提交')
})

test('隔离浏览器 · 打开附件地址捕获下载，iframe 表单检视，刷新后的旧按键必须重新审查',async t=>{
  const {desk,act,files,page}=await setup(t)
  assert.match(await act('open',initial+'export'),/下载已保存/)
  assert.equal(files[0].name,'paper.txt')
  assert.equal(files[0].bytes.toString(),'streamed')
  await page.setContent('<iframe srcdoc="<form><label>跨帧检索<input></label><button>提交订单</button></form>"></iframe>')
  const s=await desk.observe()
  await act('fill',id(s,'跨帧检索'),'文字')
  assert.match(await desk.describe('Enter'),/提交订单/)
  await page.reload()
  await assert.rejects(act('press','Enter'),/重新读取/)
})
test('隔离浏览器 · 禁用下载目录时限量读取页面自己的 Blob，从不重放 HTTP 附件',async t=>{
  const {desk,act,files}=await setup(t,false)
  assert.match(await act('click',id(await desk.observe(),'报表下载')),/下载已保存/)
  assert.equal(files[0].bytes.toString(),'a,b\n1,2\n')
  assert.match(await act('click',id(await desk.observe(),'大文件')),/8 MB/)
  assert.match(await act('open',initial+'export'),/未保存/)
  assert.equal(files.length,1)
})
