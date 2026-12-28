import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempDisposable,readFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {setTimeout as pause} from 'node:timers/promises'
import {peerClient} from '../server/peers/client.ts'
import type {Investigate} from '../server/peers/work.ts'

const session={actor:'lin',tenant:'my-desktop',rev:1} as const
const relay='https://relay.example.org'
const make=(from='alice',to='bob',answer?:string)=>({
  id:randomUUID(),from,to,created:Date.now()-1000,expires:Date.now()+3600000,
  status:answer?'answered':'pending',answer,question:'协作原文'
})
async function lab(investigate?:Investigate){
  const dir=await mkdtempDisposable(join(tmpdir(),'nexus-peer-tasks-'))
  const calls:string[]=[]
  const box={name:'alice',peers:['alice','bob'],tickets:[make()]}
  let current=true
  const health={status:200,afterRead:()=>{}}
  const client=peerClient(dir.path,relay,async()=>current,investigate,{transport:async(url,init)=>{
    calls.push(url)
    if(url===relay+'/v1/peers/join')return Response.json({name:box.name})
    if(url!==relay+'/v1/peers/sync'||init.body!=='{}')throw Error('只允许查询')
    health.afterRead()
    return Response.json({...box,now:Date.now()},{status:health.status})
  }})
  await client.invoke(session,{op:'join',code:'synthetic'})
  calls.length=0
  return {client,box,calls,health,expire:()=>{current=false},
    read:()=>readFile(join(dir.path,'peer-device.json'),'utf8'),
    async [Symbol.asyncDispose](){await client.close();await dir[Symbol.asyncDispose]()}}
}

test('真实小组仅投影仍有效的工单，答复仅代表收到意见，工作区切换与失联立即隐藏',async()=>{
  await using x=await lab()
  const {client,box,health,calls}=x
  const [out]=box.tickets
  const received=make('bob','alice'),answered=make('alice','bob','答复原文'),replied=make('bob','alice','回执原文')
  box.tickets.push(received,answered,replied,make('alice','not_in_group'),make('alice','alice'),
    {...make(),status:'cancelled'},{...make(),expires:Date.now()},{...make(),created:Date.now()+60000})
  for(const other of [{...session,device:'team'},{...session,tenant:'other'},{...session,actor:'director' as const}])
    await assert.rejects(client.tasks(other),/原个人工作区/)
  assert.equal(calls.length,0)
  const result=await client.tasks(session)
  assert.deepEqual(result.items.map(t=>[t.id,t.state]),[
    ['peer:'+out.id,'waiting'],['peer:'+received.id,'review'],['peer:'+answered.id,'review'],['peer:'+replied.id,'done']])
  assert.equal(result.items[0].href,'#/handoff?peers=1&ticket='+out.id)
  assert.equal(result.items[2].updatedAt,answered.created)
  assert.doesNotMatch(JSON.stringify(result),/原文|alice|bob|tenant|origin|token/)
  for(const status of [401,503]){
    health.status=status
    assert.deepEqual(await client.tasks(session),{items:[],offline:true})
  }
  health.status=200
  box.tickets.push(make('bob','someone_else'))
  assert.deepEqual(await client.tasks(session),{items:[],offline:true})
  box.tickets.pop()
  health.afterRead=x.expire
  await assert.rejects(client.tasks(session),/身份已更新/)
  assert(calls.every(url=>url===relay+'/v1/peers/sync'))
})

test('查看任务不能消费授权，后台在授权答复到达后恰好核对一次，原答复变动即隐藏旧结果',async()=>{
  const inputs:Parameters<Investigate>[1][]=[]
  const release=Promise.withResolvers<void>()
  await using x=await lab(async(_s,input)=>{
    inputs.push(input)
    await release.promise
    return {draft:'本地草稿',findings:'私人判断',refs:['私人引用'],followup:'私人建议'}
  })
  const {client,box}=x
  const [ticket]=box.tickets
  await client.invoke(session,{op:'investigate',source:'question',id:ticket.id})
  const task=async()=>(await client.tasks(session)).items[0]
  assert.match((await task()).detail,/答复后/)
  const before=await x.read()
  ticket.status='answered'
  ticket.answer='答复原文'
  assert.equal((await task()).state,'waiting')
  assert.equal(await x.read(),before)
  assert.equal(inputs.length,0)
  try{
    const count=x.calls.length
    // If both the timer and the immediate refresh fire during a slow UI
    // poll the authorized work must get a turn, exactly once.
    await Promise.all([task(),client.tick(),client.tick()])
    assert.equal(x.calls.length-count,2)
    assert.equal((await task()).state,'running')
  }finally{release.resolve()}
  for(let i=0;i<60&&(await task()).state==='running';i++)await pause(10)
  const ready=await task()
  assert.equal(ready.state,'review')
  assert.match(ready.detail,/复核/)
  assert.doesNotMatch(JSON.stringify(ready),/原文|本地草稿|私人/)
  await client.tick()
  assert.deepEqual(inputs,[{source:'question',question:ticket.question,answer:ticket.answer}])
  ticket.answer='新的答复'
  assert.notEqual((await task()).detail,ready.detail)
  ticket.status='cancelled'
  assert.deepEqual(await client.tasks(session),{items:[]})
  assert(x.calls.every(url=>url===relay+'/v1/peers/sync'))
})
