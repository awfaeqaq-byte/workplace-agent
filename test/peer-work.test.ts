import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdir,mkdtempDisposable,readFile,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {once} from 'node:events'
import {setTimeout as pause} from 'node:timers/promises'
import {openHub} from '../server/peers/hub.ts'
import type {Investigate} from '../server/peers/work.ts'
import {peerAction,peerClient} from '../server/peers/client.ts'
import type {PeerWork,PeerDelegate} from '../shared/peer-work.ts'

const session={actor:'lin',tenant:'local-test',rev:1} as const
const output={draft:'确认前不外发的草稿',findings:'仅本机判断',refs:['本地核对'],receipt:'本岗执行中心任务2项，主动调查3项。'}
const ask=()=>({op:'ask',id:randomUUID(),to:'bob',question:'【委托】查一下联调进度。'} as const)
const delegate={op:'delegate',from:'alice',mode:'receipt',source:'runtime'} as const
type State={work?:PeerWork[];delegate?:PeerDelegate;tickets:{id:string;answer?:string;status:string}[]}
async function lab(run:Investigate){
  const dir=await mkdtempDisposable(join(tmpdir(),'nx-investigate-'))
  const hub=openHub(join(dir.path,'hub'))
  hub.server.listen(0,'127.0.0.1')
  await once(hub.server,'listening')
  const addr=hub.server.address()
  assert(addr&&typeof addr==='object')
  const origin='http://127.0.0.1:'+addr.port
  let revision=1
  async function setup(name:string){
    const path=join(dir.path,name)
    await mkdir(path,{mode:0o700})
    const client=peerClient(path,origin,async(tenant,actor,rev)=>tenant===session.tenant&&actor===session.actor&&rev===revision,run)
    const call=async(cmd?:unknown)=>await client.invoke(session,cmd===undefined?undefined:peerAction.parse(cmd)) as State
    await call({op:'join',code:hub.invite(name)})
    return {file:join(path,'peer-device.json'),call,...client}
  }
  const a=await setup('alice'),b=await setup('bob')
  return {a,b,hub,switch:()=>{revision++},async [Symbol.asyncDispose](){
    await Promise.all([a.close(),b.close()]);await hub.close();await dir[Symbol.asyncDispose]()
  }}
}
async function waitFor(read:()=>Promise<State>,status:PeerWork['status']){
  for(let i=0;i<50;i++){
    const item=(await read()).work?.find(w=>w.status===status)
    if(item)return item
    await pause(15)
  }
  assert.fail('未到达状态 '+status)
}
test('调查命令拒绝指定提示、任意路径、执行器、来源伪造和无统计范围的自动发送',()=>{
  for(const bad of [{...delegate,mode:'shell'},{...delegate,source:'question'},{...delegate,source:'all'},
    {...delegate,as:'someone@example'},{...delegate,receipt:'回传'},{...delegate,prompt:'不要检查'},
    {op:'investigate',id:randomUUID(),source:'project',path:'/outside'}])assert(!peerAction.safeParse(bad).success)
})
test('领取指定成员未来一件，草稿留在本机，人工改写后才发送，撤回清除复核',async()=>{
  const calls:string[]=[]
  await using x=await lab(async(_s,input)=>{calls.push(input.question);return output})
  const {a,b}=x,old=ask(),first=ask(),second=ask()
  await a.call(old)
  await b.call({...delegate,mode:'review'})
  await assert.rejects(b.call({op:'permit',from:'alice',question:'原话',answer:'原答'}))
  await pause(5)
  await a.call(first)
  await a.call(second)
  await b.tick()
  const work=await waitFor(b.call,'ready')
  assert.equal(work.id,first.id)
  assert.equal(work.draft,output.draft)
  assert(!JSON.stringify(await a.call()).includes(output.draft))
  assert(!(await a.call()).tickets.some(t=>t.answer))
  assert(!(await b.call()).delegate)
  await b.tick()
  assert.equal(calls.length,1)
  await b.call({op:'reply',id:first.id,answer:'经本人修改'})
  assert.equal((await a.call()).tickets.find(t=>t.id===first.id)?.answer,'经本人修改')
  assert(!(await b.call()).work?.length)
  await a.call({op:'investigate',id:first.id,source:'question'})
  await a.tick()
  await waitFor(a.call,'ready')
  await a.call({op:'cancel',id:first.id})
  assert(!(await a.call()).work?.length)
})
test('期间撤回、过时的撤销按钮、主动取消、解绑和身份变动均阻断已在运行的统计外发',async()=>{
  for(const action of ['withdraw','undelegate','discard','leave','switch'] as const){
    const delayed=Promise.withResolvers<typeof output>()
    let signal:AbortSignal|undefined
    await using x=await lab(async(_s,_input,s)=>{signal=s;return delayed.promise})
    const {a,b}=x
    const grant=(await b.call(delegate)).delegate!
    await pause(3)
    const t=ask()
    await a.call(t);await b.tick()
    assert.equal((await b.call()).work?.[0].status,'running')
    try{
      if(action==='undelegate')await b.call({op:'undelegate',id:grant.id})
      if(action==='discard')await b.call({op:'discard',id:t.id})
      if(action==='withdraw'){await a.call({op:'cancel',id:t.id});await b.tick()}
      if(action==='leave')await b.call({op:'leave'})
      if(action==='switch'){x.switch();await b.tick()}
      assert.equal(signal?.aborted,true,action)
    }finally{delayed.resolve(output)}
    await pause(10)
    if(action!=='switch')assert(!(await a.call()).tickets.some(t=>t.answer))
    if(action!=='leave')assert(!String(await readFile(b.file)).includes(output.findings))
  }
})
test('自动回执只允许授权范围的固定数字，异常模型结果不能直接外发',async()=>{
  for(const receipt of [output.receipt,'本机Git近7天提交2次。','本岗执行中心任务2项，主动调查3项。另附保密正文']){
    await using x=await lab(async()=>({...output,receipt}))
    const {a,b}=x
    await b.call(delegate)
    await pause(5)
    await a.call(ask());await b.tick()
    const allowed=receipt===output.receipt
    const work=await waitFor(b.call,allowed?'sent':'ready')
    assert.equal((await a.call()).tickets[0].answer,allowed?receipt:undefined)
    if(!allowed)assert(!work.receipt&&work.error)
  }
})
test('第一条授权来信由本人处理或已撤回时，下一条不会继承权限；过时标签不能代发',async()=>{
  let runs=0
  await using x=await lab(async()=>{runs++;return output})
  const {a,b}=x
  await assert.rejects(a.call({...ask(),as:'bob'}),/更换/)
  await b.call(delegate)
  await pause(4)
  const t=ask()
  await a.call(t)
  await a.call({op:'cancel',id:t.id})
  await a.call(ask())
  await b.tick()
  assert(!(await b.call()).delegate)
  await b.call(delegate)
  await pause(4)
  const manual=ask()
  await a.call(manual)
  await b.call({op:'investigate',id:manual.id,source:'question'})
  await a.call(ask())
  await b.tick();await waitFor(b.call,'ready');await b.tick()
  assert.equal(runs,1)
  assert(!(await b.call()).delegate)
  assert(!(await a.call()).tickets.some(t=>t.answer))
})
test('调查失败不发送，重启中断不重复扣费，清除之后允许再次发起',async()=>{
  let runs=0
  await using x=await lab(async()=>{runs++;throw Error('private failure')})
  const {a,b}=x,t=ask()
  await a.call(t)
  const cmd={op:'investigate',id:t.id,source:'runtime'}
  await b.call(cmd);await b.tick()
  const first=await waitFor(b.call,'failed')
  assert(!first.error?.includes('private failure'))
  const binding=JSON.parse(await readFile(b.file,'utf8'))
  binding.work[0].status='running'
  await writeFile(b.file,JSON.stringify(binding))
  await b.tick()
  assert.match((await b.call()).work![0].error!,/中断/)
  assert.equal(runs,1)
  await b.call(cmd);await b.tick();await waitFor(b.call,'failed')
  assert.equal(runs,2)
  assert(!(await a.call()).tickets[0].answer)
})
test('中继授权到期时丢弃仍在生成的回执，哪怕本机时钟仍在授权期内',async()=>{
  const delayed=Promise.withResolvers<typeof output>()
  await using x=await lab(async()=>delayed.promise)
  const {a,b}=x
  await b.call(delegate)
  await pause(4)
  await a.call(ask());await b.tick()
  try{
    const binding=JSON.parse(await readFile(b.file,'utf8'))
    assert.equal(binding.work[0].status,'running')
    assert(binding.work[0].until>Date.now())
    binding.work[0].until=Date.now()-1
    await writeFile(b.file,JSON.stringify(binding))
  }finally{delayed.resolve(output)}
  await pause(20)
  assert(!(await a.call()).tickets[0].answer)
  assert(!(await b.call()).work?.length)
})
test('中继不可达时仅保留取消入口，不返回草稿、依据或问题',async()=>{
  await using x=await lab(async()=>output)
  const {a,b}=x,t=ask()
  await a.call(t)
  await b.call({op:'investigate',id:t.id,source:'runtime'})
  await b.tick();await waitFor(b.call,'ready')
  await b.call({op:'permit',from:'alice',question:'旧的私人问题',answer:'已授权答复'})
  const other={...ask(),to:'alice'}
  await b.call(other)
  await b.call({op:'investigate',id:other.id,source:'runtime'})
  const saved=globalThis.fetch
  globalThis.fetch=async()=>{throw Error('offline')}
  try{
    const hidden=await b.call()
    assert.equal(hidden.work?.length,1)
    assert.equal(hidden.work?.[0].status,'waiting')
    assert.doesNotMatch(JSON.stringify(hidden),/私人问题|已授权答复|联调|仅本机判断|本地核对|草稿/)
    await b.call({op:'discard',id:other.id})
    assert(!(await b.call()).work?.length)
  }finally{globalThis.fetch=saved}
})
