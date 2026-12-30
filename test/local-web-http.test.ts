import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import type {ChatEvent,ChatView} from '../shared/chat.ts'
import type {WorkspaceState} from '../shared/workspace.ts'
import {comparisonSheet} from '../src/web-comparison-sheet.ts'
import {comparisonDraft} from '../src/WebComparisonSources.ts'

// Real Chromium, ephemeral PostgreSQL, standard chat/desk APIs and role
// checks. All web responses and the no-tool CLI are local fixtures.
test('网页对话 HTTP · 从普通消息到跨轮点击、摘要、真实文件回读与会话撤销',{timeout:60_000},async t=>{
  if(!['darwin','linux'].includes(process.platform)){t.skip('本机隔离浏览器专用');return}
  const root=await mkdtemp(join(tmpdir(),'nexus-chat-web-'))
  const bin=join(root,'local-summary.cjs')
  const record=join(root,'summary-input')
  const previous=process.env
  process.env={...previous,NEXUS_DATA_DIR:root,NEXUS_CODEX_CHAT:'1',NEXUS_CODEX_BIN:bin,NEXUS_DISABLE_LOCAL_MODEL:'1'}
  for(const key of ['NEXUS_PUBLIC_ORIGIN','NEXUS_PUBLIC_PROXY','NEXUS_WORKER_ID'])delete process.env[key]
  t.after(async()=>{process.env=previous;await rm(root,{recursive:true,force:true,maxRetries:3})})
  await writeFile(bin,`#!${process.execPath}
if(process.argv[2]==='login'){console.error('Logged in using ChatGPT');process.exit(0)}
if(process.argv[2]!=='exec')process.exit(2)
const fs=require('node:fs')
const input=fs.readFileSync(0,'utf8')
fs.writeFileSync(__dirname+'/summary-input',input)
if(input.includes('运动方向'))process.exit(3)
const answer=input.includes('识别用户最新一句工作的资料来源')?JSON.stringify({desk:'general',action:'answer'}):
  input.includes('你能上网吗')&&input.includes('是否需要查阅公开网页')?JSON.stringify({action:'search',target:'上网'}):
  input.includes('你能上网吗')?'我无法上网。':
  input.includes('刚才那个上都有啥呀')&&input.includes('是否需要查阅公开网页')?JSON.stringify({action:'read',target:''}):
  input.includes('刚才那个上都有啥呀')&&input.includes('公开教培标题')?JSON.stringify({tool:'finish',target:'',value:'当前页有公开的招生标题。'}):
  input.includes('xiaohongshu')&&input.includes('小红书上教培')?JSON.stringify({action:'xiaohongshu',target:'教培'}):
  input.includes('xiaohongshu')&&input.includes('小红书上留学')?JSON.stringify({action:'xiaohongshu',target:'留学'}):
  input.includes('只返回一个 JSON 对象')?JSON.stringify({tool:'finish',target:'',value:'只依据提问回复。'}):
  input.includes('公开教培标题')?'可见标题涉及机构招生。':
  input.includes('JSON Schema')?JSON.stringify({action:'none',target:''}):'巡检要记录轴承温度。'
console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:answer}}))
console.log(JSON.stringify({type:'turn.completed'}))
`,{mode:0o700})
  const {openCluster,localRoot}=await import('../server/postgres.ts')
  assert.equal(localRoot,root)
  const {initSchema}=await import('../server/store.ts')
  const {Sandbox}=await import('../server/agent/sandbox.ts')
  const {createApi}=await import('../server/api.ts')
  const visited:string[]=[]
  const switching=Promise.withResolvers<void>(),release=Promise.withResolvers<void>()
  const start=Sandbox.prototype.start
  t.mock.method(Sandbox.prototype,'start',async function(this:InstanceType<typeof Sandbox>){
    const context=await start.call(this)
    await context.setOffline(true)
    context.on('page',page=>{void page.route('**/*',route=>{
      const url=new URL(route.request().url())
      const respond=(body:string)=>route.fulfill({contentType:'text/html;charset=utf-8',body})
      if(url.hostname==='start.nexus.test')return respond('<title>Start</title><p>Start</p>')
      visited.push(url.href)
      if(url.href==='https://example.org/switch'){
        switching.resolve()
        return release.promise.then(()=>respond('<title>岗位切换前资料</title><article>上一岗位的迟到画面</article>')).catch(()=>{})
      }
      if(url.hostname==='www.xiaohongshu.com'&&url.pathname==='/search_result'){
        if(url.searchParams.get('keyword')==='留学')return respond('<title>留学</title><div role="dialog">登录后查看搜索结果</div>')
        return respond('<title>教培搜索</title><section class="note-item"><a class="cover" href="/explore/abcd1234">封面</a><footer><a class="title">公开教培标题：机构招生</a></footer></section>')
      }
      if(url.hostname==='www.xiaohongshu.com'&&url.pathname==='/explore/abcd1234')return respond('<title>机构招生方法</title><article>公开课程体验、预约和退费说明</article>')
      if(url.hostname==='www.bilibili.com')return respond('<title>哔哩哔哩</title><p>公开首页</p>')
      if(url.hostname==='search.bilibili.com'&&url.searchParams.get('keyword')==='机械壁')
        return respond('<title>检索</title><p>抱歉，没有找到相关视频</p><h3 class="bili-video-card__info--tit"><a href="https://example.org/check">推荐视频</a></h3>')
      if(url.hostname==='search.bilibili.com')return respond('<title>机械臂检索</title><h3 class="bili-video-card__info--tit"><a href="https://example.org/check">轴承维护</a></h3>'+
        '<h3 class="bili-video-card__info--tit"><a target="_blank" href="https://example.org/motion">机械臂运动控制</a></h3>')
      if(url.href==='https://example.org/check')return respond('<title>设备操作指南</title><nav>无关导航链接</nav><article>先检查联轴器，随后记录轴承温度和检查日期，最后清理操作台。</article>')
      if(url.href==='https://example.org/motion')return respond('<title>运动控制</title><article>先确认运动方向，再复核控制系统读数，最后保存巡检记录。</article>')
      return route.abort()
    })})
    return context
  })
  const db=await openCluster()
  try{
    await initSchema(db.pool)
    const app=await createApi(db.pool,0)
    try{
      const session=(await app.inject('/v1/session')).cookies[0]
      const code=randomBytes(24).toString('hex')
      await writeFile(join(root,'.codex-pair-'+code),'',{mode:0o600})
      const paired=await app.inject('/codex-pair/'+code)
      assert.equal(paired.statusCode,303)
      const cookies={[session.name]:session.value,[paired.cookies[0].name]:paired.cookies[0].value}
      const client=randomUUID()
      const headers={'x-session-revision':'1','x-workspace-client':client}
      const read=async()=>(await app.inject({url:'/v1/chat',cookies,headers})).json<ChatView>()
      const view=async()=>(await app.inject({url:'/v1/workspace/state',cookies,headers})).json<WorkspaceState>()
      const send=async(text:string)=>{
        const {id,rev}=await read()
        const reply=await app.inject({method:'POST',url:'/v1/chat/send',headers,cookies,
          payload:{id,rev,text,source:'auto',computer:{client}}})
        assert.equal(reply.statusCode,200,reply.body)
        const events=reply.body.trim().split('\n').map(line=>JSON.parse(line) as ChatEvent)
        const done=events.at(-1)
        assert.ok(done?.type==='done',reply.body)
        const turn=done.view.turns.at(-1)!
        assert.ok(turn.workspace)
        assert.equal(events.filter(e=>e.type==='token').length,1)
        return turn
      }
      // Even a client that skips the composer cannot pass an invite to
      // a model or workspace. Rejection must precede job creation.
      for(const text of [
        '打开 https://meeting.tencent.com/dm/test?pwd=NoOutbound',
        '打开 https://example.org/?return=https%3A%2F%2Fmeet.google.com%2Faaa-bbbb-ccc',
        '会议地址是 meet.google.com/aaa-bbbb-ccc',
        '入会口令 NoOutbound',
      ]){
        const {id,rev}=await read()
        const blocked=await app.inject({method:'POST',url:'/v1/chat/send',headers,cookies,
          payload:{id,rev,text,source:'auto',computer:{client}}})
        assert.ok([400,422].includes(blocked.statusCode),blocked.body)
        assert.doesNotMatch(blocked.body,/NoOutbound|aaa-bbbb-ccc/)
      }
      assert.equal(visited.length,0)
      assert.equal((await read()).turns.length,0)
      await assert.rejects(readFile(record),{code:'ENOENT'})
      // Ask about permissions before a workspace exists. A misleading
      // engine response must neither cause a search nor deny the feature.
      const capability=async(source:'auto'|'general',authorized:boolean)=>{
        const {id,rev}=await read()
        const reply=await app.inject({method:'POST',url:'/v1/chat/send',headers,cookies,
          payload:{id,rev,text:'你能上网吗？',source,...authorized?{autoBrowser:{client}}:{}}})
        assert.equal(reply.statusCode,200,reply.body)
        assert.equal(visited.length,0)
        assert.doesNotMatch(reply.body,/"type":"browser"/)
        assert.equal((await app.inject({url:'/v1/workspace/state',headers,cookies})).statusCode,404)
        const turn=(await read()).turns.at(-1)!
        assert.deepEqual(turn.refs,[])
        assert.equal(turn.workspace,undefined)
        assert.doesNotMatch(turn.output,/我无法上网|已查阅|已打开/)
        return turn.output
      }
      const enabled=await capability('auto',true)
      for(const word of ['独立浏览器','公开','链接','登录','验证','接管','私人浏览器','用百度搜'])assert.ok(enabled.includes(word),enabled)
      assert.match(await capability('general',false),/本轮不会打开网页/)
      assert.match(await capability('auto',false),/本轮|当前会话/)
      await assert.rejects(readFile(record),{code:'ENOENT'})
      const workspaceHelp=await send('你可以打开浏览器吗？')
      assert.match(workspaceHelp.output,/独立浏览器/)
      assert.deepEqual(workspaceHelp.refs,[])
      assert.equal(visited.length,0)
      await assert.rejects(readFile(record),{code:'ENOENT'})
      const opened=await send('打开浏览器搜bilibili')
      assert.match(opened.output,/公开|哔哩哔哩/)
      const search=await send('在里面搜机械臂')
      assert.equal(opened.workspace,search.workspace)
      assert.equal(search.model,'本机浏览器')
      assert.match(search.output,/轴承维护/)
      const marker=search.steps.at(-1)?.web?.marker
      assert.ok(marker)
      assert.deepEqual(search.steps.at(-1)?.web?.available,[1,2])
      assert.equal((await read()).turns.at(-1)?.steps.at(-1)?.web?.marker,marker)
      assert.equal((await view()).webStep,marker)
      const next=await send('打开第一条，读取标题和正文，保存为 核对.txt')
      assert.equal(next.workspace,search.workspace)
      assert.match(next.output,/已写入并读回 核对.txt/)
      assert.equal(next.refs.length,2)
      assert.notEqual((await view()).webStep,marker)
      assert.equal(next.steps.at(-1)?.web?.canReturn,true)
      assert.equal(visited.length,3)
      const file=await app.inject({url:'/v1/workspace/file?'+new URLSearchParams({id:next.workspace!,name:'核对.txt'}),headers,cookies})
      assert.equal(file.statusCode,200,file.body)
      assert.match(file.body,/记录轴承温度/)
      assert.doesNotMatch(file.body,/无关导航/)
      await assert.rejects(readFile(record),{code:'ENOENT'})
      const summary=await send('读完以后总结这个页面')
      assert.match(summary.output,/巡检要记录轴承温度/)
      assert.equal(summary.steps.at(-1)?.web?.summary,'returned')
      assert.equal(summary.model,(await read()).engine.model)
      const input=await readFile(record,'utf8')
      assert.match(input,/记录轴承温度/)
      assert.doesNotMatch(input,/无关导航|核对\.txt|example\.org|bilibili|机械臂检索/)
      assert.match((await send('返回')).output,/搜索列表/)
      assert.match((await send('换一个')).output,/第 2 条/)
      assert.equal(visited.length,3)
      const second=await send('帮我再看看第二条')
      assert.equal(second.workspace,search.workspace)
      assert.equal(second.model,'本机浏览器')
      assert.match(second.output,/运动方向/)
      assert.equal(visited.filter(url=>url.includes('search.bilibili.com')).length,1)
      assert.equal(visited.length,4)
      assert.equal(await readFile(record,'utf8'),input)
      assert.equal((await view()).webStep,second.steps.at(-1)?.web?.marker)
      assert.equal(second.steps.at(-1)?.web?.canCompare,true)
      const pair=await send('对比刚才看的两条')
      assert.equal(pair.model,'本机浏览器')
      assert.deepEqual(pair.steps.at(-1)?.web?.comparison?.map(r=>r.rank),[1,2])
      assert.match(pair.refs[0].quote,/记录轴承温度/)
      assert.match(pair.refs[1].quote,/运动方向/)
      assert.doesNotMatch(pair.output,/无关导航|巡检要记录轴承温度/)
      assert.deepEqual((await read()).turns.at(-1)?.refs,pair.refs)
      const sheet=await comparisonSheet((await read()).turns.at(-1)!)
      assert.ok(sheet)
      assert.match(sheet.text,/记录轴承温度/)
      assert.match(sheet.text,/运动方向/)
      assert.doesNotMatch(sheet.text,/https?:|无关导航|巡检要记录轴承温度/)
      assert.deepEqual(await comparisonSheet(pair),sheet)
      // The streamed turn may have a different JSON property order from
      // its database copy. Both must denote the same two public originals.
      const persisted=await read()
      const shown={...persisted,turns:[...persisted.turns.slice(0,-1),pair]}
      const urls=['https://example.org/check','https://example.org/motion']
      const draft=await comparisonDraft(shown,persisted,pair,urls)
      assert.deepEqual(draft?.urls,urls)
      assert.equal(draft?.goal,'')
      assert.equal(draft?.minutes,0)
      assert.equal(visited.length,4)
      for(const prompt of ['总结这两条','把这两条保存为 对照.txt','分析一下这两个页面']){
        const clarification=await send(prompt)
        assert.equal(clarification.model,'本机浏览器')
        assert.match(clarification.output,/本机对照/)
        assert.doesNotMatch(clarification.output,/轴承温度|运动方向/)
      }
      assert.equal((await view()).files.some(f=>f.name==='对照.txt'),false)
      assert.equal(await readFile(record,'utf8'),input)
      assert.equal(visited.length,4)
      const beforeReset=await read()
      const {id,rev}=beforeReset
      const historic=beforeReset.turns.find(t=>t.key===pair.key)!
      assert.deepEqual((await comparisonDraft(beforeReset,await read(),historic,urls))?.urls,urls)
      assert.equal((await app.inject({method:'POST',url:'/v1/chat/reset',cookies,headers,payload:{id,rev}})).statusCode,200)
      assert.equal(await comparisonDraft(beforeReset,await read(),historic,urls),undefined)
      assert.match((await send('打开第一条')).output,/上一轮网页已变化/)
      const cleared=await send('对比刚才看的两条')
      assert.deepEqual(cleared.refs,[])
      assert.doesNotMatch(cleared.output,/轴承温度|运动方向/)
      const restored=await send('重新读取当前页面')
      assert.equal(restored.steps.at(-1)?.web?.scope,'page')
      assert.ok((await view()).webStep)
      for(const op of ['take','release']){
        const {id,epoch}=await view()
        const reply=await app.inject({method:'POST',url:'/v1/workspace/control',headers,cookies,payload:{op,id,epoch}})
        assert.equal(reply.statusCode,200,reply.body)
        assert.equal((await view()).webStep,undefined)
      }
      assert.equal(visited.length,4)
      const missing=await send('在 B 站搜机械壁，打开第一条，概括并保存为 无结果.md')
      assert.equal(missing.model,'本机浏览器')
      assert.equal(missing.steps.at(-1)?.web?.summary,'skipped')
      assert.equal(missing.steps.at(-1)?.web?.state,'empty')
      assert.deepEqual(missing.refs,[])
      assert.equal(await readFile(record,'utf8'),input)
      assert.equal((await view()).files.some(f=>f.name==='无结果.md'),false)
      assert.equal(visited.length,5)
      const revised=await send('改搜机械臂')
      assert.deepEqual(revised.steps.at(-1)?.web?.available,[1,2])
      assert.equal(revised.steps.at(-1)?.web?.summary,undefined)
      assert.equal(visited.length,6)
      const failed=await send('打开第二条，然后总结')
      assert.equal(failed.steps.at(-1)?.web?.summary,'requested')
      assert.equal(failed.model,summary.model)
      assert.match(failed.output,/暂时无法生成/)
      assert.match(await readFile(record,'utf8'),/运动方向/)
      assert.equal(visited.length,7)
      // A sleeping computer may resume with the page still open and the
      // housekeeping interval not yet fired. The old lease must end before
      // the first poll, while files in this user's own role remain durable.
      const beforeSleep=await view()
      const take=await app.inject({method:'POST',url:'/v1/workspace/control',cookies,headers,
        payload:{op:'take',id:beforeSleep.id,epoch:beforeSleep.epoch}})
      assert.equal(take.json().mine,true)
      const now=Date.now
      const wake=t.mock.method(Date,'now',()=>now()+24*60*60_000)
      try{
        const stale=await app.inject({url:'/v1/workspace/state',cookies,headers})
        assert.equal(stale.statusCode,404)
      }finally{wake.mock.restore()}
      const boot=await app.inject({method:'POST',url:'/v1/workspace/start',cookies,headers,payload:{}})
      assert.equal(boot.statusCode,200)
      let fresh=boot.json<WorkspaceState>()
      for(let i=0;i<100&&fresh.state==='starting';i++){await wait(100);fresh=await view()}
      assert.notEqual(fresh.id,beforeSleep.id)
      assert.equal(fresh.state,'idle')
      assert.equal(fresh.owner,'agent')
      assert.equal(fresh.webStep,undefined)
      const restoredFile=await app.inject({url:'/v1/workspace/file?'+new URLSearchParams({id:fresh.id,name:'核对.txt'}),headers,cookies})
      assert.equal(restoredFile.statusCode,200)
      assert.equal(restoredFile.body,file.body)
      assert.equal(visited.length,7)
      // The original screenshot and an ordinary auto turn must use the
      // same verified browser path, with no silent retry or site fallback.
      const natural='帮我看看小红书上教培的信息'
      const via=async(text:string,fields:Record<string,unknown>,revision='1')=>{
        const {id,rev}=await read()
        return app.inject({method:'POST',url:'/v1/chat/send',cookies,headers:{...headers,'x-session-revision':revision},
          payload:{id,rev,text,source:'auto',...fields}})
      }
      const automatic={autoBrowser:{client,id:fresh.id}}
      const first=await send(natural)
      assert.equal(first.steps.at(-1)?.web?.automatic,true)
      assert.equal(first.steps.at(-1)?.web?.summary,'returned')
      assert.deepEqual(first.steps.at(-1)?.web?.available,[1])
      assert.match(first.output,/机构招生/)
      assert.match(first.output,/小红书/)
      assert.equal(first.model,summary.model)
      assert.equal(visited.length,8)
      assert.equal(new URL(visited[7]).searchParams.get('keyword'),'教培')
      assert.match((await send('打开第一条并读取标题和正文')).output,/退费说明/)
      assert.equal(visited.length,9)
      assert.equal((await via(natural,automatic,'2')).statusCode,409)
      assert.equal((await via(natural,{...automatic,source:'general'})).statusCode,409)
      assert.equal((await via(natural,{...automatic,computer:{client}})).statusCode,409)
      const simple=await via('你好',automatic)
      assert.equal(simple.statusCode,200)
      assert.doesNotMatch(simple.body,/"type":"browser"/)
      assert.equal((await read()).turns.at(-1)?.workspace,undefined)
      assert.equal(visited.length,9)
      const login=await via('我想了解小红书上留学的信息',automatic)
      assert.equal(login.statusCode,200,login.body)
      assert.match(login.body,/"type":"browser"/)
      const paused=(await read()).turns.at(-1)!
      assert.equal(paused.steps.at(-1)?.web?.state,'login')
      assert.equal(paused.steps.at(-1)?.web?.summary,'skipped')
      assert.equal(paused.model,summary.model)
      assert.deepEqual(paused.refs,[])
      assert.match(paused.output,/登录/)
      assert.equal(visited.length,10)
      const router=await readFile(record,'utf8')
      assert.doesNotMatch(router,/机构招生|公开教培标题|轴承|个人记忆样本|退费说明/)
      assert.match(router,/小红书上留学/)
      const plain=await send('帮我在小红书查一下报名的信息')
      assert.equal(plain.output,'只依据提问回复。')
      const answerInput=await readFile(record,'utf8')
      assert.doesNotMatch(answerInput,/"const":"search"|核对\.txt/)
      assert.equal(visited.length,10)
      const hasContent=await send('想看看小红书上教培相关的内容')
      assert.equal(hasContent.steps.at(-1)?.web?.state,'verified')
      assert.equal(visited.length,11)
      // An explicit public destination takes precedence over a demo desk
      // keyword. A follow-up capability question still must not navigate.
      const policy=await via('看看小红书上教培政策的讨论',automatic)
      assert.match(policy.body,/"type":"browser"/)
      const lookup=(await read()).turns.at(-1)!
      assert.equal(lookup.desk,'general')
      assert.equal(lookup.steps.at(-1)?.web?.state,'verified')
      assert.ok(lookup.steps.some(s=>s.detail.includes('小红书')&&s.detail.includes('教培')))
      assert.equal(visited.length,12)
      const current=await send('刚才那个上都有啥呀')
      assert.match(current.output,/当前页有公开的招生标题/)
      assert.equal(visited.length,12,'读取当前页不能重新搜索')
      const beforeQuestion=await readFile(record,'utf8')
      assert.doesNotMatch(beforeQuestion,/核对\.txt|个人记忆样本/)
      const permission=await via('你能浏览网页吗？',automatic)
      assert.doesNotMatch(permission.body,/"type":"browser"/)
      assert.match((await read()).turns.at(-1)!.output,/独立浏览器/)
      assert.equal(await readFile(record,'utf8'),beforeQuestion)
      // A regular answer still gets an accurate prompt when no search was
      // selected. A capability question itself needs no model call.
      await via('解释一下水循环',automatic)
      const chat=await readFile(record,'utf8')
      assert.doesNotMatch(chat,/不能外发、上网/)
      assert.match(chat,/按需查阅公开网页/)
      assert.equal(visited.length,12)
      // Hold a real navigation open during the role change. A late response
      // must not become evidence, a frame, or a file in the next role.
      const blocked=via('打开 https://example.org/switch',{computer:{client,id:fresh.id}})
      assert.ok(await Promise.race([switching.promise.then(()=>true),blocked.then(()=>false),wait(6000,false,{ref:false})]))
      const change=await app.inject({method:'POST',url:'/v1/demo/actor',headers,cookies,payload:{actor:'lin'}})
      assert.equal(change.statusCode,200,change.body)
      release.resolve()
      const late=await blocked
      assert.doesNotMatch(late.body,/"type":"done"|岗位切换前资料|上一岗位的迟到画面/)
      assert.equal(visited.filter(url=>url==='https://example.org/switch').length,1)
      const changedHeaders={...headers,'x-session-revision':String(change.json().rev)}
      assert.equal((await app.inject({url:'/v1/workspace/state',headers,cookies})).statusCode,409)
      for(const path of ['state','frame?id='+fresh.id,'file?'+new URLSearchParams({id:fresh.id,name:'核对.txt'})]){
        const res=await app.inject({url:'/v1/workspace/'+path,headers:changedHeaders,cookies})
        assert.equal(res.statusCode,404,path)
      }
      const other=await app.inject({url:'/v1/chat',headers:changedHeaders,cookies})
      assert.equal(other.statusCode,200)
      assert.deepEqual(other.json<ChatView>().turns,[])
      assert.equal(await readFile(record,'utf8'),chat)
    }finally{release.resolve();await app.close()}
  }finally{await db.stop()}
})
