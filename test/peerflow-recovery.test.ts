import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempDisposable} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {peerClient} from '../server/peers/client.ts'
import type {Ticket} from '../server/peers/work.ts'
import {peerClarification,peerFollowUps,type PeerAutonomy} from '../shared/peer-autonomy.ts'
import {pair,question,request} from './fixtures/peer-recovery.ts'

const permit={op:'permit',from:'alice',question,answer:'仅限下一封同文来信'}

test('本人接管固定答复的来信后，即使取消调查并重启，也不会补发或把授权转给下一封',async()=>{
  for(const retry of [false,true]){
    await using x=await pair()
    const first=request()
    await x.b(permit)
    await x.a(first)
    if(retry){
      x.faults.reply='not-received'
      await assert.rejects(x.tick())
    }
    await x.b({op:'investigate',id:first.id,source:'question'})
    await x.b({op:'discard',id:first.id})
    await x.a(request())
    await x.restart()
    await x.tick()
    assert.deepEqual(x.replies,retry?[{id:first.id,answer:permit.answer}]:[])
    assert.equal((await x.b()).permit,undefined)
    assert((await x.a()).tickets.every(t=>t.status==='pending'))
    assert.equal(x.calls.length,0)
  }
})

test('接管同文的第二封或不匹配的来信不会消耗第一封的授权',async()=>{
  await using x=await pair()
  await x.b(permit)
  const first=request()
  await x.a(first)
  for(const text of [question,'请核对另一个问题']){
    const other={...request(),question:text}
    await x.a(other)
    await x.b({op:'investigate',id:other.id,source:'question'})
    await x.b({op:'discard',id:other.id})
  }
  await x.restart()
  await x.tick()
  assert.deepEqual(x.replies,[{id:first.id,answer:permit.answer}])
})

const owner={actor:'lin',tenant:'simulated',rev:1} as const
type View={offline?:boolean;autonomy?:PeerAutonomy;tickets:Ticket[]}

// Lose the response on either side of the simulated mailbox write.
async function sender(){
  const dir=await mkdtempDisposable(join(tmpdir(),'nexus-peerflow-'))
  const tickets:Ticket[]=[],posts:{id:string;to:string;question:string}[]=[]
  const faults={offline:false,loss:'' as ''|'before'|'after'}
  const connect=()=>peerClient(dir.path,'https://relay.invalid',async()=>true,undefined,{transport:async(url,init)=>{
    if(faults.offline)throw Error('offline')
    if(url.endsWith('/join'))return Response.json({name:'alice'})
    if(url.endsWith('/sync'))return Response.json({name:'alice',peers:['bob'],tickets,now:Date.now()})
    assert(url.endsWith('/ask'))
    const post=JSON.parse(String(init.body))
    posts.push(post)
    if(faults.loss==='before')throw Error('not delivered')
    const created=Date.now()
    tickets.push({...post,from:'alice',created,expires:created+86_400_000,status:'pending'})
    if(faults.loss==='after')throw Error('no acknowledgement')
    return Response.json({ok:true})
  }})
  let client=connect()
  const invoke=async(cmd?:Parameters<typeof client.invoke>[1])=>await client.invoke(owner,cmd) as View
  await invoke({op:'join',code:'synthetic'})
  const root={op:'ask',id:randomUUID(),to:'bob',question:'进度怎么样？',followUp:'runtime'} as const
  return {root,invoke,tickets,posts,faults,tick:()=>client.tick(),
    restart:async()=>{await client.close();client=connect()},
    async [Symbol.asyncDispose](){await client.close();await dir[Symbol.asyncDispose]()}}
}

test('首发已送达但回执丢失，离线取消后即使收到澄清也不再自动追问',async()=>{
  await using x=await sender()
  x.faults.loss='after'
  await assert.rejects(x.invoke(x.root))
  x.faults.offline=true
  const plan=(await x.invoke()).autonomy?.items[0]
  assert.equal(plan?.state,'waiting')
  assert.equal(plan.nextId,undefined)
  await x.invoke({op:'stopFollowUp',id:plan.id})
  Object.assign(x.tickets[0],{status:'answered',answer:peerClarification})
  await x.restart()
  x.faults.offline=false
  x.faults.loss=''
  await x.tick()
  assert.equal(x.posts.length,1)
  assert.equal((await x.invoke()).autonomy?.items[0]?.state,'stopped')
})

test('追问未确认时离线可停止后续重试，重连只展示已经送达的原追问',async()=>{
  for(const loss of ['before','after'] as const){
    await using x=await sender()
    await x.invoke(x.root)
    Object.assign(x.tickets[0],{status:'answered',answer:peerClarification})
    x.faults.loss=loss
    await assert.rejects(x.tick())
    assert.equal(x.posts[1].question,peerFollowUps.runtime)
    x.faults.offline=true
    await x.restart()
    const view=await x.invoke()
    assert.equal(view.offline,true)
    assert.doesNotMatch(JSON.stringify(view),/进度怎么样|统计|澄清|任务数量/)
    const plan=view.autonomy?.items[0]
    assert.equal(plan?.id,x.root.id)
    assert.equal(plan.state,'waiting')
    assert.equal(plan.nextId,undefined)
    const stop={op:'stopFollowUp',id:plan.id} as const
    assert.deepEqual((await x.invoke(stop)).autonomy?.items,[])
    await x.invoke(stop)
    await x.restart()
    x.faults.offline=false
    x.faults.loss=''
    await x.tick()
    const restored=await x.invoke()
    assert.equal(x.posts.length,2)
    assert.equal(restored.tickets.length,loss==='before'?1:2)
    assert.equal(restored.autonomy?.items[0]?.state,'stopped')
    assert.equal(restored.autonomy?.items[0]?.nextId,loss==='after'?x.posts[1].id:undefined)
    if(loss==='after'){
      x.tickets[1].question=peerFollowUps.project
      assert.equal((await x.invoke()).autonomy?.items[0]?.nextId,undefined)
    }
  }
})

test('追问尚未送达时在线仍可停止，继续重试沿用原编号，已确认后不能再取消自动追问',async()=>{
  for(const cancel of [true,false]){
    await using x=await sender()
    await x.invoke(x.root)
    Object.assign(x.tickets[0],{status:'answered',answer:peerClarification})
    x.faults.loss='before'
    await assert.rejects(x.tick())
    x.faults.loss=''
    await x.restart()
    const pending=(await x.invoke()).autonomy?.items[0]
    assert.equal(pending?.state,'waiting')
    assert.equal(pending.nextId,undefined)
    const stop={op:'stopFollowUp',id:x.root.id} as const
    if(cancel)await x.invoke(stop)
    await x.tick()
    const restored=(await x.invoke()).autonomy?.items[0]
    assert.equal(restored?.state,cancel?'stopped':'sent')
    assert.equal(x.posts.length,cancel?2:3)
    if(!cancel){
      assert.deepEqual(x.posts[2],x.posts[1])
      assert.equal(restored.nextId,x.posts[1].id)
      await assert.rejects(x.invoke(stop),{statusCode:409})
    }
  }
})
