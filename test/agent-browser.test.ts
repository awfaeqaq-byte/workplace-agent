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

async function setup(t:TestContext,acceptDownloads=true){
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
    validateUrl:async s=>{if(new URL(s).origin!=='https://desk.test')throw Error('禁止跨站');return s},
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
