import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempDisposable} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import type {Snapshot,Attention} from '../shared/today.ts'
import {matchingJumps,openItems,overviewJumps,pageJump,readOverview} from '../src/overview.ts'
import {bindWorkspace,pendingDraft,workspaceOwner} from '../src/workspace-intent.ts'
import {initSchema,type Context} from '../server/store.ts'
import {initStudio,owned} from '../server/kernel/store.ts'
import {previousTrial,reusableMethods} from '../server/kernel/reuse.ts'

const at='2026-10-12T06:00:00.000Z'
const item:Attention={area:'live',id:'01',title:'A01 设备停机调查',reason:'已到约定期限',level:'verify',at,href:'#/live?job=01'}
const data:Snapshot={actor:'lin',at,focus:[item],running:[item],waiting:[],history:[item],reuse:[],
  metrics:{checks:1,silent:0,tracking:0,live:1,files:0,tools:0},quiet:false,
  counts:{working:1,waiting:0},next:[{kind:'调查',busy:false,href:item.href,title:item.title,at}]}

test('工作台 · 名称优先、全半角匹配、多个词必须都满足，同一调查不会出现多次',()=>{
  const live=pageJump('live','主动调查','个人管家')
  const studio=pageJump('studio','执行中心','个人管家')
  const demo=pageJump('bid','投标跟踪','场景演练 · 投标')
  const pages=[live,studio,demo]
  const records=overviewJumps(data)
  assert.equal(records.length,1)
  assert.equal(records[0].note,'主动调查 · 已到约定期限')
  assert.equal(matchingJumps('设备',pages,records)[0].href,item.href)
  assert.deepEqual(matchingJumps('ａ０１　停机',pages,records),records)
  assert.deepEqual(matchingJumps('csv ＭＣＰ',pages,records),[studio])
  assert.deepEqual(matchingJumps('设备 如何撤销',pages,records),[])
  assert.deepEqual(matchingJumps(' ',pages,records),[...records,live,studio])
  assert.deepEqual(matchingJumps('投标跟踪',pages,records)[0],demo)
  assert.deepEqual(matchingJumps('投标跟踪',pages.slice(0,2),records),[])
})

test('工作台 · 阅读普通提醒不能清掉到期核实，也不会清掉新一轮提醒',()=>{
  const before=Object.getOwnPropertyDescriptor(globalThis,'localStorage')
  const override=(getItem:(key:string)=>string|null)=>{
    Object.defineProperty(globalThis,'localStorage',{value:{getItem},configurable:true})
  }
  try{
    const read:Attention={...item,level:'reply',readStamp:at,reason:'普通提醒'}
    const newer={...read,readStamp:'2026-10-12T07:00:00.000Z'}
    override(k=>k==='nx.live.read.01'?at:null)
    assert.deepEqual(openItems([read,item,newer]),[item,newer])
    override(()=>{throw Error('storage disabled')})
    assert.deepEqual(openItems([read,item]),[read,item])
  }finally{
    if(before)Object.defineProperty(globalThis,'localStorage',before)
    else Reflect.deleteProperty(globalThis,'localStorage')
  }
})

test('工作台 · 读取只发版本，在服务返回其他角色或拒绝时候停止投影',async t=>{
  const controller=new AbortController()
  const get=t.mock.method(globalThis,'fetch',async(url:string,init:RequestInit)=>{
    assert.equal(url,'/v1/today')
    assert.equal(init.cache,'no-store')
    assert.deepEqual(init.headers,{'x-session-revision':'12'})
    assert.equal(init.body,undefined)
    return Response.json(data)
  })
  assert.deepEqual(await readOverview('lin',12,controller.signal),data)
  await assert.rejects(readOverview('buyer',12,controller.signal),{status:409})
  get.mock.mockImplementation(async()=>new Response(null,{status:403}))
  await assert.rejects(readOverview('lin',12,controller.signal),{status:403})
  get.mock.mockImplementation(async()=>Response.json({...data,waiting:undefined,running:undefined,reuse:undefined}))
  assert.deepEqual((await readOverview('lin',12,controller.signal)).waiting,[])
})

test('一次性草稿 · 同一身份重连可读，换设备、切回原岗、取过、超时或时钟倒退均失效',t=>{
  let now=1
  t.mock.method(Date,'now',()=>now)
  const pending=pendingDraft<string>()
  bindWorkspace('device-A/lin/rev-2')
  const current=workspaceOwner()
  pending.offer('只可读取一次')
  bindWorkspace('device-A/lin/rev-2')
  assert.equal(workspaceOwner(),current)
  assert.equal(pending.take(),'只可读取一次')
  assert.equal(pending.take(),undefined)
  pending.offer('旧设备上的材料')
  bindWorkspace('device-B/lin/rev-2')
  bindWorkspace('device-A/lin/rev-2')
  assert.notEqual(workspaceOwner(),current)
  assert.equal(pending.take(),undefined)
  pending.offer('已清空');pending.clear()
  assert.equal(pending.take(),undefined)
  pending.offer('超时');now+=30001
  assert.equal(pending.take(),undefined)
  pending.offer('回拨');now--
  assert.equal(pending.take(),undefined)
  bindWorkspace('')
})

test('可复用分析 · 独立 PostgreSQL 精确匹配程序、字段和样例，区分数据版本、角色、时间及来源授权',async()=>{
  await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-overview-'))
  Object.assign(process.env,{NEXUS_DATA_DIR:dir.path,NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LIVE_MODEL:'0'})
  const {openCluster,localRoot}=await import('../server/postgres.ts')
  assert.equal(localRoot,dir.path)
  const db=await openCluster()
  const {pool}=db
  try{
    await initSchema(pool)
    await initStudio(pool)
    const s:Context={tenant:randomUUID(),actor:'lin',rev:1}
    const other:Context={...s,tenant:randomUUID()}
    await pool.query("INSERT INTO sessions (id,actor,rev) VALUES($1,'lin',1),($2,'lin',1)",[s.tenant,other.tenant])
    const suggest=(ctx=s)=>owned(pool,ctx,c=>reusableMethods(c,new Date(at)))
    let n=0
    const base={goal:'A01 工时统计',status:'done',mode:'agent',code:'return rows.length',columns:['耗时'],computed:'1'}
    async function insert(version:string,options:{change?:object;owner?:Context;ref?:object;examples?:object[]}={}){
      const who=options.owner??s
      const id=randomUUID(),key=randomUUID()
      const body={...base,id,started:new Date(Date.parse(at)-10000+(++n)).toISOString(),dataVersion:version,...options.change}
      await pool.query('INSERT INTO studio_runs (id,tenant,scope,key,digest,identity,body,ref,examples) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
        [id,who.tenant,'studio-'+who.actor,key,'fixture',who,body,options.ref??null,JSON.stringify(options.examples??[])])
      return body
    }
    await insert('v1');const latestFirst=await insert('v1')
    await insert('v2',{owner:other})
    await insert('v2',{owner:{...s,actor:'legal'}})
    await insert('v2',{ref:{kind:'file',name:'private',version:'v2'}})
    await insert('v2',{ref:{kind:'job',id:randomUUID(),rev:1}})
    await insert('v2',{examples:[{input:'1',expected:'1'}]})
    for(const change of [{started:'2026-09-01T00:00:00.000Z'},{started:'2030-01-01T00:00:00.000Z'},
      {columns:['产量']},{mode:'mcp'},{code:'return 2'},{status:'failed'},{issue:'不完整'},{mode:'skill',skill:'旧工具'},{computed:''}])
      await insert('v2',{change})
    assert.deepEqual(await suggest(),[])
    const trial=await insert('v2')
    assert.deepEqual(await suggest(),[{id:trial.id,title:trial.goal,at:trial.started,versions:2}])
    const previous=(id:string,owner=s)=>owned(pool,owner,c=>previousTrial(c,new Date(at),id))
    const expected={id:latestFirst.id,at:latestFirst.started}
    assert.deepEqual(await previous(trial.id),expected)
    assert.equal(await previous(latestFirst.id),undefined)
    assert.equal(await previous(trial.id,other),undefined)
    assert.deepEqual(await suggest(other),[])
    const skill=randomUUID()
    await pool.query("INSERT INTO studio_skills (id,tenant,scope,body) VALUES ($1,$2,'studio-lin',$3)",
      [skill,s.tenant,{title:'已停用',enabled:false,body:base.code}])
    assert.deepEqual(await suggest(),[])
    assert.deepEqual(await previous(trial.id),expected,'保存或停用不应抹去本人历史记录的前次结果')
    await pool.query('DELETE FROM studio_skills WHERE id=$1',[skill])
    await pool.query('DELETE FROM studio_runs WHERE id=$1',[trial.id])
    assert.deepEqual(await suggest(),[])
    assert.equal(await previous(trial.id),undefined)
    const again=await insert('v3')
    for(const code of ['return 101','return 102','return 103']){
      await insert('v1',{change:{code}})
      await insert('v2',{change:{code}})
    }
    assert.equal((await suggest()).length,3)
    assert.ok(!(await suggest()).some(r=>r.id===again.id))
    assert.deepEqual(await previous(again.id),expected)
  }finally{await db.stop()}
})
