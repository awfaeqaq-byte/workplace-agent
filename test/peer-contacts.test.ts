import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempDisposable,readFile,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {peerClient} from '../server/peers/client.ts'
import {fingerprint} from '../server/peers/work.ts'

const origin='https://group.example.org'
const session={actor:'director',tenant:'contact-test',rev:2} as const
const binding={actor:session.actor,tenant:session.tenant,origin,name:'alice',token:'a'.repeat(64),
  permit:{from:'bob',question:'问题原文',answer:'授权答复',after:1,until:2,expires:2,revision:1}}
const ticket=(from:string,to:string,created:number,status='pending',expires=200)=>({
  id:randomUUID(),from,to,created,expires,status,question:'问题原文',answer:status==='answered'?'答复原文':undefined,
})

test('侧栏只投影在组管家的往来方向、时间与待答数量，不消费本机授权',async()=>{
  await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-contacts-'))
  const file=join(dir.path,'peer-device.json')
  let polls=0
  const client=peerClient(dir.path,undefined,async()=>true,undefined,{transport:async(url,init)=>{
    polls++
    assert.equal(url,origin+'/v1/peers/sync')
    assert.equal(init.body,'{}')
    return Response.json({name:'alice',now:100,peers:['zoe','bob','anna','alice','bob','dave','carl','eve','frank'],tickets:[
      ticket('bob','alice',55),ticket('bob','alice',40),ticket('bob','alice',72,'pending',100),
      ticket('eve','alice',20,'answered'),ticket('alice','frank',45,'cancelled'),
      ticket('alice','carl',50,'answered'),ticket('alice','dave',80),ticket('dave','alice',30),
      ticket('not_member','alice',90),ticket('alice','alice',91),
    ]})
  }})
  try{
    assert.deepEqual(await client.contacts(session),{enabled:true,contacts:[]})
    await writeFile(file,JSON.stringify(binding),{mode:0o600})
    for(const other of [{...session,tenant:'another'},{...session,actor:'lin' as const},{...session,device:'team'}])
      await assert.rejects(client.contacts(other),/原个人工作区/)
    assert.equal(polls,0)
    const directory=await client.contacts(session)
    assert(typeof directory.peerBinding==='string')
    assert.match(directory.peerBinding,/^[a-f0-9]{64}$/)
    assert.deepEqual(directory,{enabled:true,name:'alice',peerBinding:directory.peerBinding,contacts:[
      {name:'dave',pending:1,last:'sent',lastAt:80},
      {name:'bob',pending:2,last:'received',lastAt:55},
      {name:'carl',pending:0,last:'answered',lastAt:50},
      {name:'frank',pending:0,last:'cancelled',lastAt:45},
      {name:'eve',pending:0,last:'replied',lastAt:20},
      {name:'anna',pending:0},{name:'zoe',pending:0},
    ]})
    assert.equal(polls,1)
    assert.equal(await readFile(file,'utf8'),JSON.stringify(binding))
  }finally{await client.close()}
})

test('侧栏在断网、凭据失效、收件箱不符或用户中途切换时不泄漏其他成员',async()=>{
  await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-contacts-'))
  const file=join(dir.path,'peer-device.json')
  await writeFile(file,JSON.stringify(binding),{mode:0o600})
  const mailbox={name:'alice',peers:['bob'],now:50,tickets:[ticket('alice','bob',10)]}
  let valid=true
  let get=()=>Response.json(mailbox)
  const client=peerClient(dir.path,undefined,async()=>valid,undefined,{transport:async()=>get()})
  try{
    for(const reply of [
      ()=>{throw Error('offline')},()=>new Response(null,{status:429}),
      ()=>Response.json({...mailbox,name:'carol'}),
      ()=>Response.json({...mailbox,tickets:[ticket('bob','carol',10)]}),
    ]){
      get=reply
      assert.deepEqual(await client.contacts(session),{enabled:true,name:'alice',contacts:[],offline:true,revoked:false})
    }
    get=()=>new Response(null,{status:401})
    assert.deepEqual(await client.contacts(session),{enabled:true,name:'alice',contacts:[],offline:true,revoked:true})
    get=()=>{valid=false;return Response.json(mailbox)}
    await assert.rejects(client.contacts(session),/身份已更新/)
    assert.equal(await readFile(file,'utf8'),JSON.stringify(binding))
  }finally{await client.close()}
})

test('侧栏只计需要本人答复的来信，自动核查、转人工和结束时更新状态',async()=>{
  await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-contact-state-'))
  const file=join(dir.path,'peer-device.json')
  const now=Date.now()
  const ask={...ticket('bob','alice',now-20,'pending',now+60000),status:'pending' as const}
  const manual={...ask,id:randomUUID(),created:now-30}
  const box={name:'alice',now,peers:['bob'],tickets:[ask]}
  const grant={id:randomUUID(),from:'bob',source:'question',revision:session.rev,
    expires:now+60000,after:now-10,until:now+60000,claims:[
      {id:ask.id,hash:fingerprint(ask),updated:now,status:'new'}]}
  const work={id:ask.id,mode:'receipt',status:'queued',source:'runtime',revision:session.rev,
    expires:now+60000,updated:now,run:randomUUID(),grant:randomUUID(),until:now+60000,
    automatic:true,fingerprint:fingerprint(ask)}
  const client=peerClient(dir.path,undefined,async()=>true,undefined,{transport:async url=>{
    assert.equal(url,origin+'/v1/peers/sync')
    return Response.json(box)
  }})
  async function check(fields:object,pending:number,last:string){
    const data=JSON.stringify({...binding,...fields})
    await writeFile(file,data,{mode:0o600})
    const {contacts}=await client.contacts(session)
    assert.deepEqual(contacts,[{name:'bob',pending,last,lastAt:ask.created}])
    assert.equal(await readFile(file,'utf8'),data,'侧栏轮询不能改动授权或调查')
  }
  try{
    await check({grants:[grant]},0,'automatic')
    box.tickets.push(manual)
    await check({grants:[grant]},1,'automatic')
    grant.claims[0].status='review'
    await check({grants:[grant]},2,'received')
    box.tickets.pop()
    await check({work:[work]},0,'automatic')
    await check({work:[{...work,status:'sending'}]},0,'automatic')
    const prepared={draft:'草稿',findings:'核查结果',refs:[]}
    const confirming={...work,status:'confirming',prepared}
    await check({work:[confirming]},1,'received')
    const receipt='本岗执行中心任务2项，主动调查3项。'
    await check({work:[{...confirming,prepared:{...prepared,receipt}}]},0,'automatic')
    for(const change of [{mode:'review'},{status:'failed'},{status:'ready'},{revision:1},
      {expires:now-1},{fingerprint:'x'.repeat(64)},{status:'running'}]){
      await check({work:[{...work,...change}]},1,'received')
    }
    Object.assign(ask,{status:'answered',answer:'回复'})
    await check({work:[work]},0,'replied')
    Object.assign(ask,{status:'cancelled',answer:undefined})
    await check({grants:[grant]},0,'cancelled')
  }finally{await client.close()}
})
