// Mount just the peer surfaces. All mailbox responses and clipboard writes
// stay in this disposable browser context, including the synthetic invitation.
import assert from 'node:assert/strict'
import {mkdtempDisposable,readFile,writeFile,symlink} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {test} from 'node:test'
import {chromium} from 'playwright'
import {build} from 'vite'

test('小组 · 核对入组地址、邀请权限、来信处理人和离线状态',async()=>{
  await using tmp=await mkdtempDisposable(join(tmpdir(),'nexus-peerux-'))
  for(const name of ['node_modules','src'])await symlink(resolve(name),join(tmp.path,name),'junction')
  await writeFile(join(tmp.path,'entry.tsx'),`
    import {createRoot} from 'react-dom/client'
    import './src/base.css'
    import './src/live.css'
    import './src/handoff.css'
    import {PeerPanel} from './src/PeerPanel.tsx'
    import {PeerConversation} from './src/PeerConversation.tsx'
    import {PeerContacts} from './src/PeerContacts.tsx'
    createRoot(document.querySelector('main')).render(location.pathname==='/chat'
      ? <><PeerContacts revision={1} compact={false} active={{self:'alice',name:'bob'}}/>
        <PeerConversation name="bob" self="alice" sessionRev={1} onClose={()=>{}}
          onUpdate={()=>window.dispatchEvent(new Event('nexus-peers-changed'))}/></>
      : <div className="live-page ho-page peer-page"><PeerPanel dedicated actor="director" sessionRev={1}/></div>)
  `)
  await build({root:tmp.path,configFile:false,define:{"process.env.NODE_ENV":"'production'"},envDir:false,publicDir:false,logLevel:'error',
    build:{lib:{entry:'entry.tsx',formats:['es'],fileName:()=> 'ui.js',cssFileName:'ui'}}})
  const js=await readFile(join(tmp.path,'dist/ui.js')),css=await readFile(join(tmp.path,'dist/ui.css'))
  const browser=await chromium.launch({channel:'chrome'}).catch(()=>chromium.launch())
  try{
    const base='http://127.0.0.1',origin='https://example.org',code='x'.repeat(32)
    const empty={enabled:true,origin:'',tickets:[],peers:[]}
    const group={...empty,name:'alice',peers:['bob'],origin,canInvite:false}
    let box=empty
    let contact={name:'bob',pending:1,last:'received'}
    const page=await browser.newPage({viewport:{width:320,height:700},serviceWorkers:'block'})
    const errors=[],writes=[]
    page.setDefaultTimeout(4000)
    page.on('pageerror',e=>errors.push(e.message))
    await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.copied=text}}}))
    await page.route('**/*',route=>{
      const req=route.request(),url=new URL(req.url())
      if(url.origin!==base){errors.push('external');return route.abort()}
      if(url.pathname==='/ui.js')return route.fulfill({body:js,contentType:'text/javascript'})
      if(url.pathname==='/ui.css')return route.fulfill({body:css,contentType:'text/css'})
      if(url.pathname==='/v1/chat/peers/contacts')
        return route.fulfill({json:{enabled:true,name:'alice',contacts:[contact]}})
      if(url.pathname==='/v1/chat/peers'){
        if(req.method()==='POST')writes.push(req.postDataJSON())
        return route.fulfill({json:box})
      }
      return route.fulfill({contentType:'text/html',body:'<!doctype html><link rel="stylesheet" href="/ui.css"><main class="main"></main><script type="module" src="/ui.js"></script>'})
    })
    const btn=name=>page.getByRole('button',{name,exact:true})
    const fits=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    const address=page.getByLabel('中继地址')
    const password=page.getByLabel('一次性邀请码')
    const paste=(text,input=address)=>input.evaluate((el,text)=>{
      const data=new DataTransfer()
      data.setData('text/plain',text)
      el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}))
    },text)
    await page.goto(base)
    await paste(code)
    await address.pressSequentially(origin)
    assert.ok(await btn('加入小组').isEnabled(),'先粘贴邀请码再逐字填写地址')
    await address.blur()
    await paste('https://other.example.org')
    assert.equal(await password.inputValue(),'')
    await paste('https://example.org/?secret='+code)
    assert.ok(!(await address.inputValue()).includes(code))
    assert.ok(await btn('加入小组').isDisabled())
    await paste(origin+'\n'+code)
    assert.ok(await btn('加入小组').isEnabled())
    await address.fill('https://different.example.org')
    assert.ok(await btn('加入小组').isDisabled(),'改地址后不能把旧邀请码发往新中继')
    await paste(origin+'\n'+code)
    await fits()
    box=group
    await btn('加入小组').click()
    await page.getByText('如何邀请队友').click()
    await btn('复制请求').click()
    assert.match(await page.evaluate(()=>window.copied),/管理员|邀请队友/)
    assert.doesNotMatch(await page.evaluate(()=>window.copied),/example.org|alice|xxxx/)
    assert.equal(await btn('邀请队友').count(),0)
    const now=Date.now()
    const incoming=id=>({id,from:'bob',to:'alice',question:'问题 '+id,status:'pending',created:now,expires:now+3600000})
    box={...group,tickets:[incoming('manual'),incoming('auto'),{...incoming('sent'),from:'alice',to:'bob'}],
      work:[{id:'auto',status:'running',mode:'receipt',updated:now,source:'runtime'},
        {id:'manual',status:'ready',mode:'review',updated:now,source:'question',draft:'本机草稿'}]}
    await btn('刷新小组').click()
    await btn('待我答复 1').click()
    const items=page.getByRole('article')
    assert.equal(await items.count(),1)
    await page.getByLabel('答复给 bob').fill('我在编辑')
    await btn('管家处理中 1').click()
    assert.match(await items.innerText(),/问题 auto/)
    await btn('等对方答复 1').click()
    assert.match(await items.innerText(),/问题 sent/)
    await btn('全部 3').click()
    assert.equal(await page.getByLabel('答复给 bob').inputValue(),'我在编辑')
    await fits()
    box={...box,delegate:{id:'once',from:'bob',source:'runtime',mode:'review',expires:now+3600000}}
    await page.goto(base+'/chat')
    await btn('联系 bob，1 条待答复').waitFor()
    await btn('1 条待我答复').click()
    assert.equal(await btn('自主协作').getAttribute('aria-description'),'管家仅拟稿，由我答复')
    assert.equal(await page.locator('article:focus').getAttribute('data-ticket'),'manual')
    assert.equal(await btn('答复').count(),1)
    assert.equal(await page.getByRole('link',{name:'核对草稿'}).getAttribute('href'),'#/handoff?peers=1&ticket=manual')
    assert.doesNotMatch(await page.locator('.pc-log').innerText(),/本机草稿/)
    await fits()
    box={...box,delegate:undefined,work:box.work.slice(0,1),autonomy:{grants:[],items:[
      {id:'manual',peer:'bob',state:'thinking',detail:'核对授权',updated:now},
      {id:'sent',peer:'bob',state:'waiting',detail:'核对追问回执',updated:now}
    ]}}
    contact={name:'bob',pending:0,last:'automatic'}
    await btn('刷新对话').click()
    await btn('联系 bob，我的管家处理中').waitFor()
    assert.equal(await page.locator('.pr-meta b').count(),0)
    await btn('取消自动追问').waitFor()
    assert.equal(await btn('答复').count(),0)
    assert.equal(await btn('1 条待我答复').count(),0)
    await page.setViewportSize({width:1180,height:840})
    await fits()
    await page.goto(base+'/#/handoff?peers=1&ticket=manual')
    await page.locator('article[aria-current=true]:focus').getByText('问题 manual').waitFor()
    assert.equal(await page.getByLabel('答复给 bob').count(),0)
    box={...group,offline:true,peers:[]}
    await page.goto(base)
    await page.getByText(/暂时无法连接中继/).waitFor()
    assert.doesNotMatch(await page.locator('main').innerText(),/暂无有效消息|小组里暂时只有你|如何邀请队友/)
    box={...group,canInvite:true,tickets:[incoming('recovered')]}
    await btn('刷新小组').click()
    await btn('邀请队友').waitFor()
    await btn('待我答复 1').click()
    assert.match(await items.innerText(),/问题 recovered/)
    assert.equal(await page.getByText('如何邀请队友').count(),0)
    box={...empty,origin,pending:true}
    await btn('刷新小组').click()
    await paste('https://another.example.org\n'+code,password)
    await page.getByText(/地址与本机小组不一致/).waitFor()
    assert.ok(await btn('加入小组').isDisabled())
    await paste(origin+'\n'+code,password)
    await btn('放弃本次加入').click()
    assert.ok(await btn('加入小组').isDisabled())
    await btn('保留').click()
    assert.ok(await btn('加入小组').isEnabled())
    assert.deepEqual(writes,[{op:'join',code,origin}])
    assert.deepEqual(errors,[])
  }finally{await browser.close()}
})
