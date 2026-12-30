import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempDisposable} from 'node:fs/promises'
import {randomUUID} from 'node:crypto'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {noticeRuntime} from '../server/notices/runtime.ts'
import {eventId,markRead,source,type Messages} from '../server/notices/messages.ts'
import {deliver,macArgs,sendWecom,wecomAddress,type Envelope,type Outcome} from '../server/notices/channels.ts'
import type {Attention} from '../shared/today.ts'
import {initSchema,type Context} from '../server/store.ts'

const s:Context={tenant:'one',actor:'director',rev:1}
const webhook='https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key='+'test'.repeat(8)
const enable={op:'enable',channel:'mac',version:'off',confirmed:true} as const
const setting=(api:ReturnType<typeof noticeRuntime>)=>({...enable,version:api.state(s,true).version})
const message=(id:string,read=false)=>({id,read,area:'live' as const,title:'内部报价',detail:'待确认',at:'2026-12-01',href:'#/live'})
const scenario=(...results:Outcome[])=>{
  let now=0
  const messages:Messages={quiet:false,items:[message('old')]}
  const calls:Envelope[]=[]
  const api=noticeRuntime(async()=>messages,async envelope=>{
    calls.push(envelope)
    return results.shift()??'accepted'
  },()=>now)
  api.change(s,setting(api),messages)
  return {api,calls,messages,advance:(ms:number)=>{now+=ms}}
}

test('按新事件重新通知，静默复查不重复提醒，改期和新提醒可再次送达',()=>{
  const a:Attention={id:'1',area:'live',at:'first',reason:'到期',title:'跟进',href:'#/live?job=1',level:'verify'}
  assert.equal(eventId(a,'deadline-1'),eventId({...a,at:'second'},'deadline-1'))
  assert.notEqual(eventId(a,'deadline-1'),eventId(a,'deadline-2'))
  assert.notEqual(eventId({...a,readStamp:'a'}),eventId({...a,readStamp:'b'}))
  const watch={...a,area:'studio' as const,href:'#/studio?watch=1'}
  assert.equal(eventId(watch,'1/'),eventId({...watch,at:'later'},'1/'))
  assert.notEqual(eventId(watch,'1/'),eventId(watch,'2/'))
})

test('对话站内提醒可显示，已授权外部渠道也不统计',async()=>{
  const {api,calls,messages}=scenario()
  messages.items.push(message('chat'))
  messages.localOnly=new Set(['chat'])
  messages.quiet=true
  messages.quietUnread=1
  await api.tick()
  assert.equal(calls.length,0)
  messages.quiet=false
  delete messages.quietUnread
  await api.tick()
  assert.equal(calls.length,0)
  messages.items.push(message('ordinary'))
  await api.tick()
  assert.deepEqual(calls.map(c=>c.count),[1])
  await api.close()
})

test('屏蔽存量、勿扰时保留，醒来仅合并新未读，并发轮询和一分钟内不重复',async()=>{
  const {api,calls,messages,advance}=scenario()
  await api.tick()
  messages.quiet=true
  messages.items.push(message('a'),message('b'),message('c'))
  await api.tick()
  assert.equal(calls.length,0)
  messages.items[2].read=true
  messages.quiet=false
  await Promise.all([api.tick(),api.tick(),api.tick()])
  assert.deepEqual(calls,[{channel:'mac',count:2,webhook:undefined}])
  messages.items.push(message('later'))
  advance(59999)
  await api.tick()
  assert.equal(calls.length,1)
  advance(1)
  await api.tick()
  advance(60_000)
  await api.tick()
  assert.deepEqual(calls.map(c=>c.count),[2,1])
  await api.close()
})

test('渠道独立启用，版本冲突、身份变化或非配对请求不能获取设置，密钥不回显',async()=>{
  const {api,calls,messages}=scenario()
  const version=api.state(s,true).version
  assert.throws(()=>api.change(s,{...enable,channel:'wecom',webhook},messages),{statusCode:409})
  assert.throws(()=>api.change({...s,device:'team'},enable,messages),{statusCode:409})
  messages.items.push(message('before-wecom'))
  api.change(s,{...enable,channel:'wecom',webhook,version},messages)
  assert.ok(!JSON.stringify(api.state(s,true)).includes('testtest'))
  for(const other of [{...s,tenant:'other'},{...s,rev:2},{...s,actor:'lin' as const}]){
    assert.equal(api.state(other,true).channels.wecom.enabled,false)
  }
  assert.equal(api.state(s,false).channels.wecom.available,false)
  messages.items.push(message('after-wecom'))
  await api.tick()
  assert.deepEqual(calls,[{channel:'mac',count:2,webhook:undefined},{channel:'wecom',count:1,webhook}])
  await api.close()
  assert.equal(api.state(s,true).version,'off')
})

test('权限失效即撤销，数据库暂时不可用时不发出通知',async()=>{
  let code=503
  let sent=false
  const api=noticeRuntime(async()=>{throw Object.assign(Error('stale'),{statusCode:code})},async()=>{sent=true;return 'accepted'})
  api.change(s,setting(api),{quiet:false,items:[]})
  await api.tick()
  assert.equal(api.state(s,true).channels.mac.enabled,true)
  code=409
  await api.tick()
  assert.equal(api.state(s,true).channels.mac.enabled,false)
  assert.equal(sent,false)
  await api.close()
})

test('关闭渠道中断在途投递，不影响随后重新开启的渠道',async()=>{
  const messages:Messages={quiet:false,items:[]}
  const started=Promise.withResolvers<void>()
  const api=noticeRuntime(async()=>messages,async(_,stop)=>{
    started.resolve()
    await new Promise(resolve=>stop.addEventListener('abort',resolve,{once:true}))
    return 'unknown'
  })
  api.change(s,setting(api),messages)
  messages.items.push(message('new'))
  const task=api.tick()
  await started.promise
  api.change(s,{op:'disable',channel:'mac',version:api.state(s,true).version},messages)
  api.change(s,setting(api),messages)
  await task
  assert.equal(api.state(s,true).channels.mac.status,'waiting')
  await api.close()
})

test('限流后先等一分钟再等两分钟，超过上限或回执不明均停止重发',async()=>{
  for(const last of ['retry','unknown','rejected'] as const){
    const {api,calls,messages,advance}=scenario('retry','retry',last)
    messages.items.push(message('a'))
    await api.tick()
    for(const delay of [60_000,120_000]){
      const before=calls.length
      advance(delay-1)
      await api.tick()
      assert.equal(calls.length,before)
      advance(1)
      await api.tick()
      assert.equal(calls.length,before+1)
    }
    assert.equal(api.state(s,true).channels.mac.status,last==='retry'?'rejected':last)
    advance(200_000)
    await api.tick()
    assert.equal(calls.length,3)
    await api.close()
  }
})

test('重试前已读或撤回的提醒不再发送',async()=>{
  const {api,calls,messages,advance}=scenario('retry')
  messages.items.push(message('a'),message('b'))
  await api.tick()
  messages.items=[message('a',true)]
  advance(60_000)
  await api.tick()
  assert.equal(calls.length,1)
  assert.equal(api.state(s,true).channels.mac.status,'waiting')
  await api.close()
})

test('企业微信只用固定 HTTPS 端点、禁止重定向，校验渠道回执；macOS 文本独立传参',async()=>{
  const signal=new AbortController().signal
  const msg='有 2 条新提醒'
  const attempts:{url:string;params?:RequestInit}[]=[]
  let response=Response.json({errcode:0})
  const post:typeof fetch=async(url,params)=>{attempts.push({url:String(url),params});return response}
  assert.ok(wecomAddress(webhook))
  for(const bad of [webhook.replace('https:','http:'),webhook.replace('qyapi.','a@qyapi.'),webhook+'&other=1',
    webhook.replace('qq.com','qq.com.example.org'),webhook+'#',webhook.replace('qyapi.weixin.qq.com','127.0.0.1')]){
    assert.equal(await sendWecom(bad,msg,signal,post),'rejected')
  }
  assert.equal(attempts.length,0)
  assert.equal(await sendWecom(webhook,msg,signal,post),'accepted')
  assert.equal(attempts[0].url,webhook)
  assert.equal(attempts[0].params?.redirect,'error')
  assert.equal(attempts[0].params?.method,'POST')
  assert.deepEqual(await new Response(attempts[0].params?.body).json(),{msgtype:'text',text:{content:msg}})
  for(const [res,outcome] of [[Response.json({errcode:45009}),'retry'],[Response.json({errcode:123}),'rejected'],
    [new Response('not-json'),'unknown'],[new Response('',{status:429}),'retry'],[new Response('',{status:503}),'unknown']] as const){
    response=res
    assert.equal(await sendWecom(webhook,msg,signal,post),outcome)
  }
  assert.equal(await sendWecom(webhook,msg,signal,async()=>{throw Error(webhook)}),'unknown')
  assert.deepEqual(macArgs(msg).slice(0,2),macArgs('another').slice(0,2))
  assert.equal(macArgs(msg)[2],msg)
})

test('企业微信实际组装的正文只有数量，模拟接收端不访问公网',async t=>{
  const sent:string[]=[]
  t.mock.method(globalThis,'fetch',async (_:string,params:RequestInit)=>{
    sent.push(await new Response(params.body).text())
    return Response.json({errcode:0})
  })
  const result=await deliver({count:3,channel:'wecom',webhook},new AbortController().signal)
  assert.equal(result,'accepted')
  assert.deepEqual(sent.map(body=>JSON.parse(body)),[{msgtype:'text',text:{content:'Nexus 管家 · 有 3 条新提醒，请打开 Nexus 管家查看。'}}])
})

test('独立 PG · 重复读取首轮失败、复查改期、跨工作区隔离、撤销与并发已读',async()=>{
  await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-notices-'))
  process.env.NEXUS_DATA_DIR=dir.path
  process.env.NEXUS_DISABLE_LOCAL_MODEL='1'
  process.env.NEXUS_LIVE_MODEL='0'
  for(const key of ['NEXUS_PUBLIC_ORIGIN','NEXUS_BRIDGE_CONFIG','NEXUS_INTEGRATIONS','NEXUS_FORM_CONFIG'])delete process.env[key]
  const {openCluster,localRoot}=await import('../server/postgres.ts')
  assert.equal(localRoot,dir.path)
  const {createApi}=await import('../server/api.ts')
  const db=await openCluster()
  assert.equal(db.reused,false)
  try{
    const {pool}=db
    await initSchema(pool)
    const app=await createApi(pool,0)
    try{
      await app.ready()
      const read=source(pool,async()=>[])
      const earlier=(seconds:number)=>new Date(Date.now()-seconds*1000).toISOString()
      const createdAt=earlier(90),failed=randomUUID(),tracking=randomUUID()
      const mission={key:'k',state:'tracking',followAt:earlier(40)}
      const active={goal:'内部复核',status:'active',createdAt,book:{cases:[mission]},runs:[{at:earlier(18)}]}
      await pool.query('INSERT INTO sessions(id) VALUES ($1),($2)',[s.tenant,'other'])
      await pool.query('INSERT INTO live_jobs(id,scope,tenant,body) VALUES ($1,$2,$3,$4),($5,$2,$3,$6)',
        [failed,'live-director',s.tenant,{goal:'内部失败',status:'failed',createdAt},tracking,active])
      const initial=await read(s)
      assert.equal(initial.items.length,2)
      assert.equal((await read({...s,tenant:'other'})).items.length,0)
      await Promise.all(initial.items.map(item=>markRead(pool,s,item.id)))
      const save=()=>pool.query('UPDATE live_jobs SET body=$1 WHERE id=$2',[active,tracking])
      active.runs[0].at=earlier(9)
      await save()
      assert.ok((await read(s)).items.every(item=>item.read))
      mission.followAt=earlier(5)
      await save()
      assert.deepEqual((await read(s)).items.filter(item=>!item.read).map(item=>item.title),['内部复核'])
      active.status='revoked'
      await save()
      assert.deepEqual((await read(s)).items.map(item=>item.title),['内部失败'])
      const stored=await pool.query('SELECT body FROM flows WHERE tenant=$1 AND scope=$2',[s.tenant,'notices-director'])
      assert.ok(!JSON.stringify(stored.rows).includes('内部'))
      await pool.query('UPDATE sessions SET rev=rev+1 WHERE id=$1',[s.tenant])
      await assert.rejects(read(s),{statusCode:409})
    }finally{await app.close()}
  }finally{await db.stop()}
})
