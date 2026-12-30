// Loaded in both the throwaway server (network fixtures) and its Codex CLI
// stub. Never attach these hooks to a real user profile.
import assert from 'node:assert/strict'
import {appendFileSync,readFileSync} from 'node:fs'
import {basename,dirname,join} from 'node:path'

const cli=process.argv[1].endsWith('fixture.cjs')
const directory=cli?dirname(process.argv[1]):process.env.NEXUS_DATA_DIR
assert.match(basename(directory),/^research-db-[a-zA-Z0-9]+$/)
assert.equal(basename(dirname(directory)),'.local')
const record=event=>appendFileSync(join(directory,'desktop-choice-events'),event+'\n')

function choose({goal,context,page,history,feed}){
  if(!page){
    if(goal==='都有啥'||goal==='我让你点个视频看看'){
      assert.equal(context.live,true)
      assert.equal(context.host,'www.bilibili.com')
      const previous=context.recent.at(-1)
      assert.equal(previous.goal,goal==='都有啥'?'打开bilibili看看':'都有啥')
      assert.match(previous.result,goal==='都有啥'?/哔哩哔哩首页/:/冰川上的滑雪课/)
    }
    const calls=new Map([
      ['带我逛逛抖音',['open','抖音']],
      ['打开bilibili看看',['open','哔哩哔哩']],
      ['都有啥',['read']],
      ['b站首页都有啥呗',['open','B站']],
      ['我让你点个视频看看',['read']],
      ['刷个抖音看看',['open','抖音']],
      ['你再看看',['inspect']],
      ['现在不是打开抖音了吗',['inspect']],
      ['换一个视频',['next']],
      ['上一条',['previous']],
      // A real tool name alone cannot authorize an unrelated destination.
      ['抖音给我整一个',['open','https://untrusted.invalid/']],
      ['抖音推荐算法有什么特点',['none']],
      ['打开快手',['open','快手']],
      // The selector sometimes answers in the unused target. Only the real
      // chat response may reach the user or be saved as conversation history.
      ['我是谁',['none','我还不知道你的身份。你可以告诉我你的名字，或希望我怎么称呼你。']],
    ])
    assert.ok(calls.has(goal),'Unexpected selector request')
    const [action,target='']=calls.get(goal)
    return {action,target}
  }
  assert.ok(history.length,'后续决策必须能看到刚才调用的结果')
  const last=history.at(-1)
  assert.ok(last.result)
  if(page.host==='www.kuaishou.com'){
    assert.equal(goal,'打开快手')
    assert.equal(last.call.action,'open')
    assert.equal(page.title,'快手首页')
    assert.match(page.text,/剪纸教程/)
    return {action:'finish',target:page.title+'推荐了剪纸教程。'}
  }
  if(page.host==='www.bilibili.com'){
    if(page.title==='雪线·第二集'){
      assert.equal(goal,'我让你点个视频看看')
      assert.equal(last.call.action,'click')
      assert.match(page.text,/高山转弯示范/)
      assert.equal(feed.state,'playing')
      return {action:'finish',target:'这个视频展示了高山转弯示范。'}
    }
    assert.equal(page.title,'哔哩哔哩首页')
    const titles=page.links.map(link=>link.label)
    assert.deepEqual(titles,['沙漠露营','冰川上的滑雪课'])
    if(goal==='打开bilibili看看')return {action:'finish',target:page.title+'有两条推荐。'}
    if(goal==='b站首页都有啥呗')return {action:'finish',target:page.title+titles.join('、')}
    assert.equal(last.call.action,'read')
    if(goal==='都有啥')return {action:'finish',target:titles.join('、')}
    assert.equal(goal,'我让你点个视频看看')
    // Never hand-author an element number. Each fresh read can renumber links.
    const ref=page.links.find(link=>link.label==='冰川上的滑雪课').ref
    assert.match(ref,/^@e\d+$/)
    return {action:'click',target:ref}
  }
  assert.equal(page.host,'www.douyin.com')
  assert.equal(feed.state,'playing')
  const caption=goal==='换一个视频'?'滑雪进阶课':'滑雪体验课'
  assert.ok(page.text.includes(caption))
  return {action:'finish',target:'当前文案为'+caption+'。'}
}

if(cli){
  if(process.argv[2]==='login')process.exit(0)
  assert.ok(process.argv.includes('read-only'))
  assert.ok(!process.argv.includes('--image'))
  const prompt=readFileSync(0,'utf8')
  const messages=JSON.parse(prompt.split('\n').at(-1))
  assert.doesNotMatch(prompt,/data:image|[a-f0-9]{8}-[a-f0-9-]{27}|BVtest0[12]/i)
  const index=process.argv.indexOf('--output-schema')
  let text
  if(index===-1){
    assert.doesNotMatch(prompt,/JSON Schema/)
    const question=messages.at(-1).content
    assert.ok(['抖音推荐算法有什么特点','我是谁'].includes(question))
    assert.doesNotMatch(prompt,/我还不知道你的身份/)
    const notes=messages.at(-2).content
    assert.match(notes,/过往云电脑操作摘要/)
    assert.match(notes,question==='我是谁'?/快手首页/:/滑雪体验课/)
    assert.doesNotMatch(notes,/PRIVATE_PLAYER_MARKER|@e\d+/)
    record('chat')
    text=question==='我是谁'?'目前没有足够信息确认你的身份。':'推荐系统会参考用户的观看时长。'
  }else{
    assert.deepEqual(messages.map(m=>m.role),['system','user'])
    const schema=JSON.parse(readFileSync(process.argv[index+1],'utf8'))
    if(schema.properties.desk){
      assert.doesNotMatch(prompt,/快手首页|滑雪体验课|@e\d+|我还不知道你的身份/)
      assert.ok(['我是谁','抖音推荐算法有什么特点'].includes(JSON.parse(messages[1].content).最新要求))
      record('route')
      text=JSON.stringify({desk:'general',action:'answer'})
    }else{
      const tools=schema.properties.action.enum
      // An unrelated question, an ambiguous follow-up and an explicit command
      // must expose the same tools. Missing a tool cannot be a model decision.
      for(const action of ['none','open','read','click','search','scroll','back','inspect','next','previous','screenshot','finish','ask','files','terminal']){
        assert.ok(tools.includes(action),'工具被提前筛掉了 '+action)
      }
      const request=JSON.parse(messages[1].content)
      if(!request.page)assert.doesNotMatch(prompt,/PRIVATE_PLAYER_MARKER/)
      const call=choose(request)
      record('model '+call.action)
      text=JSON.stringify(call)
    }
  }
  console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text}}))
  console.log(JSON.stringify({type:'turn.completed'}))
}else{
  const {chromium}=await import('playwright')
  const launch=chromium.launchPersistentContext.bind(chromium)
  chromium.launchPersistentContext=async(...args)=>{
    const context=await launch(...args)
    await context.exposeFunction('recordWheel',down=>record(down?'wheel next':'wheel previous'))
    await context.route('**/*',route=>{
      const req=route.request()
      if(!req.isNavigationRequest())return route.abort()
      if(req.url()==='https://www.kuaishou.com/'){
        record('kuaishou')
        return route.fulfill({contentType:'text/html; charset=utf-8',body:`
          <!doctype html><title>快手首页</title>
          <h1>今日推荐</h1><p>非遗剪纸教程</p>`})
      }
      if(req.url()==='https://www.bilibili.com/'){
        record('home')
        return route.fulfill({contentType:'text/html; charset=utf-8',body:`
          <!doctype html><title>哔哩哔哩首页</title>
          <h1>今日推荐</h1>
          <p><a href="/video/BVtest01/">沙漠露营</a></p>
          <p><a href="/video/BVtest02/" target="_blank">冰川上的滑雪课</a></p>`})
      }
      const camp=req.url()==='https://www.bilibili.com/video/BVtest01/'
      const bili=camp||req.url()==='https://www.bilibili.com/video/BVtest02/'
      if(!bili&&req.url()!=='https://www.douyin.com/'){
        record('unexpected navigation')
        return route.abort()
      }
      record(bili?'detail':'douyin')
      // The media, item ID and advancing clock are real. Only two streams
      // are available, so the wheel must have exactly the intended direction.
      return route.fulfill({contentType:'text/html; charset=utf-8',body:`
        <!doctype html><title>${camp?'星空·第一集':bili?'雪线·第二集':'PRIVATE_PLAYER_MARKER'}</title>
        <style>body{margin:0}video{display:block;width:100vw;height:100vh}</style>
        <video autoplay muted playsinline></video>
        <div id="caption" style="position:absolute;top:12px;color:white"></div>
        <script>
          const player=document.querySelector('video')
          const streams=['#216a76','#a64522'].map(color=>{
            const canvas=document.createElement('canvas')
            const pen=canvas.getContext('2d')
            setInterval(()=>{
              pen.fillStyle=color
              pen.fillRect(0,0,300,150)
              pen.fillStyle='#fff'
              pen.fillRect((Date.now()/10)%300,60,10,30)
            },35)
            return canvas.captureStream(25)
          })
          function show(index){
            player.dataset.awemeId=String(100+index)
            document.getElementById('caption').textContent=${camp}?'沙漠帐篷搭建':${bili}?'高山转弯示范':index?'滑雪进阶课':'滑雪体验课'
            player.srcObject=streams[index]
            player.play()
          }
          show(0)
          addEventListener('wheel',async e=>{
            await window.recordWheel(e.deltaY>0)
            show(e.deltaY>0?1:0)
          })
        </script>`})
    })
    return context
  }
}
