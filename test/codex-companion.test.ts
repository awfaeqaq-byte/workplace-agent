import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {existsSync} from 'node:fs'
import {mkdtempDisposable,readFile,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {setTimeout as wait} from 'node:timers/promises'
import type {ChatEvent,ChatView} from '../shared/chat.ts'
import type {CompanionAction,CompanionView} from '../shared/companion.ts'

// Capture exactly what the CLI receives. The answer cannot name the owner
// unless the request included the saved summary or leaked an earlier reply.
const cli='#!'+process.execPath+'\n'+String.raw`
const fs=require('node:fs')
if(process.argv[2]==='login'&&process.argv[3]==='status'){
  if(!fs.existsSync(__dirname+'/hold'))process.exit(0)
  fs.writeFileSync(__dirname+'/checking','')
  const timer=setInterval(()=>{
    if(!fs.existsSync(__dirname+'/release'))return
    clearInterval(timer)
    fs.writeFileSync(__dirname+'/checked','')
  },10)
}else if(process.argv[2]==='exec'){
  const input=fs.readFileSync(0,'utf8')
  const schema=JSON.parse(input.split('\n').find(line=>line.startsWith('{'))||'{}')
  const route=!!schema.properties?.desk
  fs.appendFileSync(__dirname+'/calls',JSON.stringify({route,input})+'\n')
  const desk=input.includes('核对一下那笔数字')?'pricing':'general'
  const text=route?JSON.stringify({desk,action:'answer'}):
    input.includes('调整后毛利')&&input.includes('800 元')?'调整后毛利为 800 元。':
    input.includes('星舟')?'你的名字是星舟。':'尚未确认你的名字。'
  console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text}}))
  console.log(JSON.stringify({type:'turn.completed'}))
}else process.exit(2)
`

test('Codex 对话 · 只有本人另行授权的已保存记忆可发给普通问答',{skip:process.platform==='win32',timeout:60_000},async t=>{
  await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-memory-'))
  const path=(name:string)=>join(dir.path,name)
  await writeFile(path('mock.cjs'),cli,{mode:0o700})
  await writeFile(path('calls'),'')
  const prior=process.env
  t.after(()=>{process.env=prior})
  process.env={PATH:prior.PATH,HOME:dir.path,CODEX_HOME:dir.path,TMPDIR:dir.path,
    NEXUS_DATA_DIR:dir.path,NEXUS_CODEX_CHAT:'1',NEXUS_CODEX_BIN:path('mock.cjs'),
    NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LIVE_MODEL:'0'}
  const {openCluster,localRoot}=await import('../server/postgres.ts')
  assert.equal(localRoot,dir.path)
  const {initSchema}=await import('../server/store.ts')
  const {createApi}=await import('../server/api.ts')
  const db=await openCluster()
  try{
    assert.equal(db.reused,false)
    await initSchema(db.pool)
    const app=await createApi(db.pool,0)
    try{
      const newSession=async()=>{
        const cookie=(await app.inject('/v1/session')).cookies[0]
        return {[cookie.name]:cookie.value}
      }
      const local=await newSession()
      const ticket=randomBytes(24).toString('hex')
      await writeFile(path('.codex-pair-'+ticket),'',{mode:0o600})
      const paired=await app.inject('/codex-pair/'+ticket)
      assert.equal(paired.statusCode,303)
      const proof=(scope:string)=>{
        const cookie=paired.cookies.find(c=>c.path===scope)
        assert.ok(cookie,'缺少配对 cookie '+scope)
        return {[cookie.name]:cookie.value}
      }
      const owner={...local,...proof('/v1/companion')}
      const chat={...local,...proof('/v1/chat')}
      const headers={'x-session-revision':'1'}
      const book=async(cookies=owner)=>{
        const r=await app.inject({url:'/v1/companion',cookies,headers})
        assert.equal(r.statusCode,200,r.body)
        return r.json<CompanionView>()
      }
      const post=async(action:CompanionAction,cookies=owner)=>app.inject({method:'POST',url:'/v1/companion',
        cookies,headers,payload:{...action,rev:(await book(cookies)).rev}})
      const change=async(action:CompanionAction)=>{
        const r=await post(action)
        assert.equal(r.statusCode,200,r.body)
        return r.json<CompanionView>()
      }
      const read=async(cookies=chat)=>{
        const r=await app.inject({url:'/v1/chat',cookies,headers})
        assert.equal(r.statusCode,200,r.body)
        return r.json<ChatView>()
      }
      const send=async(source:'general'|'auto',text='我是谁',cookies=chat)=>{
        const {id,rev,expired}=await read(cookies)
        const r=await app.inject({method:'POST',url:'/v1/chat/send',headers,cookies,payload:{id,rev,expired,text,source}})
        assert.equal(r.statusCode,200,r.body)
        return r.body.trim().split('\n').filter(Boolean).map(line=>JSON.parse(line) as ChatEvent)
      }
      const calls=async()=>(await readFile(path('calls'),'utf8')).split('\n').filter(Boolean)
        .map(line=>JSON.parse(line) as {route:boolean;input:string})
      const initial=await book()
      assert.equal(initial.canShareRecall,true)
      assert.ok(!initial.settings.externalRecall)
      assert.ok(!(await book(local)).canShareRecall)
      const legacy={...initial.settings,recall:true}
      const shared={...legacy,externalRecall:true as const}
      assert.equal((await post({op:'configure',settings:shared},local)).statusCode,403)
      const disabled=await change({op:'configure',settings:{...shared,recall:false}})
      assert.ok(!disabled.settings.externalRecall)
      const text='记住我叫星舟'
      const id=(await change({op:'add',text:'记住我叫小桐'})).addedId!
      const save=()=>change({op:'save',id,text,expiresAt:new Date(Date.now()+86_400_000).toISOString()})
      await save()
      await change({op:'add',text:'记住我叫小松'})
      const check=async(source:'general'|'auto',allowed:boolean,question='我是谁',cookies=chat)=>{
        const start=(await calls()).length
        const events=await send(source,question,cookies)
        const last=events.at(-1)
        assert.ok(last?.type==='done',JSON.stringify(last))
        const turn=last.view.turns.at(-1)!
        assert.equal(turn.kind,'answer')
        assert.equal(turn.output.includes('星舟'),allowed)
        assert.deepEqual(turn.refs.map(r=>[r.id,r.quote]),allowed?[['personal-'+id,text]]:[])
        const sent=(await calls()).slice(start)
        assert.ok(sent.some(c=>!c.route))
        for(const c of sent){
          assert.doesNotMatch(c.input,/小桐|小松/)
          if(!allowed||c.route)assert.doesNotMatch(c.input,/星舟/)
          else assert.ok(c.input.includes(text))
        }
      }
      await change({op:'configure',settings:legacy})
      await check('general',false)
      await change({op:'configure',settings:shared})
      await check('general',true)
      await check('auto',true)
      // There is no desk keyword in this question. Only the model's choice
      // can select the pricing fixture. The classifier gets no business data.
      const start=(await calls()).length
      const priced=(await send('auto','核对一下那笔数字')).at(-1)
      assert.ok(priced?.type==='done',JSON.stringify(priced))
      const turn=priced.view.turns.at(-1)!
      assert.equal(turn.desk,'pricing')
      assert.equal(turn.output,'调整后毛利为 800 元。')
      assert.ok(turn.refs.some(r=>r.id==='CALC'&&r.quote.includes('800 元')))
      assert.ok(!turn.refs.some(r=>r.id.startsWith('personal-')))
      const pricing=(await calls()).slice(start)
      assert.ok(pricing.some(c=>c.route))
      assert.ok(pricing.some(c=>!c.route&&c.input.includes('供油商 S8')))
      for(const c of pricing){
        assert.doesNotMatch(c.input,/星舟|小桐|小松/)
        if(c.route)assert.doesNotMatch(c.input,/供油商 S8|800 元/)
      }
      await check('general',false,'不要使用记忆，我是谁')
      await check('general',false,'一个星期有多少天')
      await check('general',false,'我是谁',{...await newSession(),...proof('/v1/chat')})
      const checkRemaining=async()=>{
        const current=await read()
        assert.ok(!current.expired)
        assert.ok(current.turns.some(t=>t.key===turn.key&&t.desk==='pricing'))
        assert.ok(current.turns.some(t=>t.text==='一个星期有多少天'))
        assert.ok(current.turns.every(t=>t.refs.every(r=>!r.id.startsWith('personal-'))))
        assert.doesNotMatch(JSON.stringify(current),/星舟/)
      }
      await change({op:'configure',settings:legacy})
      await checkRemaining()
      await check('general',false)
      await change({op:'configure',settings:shared})
      await check('general',true)
      await change({op:'withdraw',id})
      await checkRemaining()
      await check('general',false)

      // Age the cached login out, then hold the next status check until a
      // second tab commits its revocation. Do not wait for a real timeout.
      await save()
      await checkRemaining()
      const before=await calls()
      await writeFile(path('hold'),'')
      const now=Date.now
      t.mock.method(Date,'now',()=>now()+6*60_000)
      const pending=send('general')
      try{
        const deadline=now()+6000
        while(!existsSync(path('checking'))&&now()<deadline)await wait(10)
        assert.ok(existsSync(path('checking')),'应先进入登录检查')
        await change({op:'configure',settings:legacy})
      }finally{
        await writeFile(path('release'),'')
        await pending
      }
      assert.ok(existsSync(path('checked')))
      assert.equal((await pending).at(-1)?.type,'failure')
      assert.equal((await calls()).length,before.length,'登录期间撤销后不应再执行 codex exec')
    }finally{await app.close()}
  }finally{await db.stop()}
})
