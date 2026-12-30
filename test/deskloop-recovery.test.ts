import assert from 'node:assert/strict'
import dns from 'node:dns/promises'
import {mkdtempDisposable} from 'node:fs/promises'
import {syncBuiltinESMExports} from 'node:module'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {chromium,type Page} from 'playwright'
import {runBrowserAgent} from '../server/desktop/agent-browser.ts'
import type {AgentCall,AgentDecide} from '../server/desktop/agent-protocol.ts'
import {AgentSession} from '../server/desktop/agent-session.ts'
import {LocalDesktopBrowser} from '../server/desktop/browser.ts'
import {agentDecision,chooseDesktop} from '../server/desktop/choice.ts'
import type {DesktopObservation} from '../shared/desktop.ts'

const call=(action:AgentCall['action'],target=''):AgentCall=>({action,target})
const home='https://www.bilibili.com/'
const ok=async()=>{}

test('Chromium 列表重绘后，只访问重新选中的链接，不发出旧链接请求',
  {skip:!['darwin','linux'].includes(process.platform),timeout:15000},async t=>{
    await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-list-refresh-'))
    const browser=new LocalDesktopBrowser(dir.path,true)
    const launch=chromium.launchPersistentContext.bind(chromium)
    const lookup=t.mock.method(dns,'lookup',async()=>[{address:'127.0.0.1',family:4}])
    syncBuiltinESMExports()
    const requests:string[]=[]
    let tab!:Page
    t.mock.method(chromium,'launchPersistentContext',async(...args:Parameters<typeof launch>)=>{
      const context=await launch(...args)
      tab=context.pages()[0]
      await context.route('**/*',route=>{
        if(!route.request().isNavigationRequest())return route.abort()
        const url=route.request().url()
        requests.push(url)
        return route.fulfill({contentType:'text/html; charset=utf-8',body:url===home?
          '<title>目录</title><a href="/old">初级课</a>':'<title>详情</title><p>共三节</p>'})
      })
      return context
    })
    try{
      const result=await runBrowserAgent(browser,{goal:'在B站找滑雪课程',first:call('open',home)},
        AbortSignal.timeout(10000),ok,ok,async()=>undefined,async({history,page})=>{
          if(history.length===1){
            await tab.evaluate(()=>{document.body.innerHTML='<a href="/new">进阶课</a>'})
            return call('click',page.links[0].ref)
          }
          if(history.length===2){
            assert.equal(page.links[0].label,'进阶课')
            assert.match(history.at(-1)!.result,/初级课.*无法确认/)
            return call('click',page.links[0].ref)
          }
          assert.match(page.text,/共三节/)
          return call('finish','进阶课共三节。')
        })
      assert.equal(result.complete,true)
      assert.deepEqual(requests,[home,home+'new'])
    }finally{await browser.close();lookup.mock.restore();syncBuiltinESMExports()}
  })

function fixture(){
  const cancel=new AbortController()
  let view='list',url=home,reads=0,holds=0
  const clicks:string[]=[],scrolls:number[]=[]
  const browser={
    frame:async()=>({view}),
    hasFrame:(id:string)=>id===view,
    retainDocument:()=>{holds++;return ()=>{holds--}},
    position:async()=>url,
    checkpoint:async()=>undefined,
    playback:async()=>undefined,
    feed:async()=>({state:'playing',changed:true}),
    observe:async():Promise<DesktopObservation>=>({state:'seen',host:'www.bilibili.com',title:'课程',
      text:view==='list'?'推荐课程':'转弯示范',links:[{label:'滑雪',ref:'@e'+ ++reads}]}),
    destinationFor:()=>home+'detail?from=PRIVATE_MARKER',
    input:async(_id:string,event:{deltaY:number})=>{scrolls.push(event.deltaY)},
    follow:async(_id:string,ref:string)=>{
      clicks.push(ref)
      if(clicks.length===1)return {state:'stale'}
      view='detail'
      url=browser.destinationFor()
      return {state:'opened'}
    }
  }
  const run=(decide:AgentDecide)=>runBrowserAgent(browser as unknown as LocalDesktopBrowser,
    {goal:'点开滑雪课程，看看都教什么',view,first:call('read')},cancel.signal,ok,ok,async()=>undefined,decide)
  return {run,browser,cancel,clicks,scrolls,get holds(){return holds},get reads(){return reads},
    changeView(){view='new'},move(){url=home+'other'}}
}

test('同页重排后给模型新编号，旧编号和私有地址不能成为重试依据',async()=>{
  const f=fixture()
  const result=await f.run(async({page,history})=>{
    assert.doesNotMatch(JSON.stringify(history),/@e\d|PRIVATE_MARKER/)
    if(history.length===2){
      assert.match(history.at(-1)!.result,/未.*打开|无法确认/)
      assert.equal(page.links[0].ref,'@e2')
    }
    if(history.length===3){
      assert.equal(page.text,'转弯示范')
      assert.match(history.at(-1)!.result,/滑雪/)
      return call('finish','这节课演示转弯。')
    }
    return call('click',page.links[0].ref)
  })
  assert.equal(result.complete,true)
  assert.deepEqual(f.clicks,['@e1','@e2'])
  assert.equal(f.holds,0)
})

test('同名链接、链接消失都允许改选，未确认打开的页面不进入返回栈',async()=>{
  for(const state of ['ambiguous','missing']){
    const f=fixture()
    f.browser.follow=async()=>({state})
    const result=await f.run(async({page,history})=>{
      if(history.length===1)return call('click',page.links[0].ref)
      if(history.length===2){
        assert.match(history.at(-1)!.result,state==='ambiguous'?/同名/:/未找到|不可见/)
        return call('back')
      }
      assert.match(history.at(-1)!.result,/无法再返回/)
      return call('ask','要看初级还是进阶？')
    })
    assert.equal(result.complete,false)
    assert.equal(result.questionView,'list')
    assert.equal(f.holds,0)
  }
})

test('取消、换文档、URL 变动后都不能重新观察或执行，旧编号不能重放',async()=>{
  for(const race of ['cancel','view','url','replay']){
    const f=fixture()
    f.browser.follow=async()=>{
      if(race==='cancel')f.cancel.abort()
      if(race==='view')f.changeView()
      if(race==='url')f.move()
      return {state:'stale'}
    }
    await assert.rejects(f.run(async()=>call('click','@e1')))
    assert.equal(f.reads,race==='replay'?2:1)
    assert.equal(f.holds,0)
  }
})

test('失效链接不能凭模型声称完成，更换编号也不应反复点击同一失效目标',async()=>{
  for(const repeat of [false,true]){
    const f=fixture()
    f.browser.follow=async(_view,ref)=>{
      f.clicks.push(ref)
      return {state:'stale'}
    }
    const result=await f.run(async({history,page})=>repeat||history.length===1?
      call('click',page.links[0].ref):call('finish','已经打开滑雪视频。'))
    assert.equal(result.complete,false)
    assert.doesNotMatch(result.reply,/已经打开/)
    if(repeat)assert.match(result.reply,/重复/)
    assert.ok(f.clicks.length<=4)
    assert.equal(f.holds,0)
  }
})

test('交替读取和滚动没有进展时重新核对页面，仍然重复才停下',async()=>{
  const f=fixture()
  let turns=0,warning=false
  const result=await f.run(async({history})=>{
    turns++
    if(/换一种/.test(history.at(-1)!.result))warning=true
    return turns%2?call('scroll','down'):call('read')
  })
  assert.equal(result.complete,false)
  assert.match(result.reply,/重复/)
  assert.equal(warning,true)
  assert.ok(turns<=7)
  assert.ok(f.reads>turns)
  assert.ok(f.scrolls.length<=3)
  assert.equal(f.holds,0)
})

test('播放器已证实换片时不能因文字和站点相同而中止',async()=>{
  const f=fixture()
  let switches=0
  const result=await f.run(async({history,feed})=>{
    if(feed?.changed)switches++
    assert.doesNotMatch(history.at(-1)!.result,/持续没有变化/)
    return switches<5?call('next'):call('finish','已查看五条。')
  })
  assert.equal(result.complete,true)
  assert.equal(switches,5)
  assert.equal(f.reads,6)
})

test('静态页面延迟更新时仅补读，不重放操作，新增证据能解除停滞状态',async()=>{
  const f=fixture()
  const observe=f.browser.observe
  f.browser.observe=async()=>{
    const page=await observe()
    if(f.reads>=5)page.text='已加载新课程'
    return page
  }
  let turns=0
  const result=await f.run(async({page,history})=>{
    turns++
    if(page.text!=='已加载新课程')return call('read')
    assert.doesNotMatch(history.at(-1)!.result,/持续没有变化/)
    return call('finish','新课程已加载。')
  })
  assert.equal(result.complete,true)
  assert.equal(turns,4)
  assert.equal(f.reads,5)
  assert.deepEqual(f.clicks,[])
  assert.equal(f.holds,0)
})

test('工具追问只给同一身份、对话和画面的下一轮选择，不能成为站点授权或成功回执',async()=>{
  const session=new AgentSession()
  const goal='帮我在B站找个滑雪教程',question='想看双板还是单板？'
  session.rememberQuestion(1,'thread','list',goal,question)
  assert.deepEqual(session.recent(1,'thread'),[])
  assert.equal(session.takeQuestion(2,'thread','list'),undefined)
  assert.equal(session.takeQuestion(1,'other','list'),undefined)
  assert.equal(session.takeQuestion(1,'thread','new'),undefined)
  const clarification=session.takeQuestion(1,'thread','list')
  assert.deepEqual(clarification,{goal,question})
  assert.equal(session.takeQuestion(1,'thread','list'),undefined)
  const context={live:true,clarification}
  const signal=AbortSignal.timeout(1000)
  const chosen=await chooseDesktop('双板',context,signal,async messages=>{
    const data=JSON.parse(messages[1].content)
    assert.match(messages[0].content,/clarification/)
    assert.deepEqual(data.context.clarification,{goal,question})
    assert.equal(data.goal,'双板')
    return JSON.stringify(call('read'))
  })
  assert.deepEqual(chosen,call('read'))
  await assert.rejects(chooseDesktop('双板',context,signal,async()=>JSON.stringify(call('open','B站'))))
  session.close()
})

test('打开新站后以当前网页作为工具上下文，保留原提议供权限校验',async()=>{
  const initial={live:false,host:'www.kuaishou.com'}
  const decide=agentDecision('去B站看看',initial,async messages=>{
    const input=JSON.parse(messages[1].content)
    assert.equal(input.context.live,true)
    assert.equal(input.context.host,input.page.host)
    return JSON.stringify(call('finish','看到了课程。'))
  })
  const page=await fixture().browser.observe()
  await decide({page,history:[],remaining:4},AbortSignal.timeout(1000))
  assert.deepEqual(initial,{live:false,host:'www.kuaishou.com'})
})

test('敏感、过期和关闭前的追问不传给后续模型',t=>{
  const session=new AgentSession()
  const next=()=>session.takeQuestion(1,'thread','list')
  for(const text of ['口令:secret','选 @e34 吗？','点 https://example.org 吗？']){
    session.rememberQuestion(1,'thread','list','找视频',text)
    assert.equal(next(),undefined)
  }
  const remember=()=>session.rememberQuestion(1,'thread','list','找视频','想看什么？')
  remember()
  const now=Date.now()
  const clock=t.mock.method(Date,'now',()=>now+15*60_000)
  assert.equal(next(),undefined)
  clock.mock.restore()
  remember()
  session.close()
  assert.equal(next(),undefined)
})
