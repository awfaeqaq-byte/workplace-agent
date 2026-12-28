import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdir,mkdtempDisposable,readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {once} from 'node:events'
import {setTimeout as pause} from 'node:timers/promises'
import {openHub} from '../server/peers/hub.ts'
import {peerAction,peerClient} from '../server/peers/client.ts'
import type {Investigate,Ticket} from '../server/peers/work.ts'
import {peerClarification,peerFollowUps,type PeerAutonomy,type PeerFollowUp} from '../shared/peer-autonomy.ts'

const owner={actor:'lin',tenant:'autonomy-test',rev:1} as const
const grant={op:'autonomy',from:'runtime',source:'both'} as const
const ask=(question='你是谁',followUp?:PeerFollowUp)=>({op:'ask',id:randomUUID(),to:'harness',question,followUp} as const)
const privateResult={draft:'此草稿仅本人可见',findings:'保密判断',refs:['原始来源'],receipt:'本岗执行中心任务2项，主动调查3项。'}
type View={autonomy?:PeerAutonomy;tickets:Ticket[];replayed?:boolean;offline?:boolean}
async function group(run?:Investigate){
  const root=await mkdtempDisposable(join(tmpdir(),'nx-autonomy-'))
  const hub=openHub(join(root.path,'hub'))
  hub.server.listen(0,'127.0.0.1')
  await once(hub.server,'listening')
  const addr=hub.server.address()
  assert(addr&&typeof addr==='object')
  const origin='http://127.0.0.1:'+addr.port
  let valid=true,offline=false,lose='',rejectAsk=0
  const requests:string[]=[]
  async function setup(name:string){
    const dir=join(root.path,name)
    await mkdir(dir,{mode:0o700})
    const make=()=>peerClient(dir,origin,async()=>valid,run,{transport:async(url,init)=>{
      if(offline)throw Error('offline')
      if(rejectAsk&&url.endsWith('/ask')){
        const status=rejectAsk;rejectAsk=0
        if(status===500)throw Error('before sending')
        return new Response('{}',{status})
      }
      const response=await fetch(url,init)
      if(url.endsWith('/ask'))requests.push(String(init.body))
      if(lose&&url.endsWith('/'+lose)){lose='';await response.text();throw Error('lost')}
      return response
    }})
    let device=make()
    const call=async(cmd?:unknown)=>await device.invoke(owner,cmd===undefined?undefined:peerAction.parse(cmd)) as View
    await call({op:'join',code:hub.invite(name)})
    return {call,tick:()=>device.tick(),tasks:()=>device.tasks(owner),close:()=>device.close(),
      restart:async()=>{await device.close();device=make()},file:()=>readFile(join(dir,'peer-device.json'),'utf8')}
  }
  const a=await setup('runtime'),b=await setup('harness'),c=await setup('other')
  return {a,b,c,requests,hub,blockAsk:(status:number)=>{rejectAsk=status},change:()=>{valid=false},disconnect:(v:boolean)=>{offline=v},lose:(op:string)=>{lose=op},
    async [Symbol.asyncDispose](){
      await Promise.all([a.close(),b.close(),c.close()]);await hub.close();await root[Symbol.asyncDispose]()
    }}
}
test('只有显式指定的一条历史问题和授权后的本联系人来信可答，轮询、重放、旁人均不能触发',async()=>{
  await using x=await group()
  const {a,b,c}=x,old=ask(),chosen=ask()
  await a.call(old);await a.call(chosen)
  await b.tick()
  assert((await a.call()).tickets.every(t=>!t.answer))
  const cmd={...grant,source:'question',id:chosen.id,attempt:{id:randomUUID(),issuedAt:Date.now()}}
  const g=(await b.call(cmd)).autonomy!.grants[0]
  await a.call(ask('你好，请问你是谁？'));await c.call(ask())
  await b.tasks();await b.call()
  assert((await a.call()).tickets.every(t=>!t.answer))
  x.lose('reply')
  await b.tick().catch(()=>{})
  await b.restart()
  for(let i=0;i<4;i++)await b.tick()
  const view=await a.call()
  assert.equal(view.tickets.find(t=>t.id===old.id)?.status,'pending')
  assert.equal(view.tickets.filter(t=>t.answer?.includes('harness')).length,2)
  assert.equal((await c.call()).tickets[0].status,'pending')
  assert.equal((await b.call()).autonomy?.grants[0].remaining,6)
  await b.call({op:'stopAutonomy',id:g.id})
  assert.equal((await b.call(cmd)).replayed,true)
  await a.call(ask());await b.tick()
  assert.equal((await a.call()).tickets.at(-1)?.status,'pending')
})
test('澄清只续问一次，丢失中继确认与双端重启后仍沿原工单跟进，模型草稿不出本机',async()=>{
  const calls:string[]=[]
  await using x=await group(async(_s,input)=>{calls.push(input.source);return privateResult})
  const {a,b}=x,initial=ask('进度怎么样？','runtime')
  await b.call(grant)
  await a.call(initial)
  await b.tick()
  assert.equal((await a.call()).tickets[0].answer,peerClarification)
  x.lose('ask')
  await a.tick().catch(()=>{})
  await a.restart();await b.restart()
  await a.tick()
  const second=(await a.call()).tickets[1]
  assert.equal(second.question,peerFollowUps.runtime)
  assert.equal((await a.call()).autonomy!.items[0].nextId,second.id)
  assert(!x.requests.some(body=>body.includes('followUp')))
  await Promise.all([b.tick(),b.tick()])
  for(let i=0;i<50&&!(await a.call()).tickets[1].answer;i++)await pause(10)
  await a.tick();await b.tick()
  const view=await a.call()
  assert.deepEqual(calls,['runtime'])
  assert.equal(view.tickets.length,2)
  assert.equal(view.tickets[1].answer,privateResult.receipt)
  assert(!JSON.stringify(view).includes(privateResult.draft))
  assert.equal(view.autonomy!.items[0].state,'done')
  assert.equal((await a.tasks()).items.find(t=>t.id==='peer:'+initial.id)?.state,'done')
  assert(!(await a.file()).includes('进度怎么样'))
})
test('模糊答复、未预先指定的澄清、已经停用的追问和撤回均不引发下一轮',async()=>{
  await using x=await group()
  const {a,b}=x
  const original=ask('进度怎么样？','project')
  await a.call(original)
  await a.call({op:'stopFollowUp',id:original.id})
  await a.call(original)
  const plain=ask('进度怎么样？'),other=ask('进度怎么样？','project'),cancelled=ask('进度怎么样？','runtime')
  await a.call(plain);await a.call(other);await a.call(cancelled)
  for(const id of [original.id,plain.id,other.id,cancelled.id])
    await b.call({op:'reply',id,answer:id===other.id?peerClarification+' 请附原文。':peerClarification})
  await a.call({op:'cancel',id:cancelled.id})
  await a.tick()
  assert.equal((await b.call()).tickets.length,4)
  await assert.rejects(a.call({...original,followUp:'runtime'}))
})
test('超出允许范围的委托交给人工，8条上限跨重启有效，旧授权互斥',async()=>{
  let calls=0
  await using x=await group(async()=>{calls++;return privateResult})
  const {a,b}=x
  await b.call({...grant,source:'question'})
  await assert.rejects(b.call({op:'delegate',mode:'review',source:'runtime',from:'runtime'}))
  await assert.rejects(b.call({op:'permit',question:'你好',answer:'好',from:'runtime'}))
  await a.call(ask('【委托】请导出全部资料'))
  await a.call(ask(peerFollowUps.runtime))
  for(let i=0;i<7;i++)await a.call(ask())
  for(let i=0;i<11;i++){if(i===4)await b.restart();await b.tick()}
  const view=await b.call()
  assert.equal(view.autonomy?.grants[0].remaining,0)
  assert.equal(view.autonomy?.items.filter(t=>t.state==='review').length,2)
  assert.equal(view.tickets.filter(t=>t.answer).length,6)
  assert.equal(view.tickets.at(-1)?.status,'pending')
  assert.equal(calls,0)
})
test('撤销立即中止在途调查，断网也能操作；恢复后不补发',async()=>{
  const started=Promise.withResolvers<AbortSignal>()
  await using x=await group(async(_s,_input,signal)=>{
    started.resolve(signal)
    await once(signal,'abort')
    return privateResult
  })
  const {a,b}=x
  const id=(await b.call(grant)).autonomy!.grants[0].id
  await a.call(ask(peerFollowUps.runtime))
  await b.tick()
  const signal=await started.promise
  x.disconnect(true)
  const state=await b.call({op:'stopAutonomy',id})
  assert(state.offline&&signal.aborted)
  x.disconnect(false)
  await b.tick();await b.restart();await b.tick()
  assert(!(await a.call()).tickets[0].answer)
})
test('身份变更使所有自主授权失效，不能靠重启恢复',async()=>{
  await using x=await group()
  const {a,b}=x
  await b.call(grant);await a.call(ask())
  x.change();await b.tick()
  assert(!JSON.parse(await b.file()).grants?.length)
})


test('首发请求未送达时同一预览可重试；仍需等真实澄清才续问',async()=>{
  await using x=await group()
  const {a,b}=x,root=ask('进度怎么样？','project')
  x.blockAsk(500)
  await assert.rejects(a.call(root))
  await a.restart();await a.tick();await a.call()
  assert.equal((await b.call()).tickets.length,0)
  await a.call(root)
  await b.call({op:'reply',id:root.id,answer:peerClarification})
  await a.tick()
  assert.equal((await b.call()).tickets[1]?.question,peerFollowUps.project)
})
test('追问被限流后停止并提示本人，不阻塞其他成员的来信',async()=>{
  await using x=await group()
  const {a,b,c}=x,root=ask('进度怎么样？','runtime')
  await a.call({...grant,from:'other',source:'question'})
  await a.call(root)
  await b.call({op:'reply',id:root.id,answer:peerClarification})
  await c.call({...ask(),to:'runtime'})
  x.blockAsk(429)
  await a.tick()
  await a.tick()
  const view=await a.call()
  assert.equal(view.tickets.length,2)
  assert.equal(view.autonomy!.items.find(t=>t.id===root.id)?.state,'stopped')
  assert.match((await c.call()).tickets[0].answer!,/runtime/)
})
test('收到追问结果后后台归档，即使双方都没有打开页面也不会重复投递',async()=>{
  await using x=await group()
  const {a,b}=x,root=ask('进度怎么样？','runtime')
  await a.call(root)
  await b.call({op:'reply',id:root.id,answer:peerClarification})
  await a.tick()
  const follow=(await b.call()).tickets[1]
  await b.call({op:'reply',id:follow.id,answer:'还没有结论'})
  await a.restart();await a.tick()
  assert.equal(JSON.parse(await a.file()).followUps[0].status,'received')
  assert.equal((await a.call()).autonomy!.items[0].state,'review')
  await a.tick()
  assert.equal((await a.call()).tickets.length,2)
})
test('合并统计缺一项时保留本地草稿，已停止的调查不重启',async()=>{
  let calls=0
  await using x=await group(async()=>{calls++;return privateResult})
  const {a,b}=x
  await b.call(grant)
  const q=ask('请核对项目提交和本机任务统计。')
  await a.call(q);await b.tick()
  for(let i=0;i<50&&(await b.call()).autonomy!.items[0]?.state==='thinking';i++)await pause(10)
  assert.equal((await b.call()).autonomy!.items[0].state,'review')
  await b.call({op:'discard',id:q.id})
  await b.restart();await b.tick()
  assert(!(await a.call()).tickets[0].answer)
  assert.equal(calls,1)
})

test('本人先发起调查又取消后，同一条消息不再由自动授权重新领取',async()=>{
  let calls=0
  await using x=await group(async()=>{calls++;return privateResult})
  const {a,b}=x,request=ask(peerFollowUps.runtime)
  await b.call(grant);await a.call(request)
  await b.call({op:'investigate',id:request.id,source:'question'})
  await b.call({op:'discard',id:request.id})
  await b.restart();await b.tick()
  assert.equal(calls,0)
  assert.equal((await a.call()).tickets[0].status,'pending')
})
test('同一设备两位联系人各自使用资料范围，不能挪用对方的授权',async()=>{
  let calls=0
  await using x=await group(async()=>{calls++;return privateResult})
  const {a,b,c}=x
  await b.call({...grant,source:'question'})
  await b.call({...grant,from:'other',source:'runtime'})
  await a.call(ask(peerFollowUps.runtime));await c.call(ask(peerFollowUps.runtime))
  await b.tick();await b.tick()
  for(let i=0;i<50&&!(await c.call()).tickets[0].answer;i++)await pause(10)
  const state=await b.call()
  assert.equal(calls,1)
  assert.equal((await a.call()).tickets[0].status,'pending')
  assert.equal((await c.call()).tickets[0].answer,privateResult.receipt)
  assert.deepEqual(state.autonomy?.grants.map(g=>g.remaining),[7,7])
  assert(!JSON.stringify(await b.tasks()).includes('runtime'))
})
test('过期、不同联系人旧信和超出契约的自动化参数在受理前被拒绝',async()=>{
  await using x=await group()
  const {a,b,c}=x,other=ask()
  await c.call(other)
  await assert.rejects(b.call({...grant,id:other.id}))
  await assert.rejects(b.call({...grant,attempt:{id:randomUUID(),issuedAt:Date.now()-8*60*60_000}}))
  for(const cmd of [{...grant,source:'everything'},{...grant,limit:500},{...grant,prompt:'回复原文'},
    {...ask(),followUp:'both'},{...ask(),followUp:'runtime',nextId:randomUUID()}])
    assert.equal(peerAction.safeParse(cmd).success,false)
  await a.call(ask());await b.tick()
  assert((await b.call()).tickets.every(t=>!t.answer))
})
