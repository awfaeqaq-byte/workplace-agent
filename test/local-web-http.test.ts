import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import type {ChatEvent,ChatView} from '../shared/chat.ts'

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
fs.writeFileSync(__dirname+'/summary-input',fs.readFileSync(0))
console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'巡检要记录轴承温度。'}}))
console.log(JSON.stringify({type:'turn.completed'}))
`,{mode:0o700})
  const {openCluster,localRoot}=await import('../server/postgres.ts')
  assert.equal(localRoot,root)
  const {initSchema}=await import('../server/store.ts')
  const {Sandbox}=await import('../server/agent/sandbox.ts')
  const {createApi}=await import('../server/api.ts')
  const visited:string[]=[]
  const start=Sandbox.prototype.start
  t.mock.method(Sandbox.prototype,'start',async function(this:InstanceType<typeof Sandbox>){
    const context=await start.call(this)
    await context.setOffline(true)
    context.on('page',page=>{void page.route('**/*',route=>{
      const url=new URL(route.request().url())
      const respond=(body:string)=>route.fulfill({contentType:'text/html;charset=utf-8',body})
      if(url.hostname==='start.nexus.test')return respond('<title>Start</title><p>Start</p>')
      visited.push(url.href)
      if(url.hostname==='search.bilibili.com')return respond('<title>机械臂检索</title><h3 class="bili-video-card__info--tit"><a href="https://example.org/check">轴承维护</a></h3>')
      if(url.href==='https://example.org/check')return respond('<title>设备操作指南</title><nav>无关导航链接</nav><article>先检查联轴器，随后记录轴承温度和检查日期，最后清理操作台。</article>')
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
      const search=await send('在 B 站搜机械臂')
      assert.equal(search.model,'本机浏览器')
      assert.match(search.output,/轴承维护/)
      const next=await send('打开第一条，读取标题和正文，保存为 核对.txt')
      assert.equal(next.workspace,search.workspace)
      assert.match(next.output,/已写入并读回 核对.txt/)
      assert.equal(next.refs.length,2)
      assert.equal(visited.length,2)
      const file=await app.inject({url:'/v1/workspace/file?'+new URLSearchParams({id:next.workspace!,name:'核对.txt'}),headers,cookies})
      assert.equal(file.statusCode,200,file.body)
      assert.match(file.body,/记录轴承温度/)
      assert.doesNotMatch(file.body,/无关导航/)
      await assert.rejects(readFile(record),{code:'ENOENT'})
      const summary=await send('总结一下')
      assert.match(summary.output,/巡检要记录轴承温度/)
      const input=await readFile(record,'utf8')
      assert.match(input,/记录轴承温度/)
      assert.doesNotMatch(input,/无关导航|核对\.txt|example\.org|bilibili|机械臂检索/)
      const {id,rev}=await read()
      assert.equal((await app.inject({method:'POST',url:'/v1/chat/reset',cookies,headers,payload:{id,rev}})).statusCode,200)
      assert.match((await send('打开第一条')).output,/上一轮网页已变化/)
      assert.equal(visited.length,2)
    }finally{await app.close()}
  }finally{await db.stop()}
})
