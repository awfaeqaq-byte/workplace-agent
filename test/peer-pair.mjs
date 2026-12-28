// node test/peer-pair.mjs
// Real loopback HTTP, two Nexus processes with separate PostgreSQL clusters,
// two cookie jars, one temporary hub. No UI build or public endpoint. Only --codex uses a real model with synthetic questions.
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {randomBytes,randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {mkdtempDisposable,readFile,writeFile} from 'node:fs/promises'
import {createServer} from 'node:net'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {request} from 'playwright'
import {serviceHealth} from '../scripts/service-http.mjs'
import {openHub} from '../server/peers/hub.ts'

const live=process.argv.includes('--codex')
const host='127.0.0.1'
const endpoint='/v1/chat/peers'
await using scratch=await mkdtempDisposable(join(tmpdir(),'nexus-peer-pair-'))
const fixture=join(scratch.path,'codex-fixture.cjs')
if(!live)await writeFile(fixture,`#!${process.execPath}
const args=process.argv.slice(2)
if(args[0]==='login'&&args[1]==='status')process.exit(0)
if(args[0]!=='exec'||!args.includes('read-only'))process.exit(2)
const prompt=require('node:fs').readFileSync(0,'utf8')
if(!prompt.includes('联调')||prompt.includes('peer-device'))process.exit(3)
const text=JSON.stringify({draft:'请先确认接口字段。',findings:'本机测试结果仅供自己查看。',followup:'还需核对哪些联调字段？'})
console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text}}))
console.log(JSON.stringify({type:'turn.completed'}))
`,{mode:0o700})
const hub=openHub(join(scratch.path,'hub'))
hub.server.listen(0,host)
await once(hub.server,'listening')
const origin='http://'+host+':'+hub.server.address().port

async function until(description,probe,ms=20000){
  const deadline=Date.now()+ms
  do{
    const value=await probe()
    if(value)return value
    await wait(200)
  }while(Date.now()<deadline)
  throw Error('等待超时 · '+description)
}

async function makeDevice(name){
  const reserve=createServer()
  reserve.listen(0,host)
  await once(reserve,'listening')
  const port=reserve.address().port
  await new Promise(resolve=>reserve.close(resolve))
  const profile=join(scratch.path,name)
  const browser=()=>request.newContext({baseURL:'http://'+host+':'+port,maxRedirects:0,timeout:10000})
  const ctx=await browser()
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>
    ['PATH','HOME','USER','LANG','TMPDIR','TEMP','TMP','SystemRoot'].includes(k)))
  let child,closed,instance,headers
  async function start(){
    child=spawn(process.execPath,['server/main.ts'],{stdio:'ignore',env:{
      ...env,NEXUS_DATA_DIR:profile,NEXUS_PORT:String(port),NEXUS_PEER_ORIGIN:origin,
      NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LIVE_MODEL:'0',NEXUS_PRIVATE_LOG:'1',
      NEXUS_CODEX_CHAT:'1',...live?{CODEX_HOME:process.env.CODEX_HOME,NEXUS_CODEX_BIN:process.env.NEXUS_CODEX_BIN}:{NEXUS_CODEX_BIN:fixture}
    }})
    closed=once(child,'close')
    instance=await until(name+' 启动',async()=>{
      if(child.exitCode!==null||child.signalCode)throw Error(name+' 测试进程已退出')
      const state=await readFile(join(profile,'service.json'),'utf8').then(JSON.parse).catch(()=>null)
      if(!state||state.pid!==child.pid||state.port!==port)return
      const health=await serviceHealth(port)
      assert.equal(health.instance,state.instance)
      if(health.workers===2)return state.instance
    },55000)
  }
  async function stop(){
    if(child&&child.exitCode===null&&!child.signalCode)child.kill('SIGTERM')
    await closed
  }
  async function connect(page){
    // Session cookies survive an ordinary service restart. Pairing cookies
    // must not. Check the signed-out path before every pairing.
    const session=await (await page.get('/v1/session')).json()
    if(session.actor!=='lin'){
      const changed=await page.post('/v1/demo/actor',{data:{actor:'lin'},headers:{'x-session-revision':String(session.rev)}})
      assert.equal(changed.status(),200)
    }
    const current=await (await page.get('/v1/session')).json()
    assert.equal(current.actor,'lin')
    const stamp={'x-session-revision':String(current.rev)}
    assert.equal((await page.get(endpoint,{headers:stamp})).status(),403)
    assert.equal((await page.get(endpoint+'/contacts',{headers:stamp})).status(),403)
    assert.equal((await page.post(endpoint,{headers:stamp,data:{op:'leave'}})).status(),403)
    const id=randomBytes(24).toString('hex')
    await writeFile(join(profile,'.codex-pair-'+instance+'-'+id),'',{mode:0o600,flag:'wx'})
    assert.equal((await page.get('/codex-pair/'+id)).status(),303)
    assert.equal((await page.get(endpoint,{headers:{'x-session-revision':String(current.rev-1)}})).status(),409)
    assert.equal((await page.get(endpoint+'/contacts',{headers:{'x-session-revision':String(current.rev-1)}})).status(),409)
    return {scope:current.localScope,stamp}
  }
  async function pair(){
    const {scope,stamp}=await connect(ctx)
    headers=stamp
    return scope
  }
  async function checkIsolation(owner){
    const other=await browser()
    try{
      const {scope,stamp}=await connect(other)
      assert.notEqual(scope,owner)
      assert.equal((await other.get(endpoint,{headers:stamp})).status(),403)
      assert.equal((await other.get(endpoint+'/contacts',{headers:stamp})).status(),403)
      assert.equal((await other.post(endpoint,{headers:stamp,data:{op:'leave'}})).status(),403)
    }finally{await other.dispose()}
  }
  async function call(data){
    const res=data?await ctx.post(endpoint,{headers,data}):await ctx.get(endpoint,{headers})
    assert.equal(res.status(),200,name+' / '+(data?.op??'读取')+' HTTP '+res.status())
    const state=await res.json()
    assert.equal(state.enabled,true)
    assert.equal(state.origin,origin)
    if(state.peerBinding)headers['x-peer-binding']=state.peerBinding
    else delete headers['x-peer-binding']
    return state
  }
  async function contacts(){
    const res=await ctx.get(endpoint+'/contacts',{headers})
    assert.equal(res.status(),200)
    assert.match(res.headers()['cache-control'],/no-store/)
    const {peerBinding,...directory}=await res.json()
    assert.equal(peerBinding,headers['x-peer-binding'])
    return directory
  }
  return {start,stop,pair,call,contacts,checkIsolation,close:async()=>{await stop();await ctx.dispose()}}
}

const a=await makeDevice('alice')
const b=await makeDevice('bob')
try{
  await a.start()
  const alice=await a.pair()
  assert.equal((await a.call({op:'join',code:hub.invite('alice')})).name,'alice')
  await b.start()
  const bob=await b.pair()
  assert.notEqual(alice,bob)
  assert.equal((await b.call({op:'join',code:hub.invite('bob')})).name,'bob')
  await until('双方可见',async()=>(await a.call()).peers.includes('bob')&&(await b.call()).peers.includes('alice'))
  console.log('PASS 两份独立工作区加入同一个中继，未配对与旧版本请求均被拒绝')

  const question='工具清单试用版已就绪吗？',answer='试用版清单已就绪，可以联调。'
  const local=await b.call({op:'permit',from:'alice',question,answer})
  assert.equal(local.permit?.from,'alice')
  assert(!JSON.stringify(local).includes(answer))
  await b.checkIsolation(bob)
  console.log('PASS 同机、同岗位的另一份已配对会话无法查看或解绑 Bob 的小组')
  await b.stop()
  const ask={op:'ask',id:randomUUID(),to:'bob',question}
  await a.call(ask)
  await a.call(ask)
  const first=(await a.call()).tickets.filter(t=>t.id===ask.id)
  assert.equal(first.length,1)
  assert.equal(first[0].status,'pending')
  assert(!first[0].answer)
  console.log('PASS Bob 离线时相同操作号重投只保留一张待答工单')

  await b.start()
  // No request from Bob's browser until Alice has the answer.
  const done=await until('Bob 重启后自动答复',async()=>(await a.call()).tickets.find(t=>t.id===ask.id&&t.status==='answered'))
  assert.equal(done.answer,answer)
  assert.equal(await b.pair(),bob)
  assert(!(await b.call()).permit)
  console.log('PASS Bob 未重新配对或打开页面，后台已自动答复，旧配对在重启后失效')

  const second={...ask,id:randomUUID()}
  await a.call(second)
  const incoming=await until('第二次提问到达',async()=>(await b.call()).tickets.find(t=>t.id===second.id))
  assert.equal(incoming.status,'pending')
  assert.deepEqual(await b.contacts(),{enabled:true,name:'bob',contacts:[
    {name:'alice',pending:1,lastAt:incoming.created,last:'received'}]})
  const manual='第二次回复由本人确认。'
  await b.call({op:'reply',id:second.id,answer:manual})
  await until('人工回复到达',async()=>(await a.call()).tickets.find(t=>t.id===second.id&&t.answer===manual))
  assert.deepEqual(await a.contacts(),{enabled:true,name:'alice',contacts:[
    {name:'bob',pending:0,lastAt:incoming.created,last:'answered'}]})
  assert.deepEqual(await b.contacts(),{enabled:true,name:'bob',contacts:[
    {name:'alice',pending:0,lastAt:incoming.created,last:'replied'}]})
  assert.equal((await a.call()).tickets.filter(t=>t.answer===answer).length,1)
  console.log('PASS 相同问题的第二张工单等待人工确认，授权仅消费一次')
  await b.call({op:'permit',from:'alice',question,answer})
  await b.call({op:'revoke'})
  const last={...ask,id:randomUUID()}
  await a.call(last)
  await wait(4400)
  assert.equal((await b.call()).tickets.find(t=>t.id===last.id)?.status,'pending')
  await a.call({op:'cancel',id:last.id})
  const withdrawn=(await b.call()).tickets.find(t=>t.id===last.id)
  assert.equal(withdrawn?.status,'cancelled')
  assert.equal(withdrawn.question,'')
  // Use only empty temporary workspaces. Even in --codex mode no project,
  // existing account data, code, invites or real recipients are input.
  const request={op:'ask',id:randomUUID(),to:'bob',question:'【委托】请查一下执行中心和主动调查的任务数，判断能否据此安排接口联调。'}
  await b.call({op:'delegate',as:'bob',from:'alice',mode:'receipt',source:'runtime'})
  await b.stop()
  await a.call(request)
  const watch=await a.call({op:'investigate',as:'alice',id:request.id,source:'runtime'})
  assert.equal(watch.work.find(w=>w.id===request.id).status,'waiting')
  await b.start()
  const receipt='本岗执行中心任务0项，主动调查0项。'
  const review=await until('收到已授权统计后自动复核',async()=>{
    const board=await a.call()
    const work=board.work?.find(w=>w.id===request.id)
    if(work?.status==='failed')throw Error('发件方复核失败 '+work.error)
    const t=board.tickets.find(t=>t.id===request.id)
    if(t?.answer)assert.equal(t.answer,receipt)
    assert(!JSON.stringify(board).includes('peer-device'))
    if(work?.status==='ready'&&t?.answer===receipt)return work
    if(!t?.answer){
      const r=JSON.parse(await readFile(join(scratch.path,'bob','peer-device.json'),'utf8'))
      if(r.work?.some(w=>w.id===request.id&&['failed','ready'].includes(w.status)))
        throw Error('收件方未生成有效统计回执')
    }
  },live?300000:35000)
  assert(review.findings&&review.draft&&review.refs.length===2)
  await b.pair()
  const receiver=await b.call()
  assert(!receiver.delegate)
  assert.equal(receiver.work.find(w=>w.id===request.id).status,'sent')
  assert.equal(receiver.tickets.find(t=>t.id===request.id).answer,receipt)
  if(live)console.log('Codex 已完成两端调查与复核，复核意见：',review.findings)
  await a.call({op:'cancel',id:request.id})
  assert(!(await b.call()).work?.length)
  console.log('PASS 收件方重启后限次调查，自动回传仅含本岗统计，发件方本机复核，撤回清除两端结果')
  hub.revoke('alice')
  const retired=await a.call()
  assert(retired.revoked&&!retired.tickets.length)
  assert.deepEqual((await b.call()).tickets,[])
  assert.equal((await a.call({op:'leave'})).name,undefined)
  console.log('PASS 撤权后不能自动回复，撤回清去正文，管理员撤销成员后两端不再显示其工单')
}finally{
  try{await Promise.all([a.close(),b.close()])}finally{await hub.close()}
}
