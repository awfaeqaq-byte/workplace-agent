import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {mkdtempDisposable} from 'node:fs/promises'
import {createServer} from 'node:http'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {setTimeout as delay} from 'node:timers/promises'
import Fastify from 'fastify'
import {noticeRuntime} from '../server/notices/runtime.ts'
import {markRead,reservations,source,type Messages} from '../server/notices/messages.ts'
import {sendWecom,type Outcome} from '../server/notices/channels.ts'
import {initSchema,type Context} from '../server/store.ts'

const owner:Context={tenant:randomUUID(),actor:'director',rev:1}
const webhook='https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key='+'synthetic'.repeat(3)
const enable={op:'enable',channel:'wecom',confirmed:true,webhook} as const
const item=(id:string)=>({id,read:false,area:'live' as const,title:'内部工作表',detail:'只限本岗',at:'2026-01-01',href:'#/live'})
const empty=():Messages=>({quiet:false,items:[]})
const grant=(runtime:ReturnType<typeof noticeRuntime>,s=owner)=>({...enable,version:runtime.state(s,true).version})

test('Webhook 真实回环 HTTP · 错误路由不触发底层重发，不把超长或矛盾回执当成可重试',async t=>{
  let code=421,body=''
  const writes:string[]=[]
  const server=createServer(async(req,res)=>{
    const index=writes.push('')-1
    req.setEncoding('utf8')
    for await(const chunk of req)writes[index]+=chunk
    res.writeHead(code,{'content-type':'application/json'}).end(body)
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(async()=>{
    server.closeAllConnections()
    await new Promise<void>(resolve=>server.close(()=>resolve()))
  })
  const address=server.address()
  assert.ok(address&&typeof address!=='string')
  // The validated dummy address is deliberately discarded before any I/O.
  const post:typeof fetch=(_,options)=>fetch('http://127.0.0.1:'+address.port+'/fixture',options)
  const send=()=>sendWecom(webhook,'有 2 条新提醒',AbortSignal.timeout(3000),post)
  const first=await send()
  await delay(60)
  assert.equal(writes.length,1)
  assert.equal(first,'unknown')
  assert.deepEqual(JSON.parse(writes[0]),{msgtype:'text',text:{content:'有 2 条新提醒'}})
  code=429
  body=JSON.stringify({errcode:0})
  assert.equal(await send(),'unknown')
  code=200
  body=JSON.stringify({errcode:45009,errmsg:'x'.repeat(10_000)})
  assert.equal(await send(),'unknown')
  body=JSON.stringify({errcode:45009})
  assert.equal(await send(),'retry')
  assert.equal(writes.length,4)
})

test('关闭后重放旧开启请求，或重启后带入上一次开启表单均被拒绝',async()=>{
  const create=()=>noticeRuntime(async()=>empty(),async()=>'unknown')
  const runtime=create()
  const stale=grant(runtime)
  runtime.change(owner,stale,empty())
  runtime.change(owner,{op:'disable',channel:'wecom',version:runtime.state(owner,true).version},empty())
  assert.throws(()=>runtime.change(owner,stale,empty()),{statusCode:409})
  const beforeStop=grant(runtime)
  await runtime.close()
  const restarted=create()
  assert.equal(restarted.state(owner,true).channels.wecom.enabled,false)
  assert.throws(()=>restarted.change(owner,beforeStop,empty()),{statusCode:409})
  await restarted.close()
})

test('限流重试只处理原先的未读项，新到提醒有自己的重试机会',async()=>{
  let now=0
  const queue=empty()
  const sent:number[]=[]
  const outcomes:Outcome[]=['retry','retry','retry','accepted']
  const runtime=noticeRuntime(async()=>queue,async envelope=>{
    sent.push(envelope.count)
    return outcomes.shift()??'unknown'
  },()=>now)
  runtime.change(owner,grant(runtime),queue)
  queue.items=[item('a')]
  await runtime.tick()
  now=60_000
  await runtime.tick()
  queue.items.push(item('b'))
  now=180_000
  await runtime.tick()
  now=240_000
  await runtime.tick()
  assert.deepEqual(sent,[1,1,1,1])
  assert.equal(runtime.state(owner,true).channels.wecom.status,'accepted')
  await runtime.close()
})

test('健康只记录完整轮次，空轮成功，数据源断开报错，单个渠道的结果不对外披露',async()=>{
  const states:boolean[]=[]
  let error=0
  const runtime=noticeRuntime(async()=>{
    if(error)throw Object.assign(Error('private'),{statusCode:error})
    return {quiet:false,items:[item('a')]}
  },async()=>{throw Error(webhook)},Date.now,ok=>states.push(ok))
  await runtime.tick()
  runtime.change(owner,grant(runtime),empty())
  error=503
  await Promise.all([runtime.tick(),runtime.tick()])
  error=0
  await runtime.tick()
  assert.equal(runtime.state(owner,true).channels.wecom.status,'unknown')
  assert.deepEqual(states,[true,false,true])
  assert.equal(JSON.stringify(runtime.state({...owner,tenant:'another'},true)).includes('unknown'),false)
  await runtime.close()
})

test('某个工作区的渠道响应慢，其他工作区仍能及时提醒，健康等待整轮结束',async()=>{
  const gate=Promise.withResolvers<void>()
  const arrived=Promise.withResolvers<void>()
  const health:boolean[]=[]
  const other={...owner,tenant:randomUUID()}
  const runtime=noticeRuntime(async s=>({items:s.tenant===owner.tenant?[item('one')]:[item('one'),item('two')],quiet:false}),
    async e=>{
      if(e.count===1){await gate.promise;return 'unknown'}
      arrived.resolve()
      return 'accepted'
    },Date.now,ok=>health.push(ok))
  for(const s of [owner,other])runtime.change(s,grant(runtime,s),empty())
  const task=runtime.tick()
  try{
    const timely=await Promise.race([arrived.promise.then(()=>true),delay(150,false)])
    assert.equal(timely,true)
    assert.deepEqual(health,[])
  }finally{gate.resolve();await task}
  assert.deepEqual(health,[true])
  assert.equal(runtime.state(owner,true).channels.wecom.status,'unknown')
  assert.equal(runtime.state(other,true).channels.wecom.status,'accepted')
  await runtime.close()
})

test('独立 PostgreSQL · 同一授权中的事件不能因暂停或再次对账而重复提醒',{timeout:60_000},async t=>{
  await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-notice-recovery-'))
  for(const key of Object.keys(process.env))if(key.startsWith('NEXUS_'))delete process.env[key]
  Object.assign(process.env,{NEXUS_DATA_DIR:dir.path,NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LIVE_MODEL:'0'})
  const {openCluster,localRoot}=await import('../server/postgres.ts')
  const {createApi}=await import('../server/api.ts')
  assert.equal(localRoot,dir.path)
  const db=await openCluster()
  assert.equal(db.reused,false)
  const {pool}=db
  try{
    await initSchema(pool)
    const app=await createApi(pool,0)
    try{
      await app.ready()
      await pool.query('INSERT INTO sessions(id) VALUES($1)',[owner.tenant])
      const settings={quiet:false}
      await pool.query('INSERT INTO flows(tenant,scope,body) VALUES($1,$2,$3)',
        [owner.tenant,'companion-director',{entries:[],ignored:[],settings}])
      const read=source(pool,async()=>[])
      await t.test('待核对工单的重复更新不能重新打开已读项',async()=>{
        const id=randomUUID()
        await pool.query(`INSERT INTO bridge_out(id,tenant,scope,source_rev,kind,target,message,digest,endpoint,status)
          VALUES($1,$2,'live-director',0,'ticket_note','T-1','内部资料','sample','disabled','unknown')`,[id,owner.tenant])
        const before=(await read(owner)).items[0]
        await markRead(pool,owner,before.id)
        await pool.query("UPDATE bridge_out SET rev=rev+1,updated=updated+interval '2 minutes' WHERE id=$1",[id])
        const after=(await read(owner)).items[0]
        assert.equal(after.id,before.id)
        assert.equal(after.read,true)
      })
      await t.test('不确定是否送达的提醒暂时不在任务列表，恢复时只提醒真正的新期限',async()=>{
        let now=0
        const sent:number[]=[]
        const runtime=noticeRuntime(read,async e=>{sent.push(e.count);return 'unknown'},()=>now)
        runtime.change(owner,grant(runtime),await read(owner))
        const id=randomUUID()
        const earlier=(n:number)=>new Date(Date.now()-n*1000).toISOString()
        const due={key:'one',state:'tracking',followAt:earlier(60)}
        const job={goal:'私有材料',status:'active',book:{cases:[due]},createdAt:earlier(90),runs:[{at:earlier(70)}]}
        await pool.query('INSERT INTO live_jobs(id,tenant,scope,body) VALUES($1,$2,$3,$4)',[id,owner.tenant,'live-director',job])
        const tick=async(status:string)=>{
          job.status=status
          await pool.query('UPDATE live_jobs SET body=$1 WHERE id=$2',[job,id])
          now+=60_000
          await runtime.tick()
        }
        await runtime.tick()
        await tick('paused')
        await tick('active')
        assert.deepEqual(sent,[1])
        due.followAt=earlier(10)
        await tick('active')
        assert.deepEqual(sent,[1,1])
        await runtime.close()
      })
      await t.test('回执未知且任务暂停时重启，重新开启后恢复旧事项不能重发',async()=>{
        const id=randomUUID()
        const at=new Date(Date.now()-60_000).toISOString()
        const job={goal:'机密样品计划',status:'active',createdAt:at,runs:[{at,attention:{at}}]}
        const sent:number[]=[]
        const start=()=>noticeRuntime(read,async e=>{sent.push(e.count);return 'unknown'},Date.now,undefined,reservations(pool))
        const first=start()
        first.change(owner,grant(first),await read(owner))
        await pool.query('INSERT INTO live_jobs(id,tenant,scope,body) VALUES($1,$2,$3,$4)',[id,owner.tenant,'live-director',job])
        await first.tick()
        await first.close()
        const save=()=>pool.query('UPDATE live_jobs SET body=$1 WHERE id=$2',[job,id])
        job.status='paused'
        await save()
        const next=start()
        await next.tick()
        assert.equal(next.state(owner,true).channels.wecom.enabled,false)
        next.change(owner,grant(next),await read(owner))
        job.status='active'
        await save()
        await next.tick()
        assert.deepEqual(sent,[1])
        job.runs[0].attention.at=new Date().toISOString()
        await save()
        await next.tick()
        assert.deepEqual(sent,[1,1])
        await next.close()
        const rows=await pool.query("SELECT body FROM flows WHERE tenant=$1 AND scope LIKE 'notice%'",[owner.tenant])
        for(const privateText of [webhook,id,job.goal,'wecom','webhook','qyapi','actor','title','href'])
          assert.ok(!JSON.stringify(rows.rows).includes(privateText))
      })
      await t.test('并发保留同一事件只得到一份，手动已读不清尝试记录，其他渠道独立核对',async()=>{
        const reserve=reservations(pool)
        const signal=new AbortController().signal
        const id='c'.repeat(64),read='b'.repeat(64)
        await markRead(pool,owner,read)
        const tryOnce=()=>reserve(owner,'wecom',[id,read],signal)
        const claimed=await Promise.all([tryOnce(),tryOnce()])
        assert.deepEqual(claimed.flat(),[id])
        await markRead(pool,owner,'a'.repeat(64))
        assert.deepEqual(await tryOnce(),[])
        assert.deepEqual(await reserve(owner,'mac',[id],signal),[id])
        const canceled=new AbortController()
        canceled.abort()
        assert.equal(await reserve(owner,'wecom',['d'.repeat(64)],canceled.signal),null)
        assert.deepEqual(await reserve(owner,'wecom',['d'.repeat(64)],signal),['d'.repeat(64)])
      })
      await t.test('真实通知路由、定时器与回环机器人 · 勿扰、权限、退出以及只发数量',async t=>{
        const http=globalThis.fetch
        const calls:string[]=[]
        const bot=createServer(async(req,res)=>{
          let body=''
          req.setEncoding('utf8')
          for await(const chunk of req)body+=chunk
          calls.push(body)
          res.writeHead(503).end()
        })
        bot.listen(0,'127.0.0.1')
        await once(bot,'listening')
        const a=bot.address()
        assert.ok(a&&typeof a!=='string')
        const {registerNotices}=await import('../server/notices/index.ts')
        const server=Fastify()
        t.after(async()=>{
          await server.close()
          bot.closeAllConnections()
          await new Promise<void>(resolve=>bot.close(()=>resolve()))
          delete process.env.NEXUS_CODEX_CHAT
        })
        process.env.NEXUS_CODEX_CHAT='1'
        // Preserve the real sender but force every one of its requests to a
        // random localhost socket. No shell, webhook or account is contacted.
        t.mock.method(globalThis,'fetch',async(url:RequestInfo|URL,init?:RequestInit)=>{
          assert.equal(url,webhook)
          return http('http://127.0.0.1:'+a.port+'/private-fixture',init)
        })
        t.mock.timers.enable({apis:['setInterval','Date'],now:Date.now()})
        const health:boolean[]=[]
        let finished=Promise.withResolvers<void>()
        let slow=false
        const waiting=Promise.withResolvers<void>(),resume=Promise.withResolvers<void>()
        registerNotices(server,pool,async()=>owner,req=>req.headers['x-paired']==='yes',async()=>{
          if(slow){slow=false;waiting.resolve();await resume.promise}
          return []
        },ok=>{
          health.push(ok);finished.resolve()
        })
        const root=await server.listen({host:'127.0.0.1',port:0})
        const call=async(data?:object,status=200,extra:Record<string,string>={})=>{
          const res=await http(root+'/v1/chat/notices',{method:data?'POST':'GET',headers:{
            'sec-fetch-site':'same-origin','x-workspace-scope':'test','x-session-revision':'1',
            'x-paired':'yes',origin:root,'content-type':'application/json',...extra},body:JSON.stringify(data)})
          assert.equal(res.status,status)
          const text=await res.text()
          assert.ok(!text.includes(webhook))
          return JSON.parse(text)
        }
        const tick=async()=>{
          finished=Promise.withResolvers<void>()
          t.mock.timers.tick(8000)
          await finished.promise
        }
        assert.deepEqual(health,[true])
        const initial=await call()
        const cmd={...enable,version:initial.version}
        await call(cmd,403,{'x-paired':'no'})
        await call(cmd,403,{'x-forwarded-for':'127.0.0.1'})
        await call(cmd,403,{origin:'http://example.invalid'})
        await call(cmd,403,{'x-session-revision':'2'})
        const enabled=await call(cmd)
        assert.equal(enabled.channels.wecom.enabled,true)
        await call(cmd,409)
        // Closing must take effect before waiting on a slow inbox snapshot.
        slow=true
        const off=call({op:'disable',channel:'wecom',version:enabled.version})
        try{
          await waiting.promise
          assert.equal((await call()).channels.wecom.enabled,false)
        }finally{resume.resolve();await off}
        await call({...cmd,version:(await call()).version})
        const id=randomUUID()
        const time=new Date().toISOString()
        const body={goal:'重点名单.xlsx',status:'active',createdAt:time,runs:[{at:time,attention:{at:time}}]}
        await pool.query('INSERT INTO live_jobs(id,tenant,scope,body) VALUES($1,$2,$3,$4)',[id,owner.tenant,'live-director',body])
        const clock=(minutes:number)=>{
          const now=new Date(Date.now()+minutes*60_000)
          return [now.getHours(),now.getMinutes()].map(v=>String(v).padStart(2,'0')).join(':')
        }
        const quiet=(enabled:boolean)=>pool.query("UPDATE flows SET body=jsonb_set(body,'{settings}',$1::jsonb) WHERE tenant=$2 AND scope='companion-director'",
          [{quiet:enabled,from:clock(-5),to:clock(5)},owner.tenant])
        await quiet(true)
        await tick()
        assert.deepEqual(calls,[])
        await quiet(false)
        await tick()
        assert.deepEqual(calls.map(c=>JSON.parse(c)),[{msgtype:'text',text:{content:'Nexus 管家 · 有 1 条新提醒，请打开 Nexus 管家查看。'}}])
        const sent=await call()
        assert.equal(sent.channels.wecom.status,'unknown')
        assert.equal((await call(undefined,200,{'x-paired':'no'})).channels.wecom.enabled,false)
        t.mock.timers.setTime(Date.now()+65_000)
        await tick()
        assert.equal(calls.length,1)
        const current=sent.items.find((v:{title:string})=>v.title===body.goal)
        await call({op:'read',id:current.id})
        await call({op:'read',id:'0'.repeat(64)},409)
        assert.equal((await call()).items.find((v:{id:string})=>v.id===current.id).read,true)
        await pool.query('UPDATE sessions SET rev=rev+1 WHERE id=$1',[owner.tenant])
        t.mock.timers.setTime(Date.now()+65_000)
        await tick()
        assert.equal(calls.length,1)
        assert.ok(health.every(Boolean))
      })
    }finally{await app.close()}
  }finally{await db.stop()}
})
