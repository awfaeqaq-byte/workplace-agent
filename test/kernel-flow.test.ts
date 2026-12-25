import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {join} from 'node:path'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {setTimeout as sleep} from 'node:timers/promises'
import {initSchema} from '../server/store.ts'
import {launchPeer} from './studio-servers.mjs'
import type {Intent,StudioState,ToolSpec,Run} from '../shared/kernel.ts'
import {parseStudio} from '../server/kernel/requests.ts'
import {catalog,validateCatalog} from '../server/kernel/catalog.ts'
import {runAgent} from '../server/kernel/agent.ts'
import {reportInput} from '../server/kernel/store.ts'
import type {LiveJob} from '../shared/live.ts'
import {reviewText} from '../server/kernel/guard.ts'
import {recipe} from '../server/kernel/recipe.ts'
import {sourceData} from '../server/kernel/sandbox.ts'

const simple:Intent={goal:'按工序汇总耗时',mode:'agent',model:'rules',source:{kind:'note',text:'工序,耗时\nA,3\nB,2\nA,5'}}
const cmd=(input:Intent)=>({op:'create' as const,key:randomUUID(),input})
test('执行中心 · 授权与输入不能相互替代，阻止模型自增权限和无效引用',async()=>{
  assert.deepEqual(parseStudio(cmd(simple)).op,'create')
  for(const patch of [{source:{kind:'note',text:'password=test'}},{model:'lab'},{code:'return 0'},
    {model:'local',public:{query:'',urls:['http://127.0.0.1:4567'],confirmed:true}},
    {model:'local',external:{confirmed:true,profile:'0'.repeat(64)}},{source:{kind:'note',text:''}},
    {mode:'mcp'},{mode:'skill'},{mode:'custom'},{mode:'summarize'},{skill:{id:randomUUID(),rev:1}},
    {public:{query:'',urls:[],confirmed:false}},{examples:[{input:'1',expected:'error'}]}]){
    assert.throws(()=>parseStudio(cmd({...simple,...patch} as Intent)))
  }
  const team='team-'+randomUUID()
  const svc={id:'example',title:'outer',tenant:team,endpoint:'https://example.org/mcp',actors:['lin'],tools:['search']}
  assert.equal(validateCatalog({mcp:[svc]},'lin').mcp.length,0)
  assert.equal(validateCatalog({mcp:[svc]},'lin',team).mcp.length,1)
  assert.equal(validateCatalog({mcp:[svc]},'lin','team-'+randomUUID()).mcp.length,0)
  assert.equal(validateCatalog({mcp:[{...svc,tenant:undefined}]},'lin').mcp.length,0)
  assert.equal(reviewText('找到 20 件 [D]','现有 20 件',''),'')
  for(const bad of ['已提交 [D]','找到 21 件 [D]','找到 20 件 [C]','找到 20 件'])
    assert.ok(reviewText(bad,'现有 20 件',''))
  const material={title:'工序',value:'工序,耗时\nA,10\nB,30',version:'1'}
  const data=sourceData(material.value)
  assert.equal(recipe('按工序统计耗时的平均值',data)?.columns.join(','),'工序,耗时')
  assert.ok(!recipe('按工序统计耗时平均值并排序',data))
  const seen:string[]=[]
  let tries=0
  const r=await runAgent({input:{...simple,model:'local',mode:'author',goal:'求耗时中位数',examples:[{input:'工序,耗时\nF,42\nB,22\nC,20',expected:'22'}]},
    signal:AbortSignal.timeout(10000),material,step:async e=>{seen.push(e.tool)},ask:async()=>++tries===1?'return 0':'const a=rows.map(r=>Number(r["耗时"])).sort((a,b)=>a-b); const n=a.length>>1; return a.length%2?a[n]:(a[n-1]+a[n])/2'})
  assert.equal(r.computed,'20');assert.equal(tries,2);assert.ok(seen.includes('repair'))
  const fallback=await runAgent({input:{...simple,model:'local',mode:'summarize'},
    material,step:async()=>{},signal:AbortSignal.timeout(2000),ask:async()=> '已发送通知，预计 8 日完成 [C]'})
  assert.match(fallback.answer!,/未通过核对/)
  assert.doesNotMatch(fallback.answer!,/已发送通知/)
})
test('执行中心 · 服务重启、租约、MCP 过期/撤权/幂等/未知状态与持久程序', {timeout:100000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'nexus-kernel-'))
  const peer=await launchPeer()
  process.env.NEXUS_DATA_DIR=dir
  process.env.NEXUS_LIVE_MODEL='0'
  process.env.NEXUS_DISABLE_LOCAL_MODEL='1'
  process.env.NEXUS_INTEGRATIONS=peer.path
  const {openCluster}=await import('../server/postgres.ts')
  const {createApi}=await import('../server/api.ts')
  const db=await openCluster()
  await initSchema(db.pool)
  let app=await createApi(db.pool,0)
  t.after(async()=>{await app.close();await db.stop();await peer.close();await rm(dir,{recursive:true,maxRetries:3})})
  async function login(){
    const {cookies:[c]}=await app.inject({method:'GET',url:'/v1/session'})
    return {[c.name]:c.value}
  }
  const own=await login(),other=await login()
  const call=async(payload?:object,status=200,cookies=own,rev='1')=>{
    const r=await app.inject({method:payload?'POST':'GET',url:'/v1/studio',cookies,payload,headers:{'x-session-revision':rev}})
    assert.equal(r.statusCode,status,r.body)
    return r.json()
  }
  const state=async():Promise<StudioState>=>call()
  const wait=async(id:string,status:Run['status'])=>{
    let run:Run|undefined
    for(let i=0;i<120;i++){
      run=(await state()).runs.find(r=>r.id===id)
      if(run?.status===status)return run
      await sleep(50)
    }
    throw Error(JSON.stringify(run))
  }
  assert.equal((await catalog('director')).models.length,1)
  const first=cmd(simple)
  const {id}=await call(first)
  assert.equal((await call(first)).id,id)
  await call({...first,input:{...simple,goal:'另一个目标'}},409)
  const done=await wait(id,'done')
  assert.deepEqual(JSON.parse(done.computed!),[{组:'A',合计:8,记录数:2},{组:'B',合计:2,记录数:1}])
  await call({op:'save',id,rev:done.rev,title:'汇总工序',description:'只运行已检查的列'})
  const saved=await state()
  assert.equal(saved.skills.length,1)
  assert.equal((await call(undefined,200,other)).skills.length,0)
  const item=saved.runs[0]
  await call({op:'export',id,rev:item.rev},404,other)
  // A failed save at the very last step must not leave an untracked file.
  await db.pool.query("ALTER TABLE studio_runs ADD CONSTRAINT gate_tmp CHECK (NOT (body ? 'artifact'))")
  await call({op:'export',id,rev:item.rev},500)
  assert.equal((await state()).files.length,0)
  await db.pool.query('ALTER TABLE studio_runs DROP CONSTRAINT gate_tmp')
  await call({op:'export',id,rev:item.rev})
  assert.ok((await state()).files.find(f=>f.name.endsWith('.md')))
  await call({op:'export',id,rev:item.rev},409)
  assert.equal((await state()).files.length,1)
  const {tools}=await call({op:'inspect',service:'warehouse'}) as {tools:ToolSpec[]}
  function remote(){
    return cmd({mode:'mcp',model:'rules',goal:'核实库存',source:{kind:'note',text:''},remote:{
      service:'warehouse',tool:'inventory',schema:tools[0].fingerprint,arguments:'{"sku":"XX-10"}'}})
  }
  const apiView=async(url:string,expected=200,cookies=own)=>{
    const response=await app.inject({url:'/v1/studio?'+url,cookies,headers:{'x-session-revision':'1'}})
    assert.equal(response.statusCode,expected,response.body)
    return response.json() as StudioState
  }
  const summary=await apiView('view=list')
  assert.equal(summary.runs[0].summaryOnly,true)
  assert.equal(summary.runs[0].computed,undefined)
  assert.equal(summary.skills[0].body,'')
  assert.deepEqual(summary.runs[0].trace,[])
  assert.equal((await apiView('view=list&run='+id+'&tools=1')).skills[0].body,done.code)
  assert.equal((await apiView('view=list&run='+id)).runs[0].computed,done.computed)
  await apiView('view=list&run=abc',400)
  assert.deepEqual((await apiView('view=list&run='+id,200,other)).runs,[])
  const a=await call(remote())
  const preview=await wait(a.id,'approval')
  assert.ok(!JSON.stringify(await apiView('view=list')).includes('XX-10'))
  assert.ok(JSON.stringify(await apiView('view=list&run='+a.id)).includes('XX-10'))
  assert.equal(peer.calls.length,0)
  await app.close()
  app=await createApi(db.pool,0)
  const approve={op:'approve',id:a.id,rev:preview.rev}
  await call(approve,404,other)
  await call(approve,409,own,'3')
  await call(approve)
  await call(approve,409)
  assert.equal(JSON.parse((await wait(a.id,'done')).computed!).data.available,37)
  assert.equal(peer.calls.length,1)
  peer.setMode('lost')
  const {id:lost}=await call(remote())
  await call({op:'approve',id:lost,rev:1})
  assert.match((await wait(lost,'unknown')).issue!,/不会自动重发/)
  assert.equal(peer.calls.length,2)
  const {id:cancel}=await call(remote())
  await call({op:'cancel',id:cancel,rev:1})
  await call({op:'approve',id:cancel,rev:1},409)
  const {id:changed}=await call(remote())
  peer.change()
  await call({op:'approve',id:changed,rev:1})
  await wait(changed,'failed')
  assert.equal(peer.calls.length,2)
  await app.close()
  // Recovery with a stale lease takes two different paths. Pure local work
  // can resume. An attempted request must never be replayed after a crash.
  await db.pool.query("UPDATE studio_runs SET due=now()-interval '1 second',lease=$1,body=body || '{\"status\":\"running\"}'::jsonb, input=$2 WHERE id=$3",[randomUUID(),simple,id])
  await db.pool.query("UPDATE studio_runs SET due=now()-interval '1 second',lease=$1,body=body || '{\"status\":\"running\"}'::jsonb WHERE id=$2",[randomUUID(),lost])
  app=await createApi(db.pool,0)
  const recovered=await wait(id,'done')
  assert.ok(recovered.trace.some(x=>x.tool==='recover'))
  const pending=await wait(lost,'unknown')
  const count=async(cookies=own)=>(await app.inject({url:'/v1/studio/count',cookies,headers:{'x-session-revision':'1'}})).json()
  assert.deepEqual(await count(),{count:1})
  assert.deepEqual(await count(other),{count:0})
  const manual={op:'verify',id:lost,rev:pending.rev,outcome:'recorded',evidence:'仓库人工查单 WH-812'}
  await call({...manual,evidence:''},422)
  await call({...manual,outcome:'done'},422)
  await call(manual,404,other)
  await call({...manual,op:'delete',outcome:undefined,evidence:undefined},409)
  await call(manual)
  await call(manual,409)
  const verified=await wait(lost,'reviewed')
  assert.equal(verified.verification?.evidence,manual.evidence)
  assert.equal(verified.verification?.outcome,'recorded')
  assert.equal(verified.issue,undefined)
  assert.equal(verified.computed,undefined)
  assert.ok(verified.trace.some(e=>e.tool==='manual'))
  await call({op:'approve',id:lost,rev:verified.rev},409)
  assert.deepEqual(await count(),{count:0})
  assert.equal(peer.calls.length,2)
  const sk=(await state()).skills[0]
  await call({op:'deleteSkill',id:sk.id,rev:sk.rev},409)
  await call({op:'toggle',id:sk.id,rev:sk.rev,enabled:false})
  await call(cmd({...simple,mode:'skill',skill:{id:sk.id,rev:sk.rev}}),409)
  await call({op:'deleteSkill',id:sk.id,rev:sk.rev+1})
  assert.equal((await state()).skills.length,0)
})

test('跨模块引用 · 询盘、政策、投标只提供汇总，拒绝降级读取私有原文',()=>{
  const hidden='客户苏菲，内部制度号 B-117，私有投标凭据'
  const toJob=(kind:string,result:object)=>({[kind]:{receipt:hidden},runs:[{...result,summary:hidden,findings:[hidden],warnings:[hidden]}]}) as unknown as LiveJob
  const period={total:13,count:9,clients:8,sample:hidden}
  const crm=reportInput(toJob('crm',{discovery:{crm:{current:period,previous:period,projects:[hidden]}}}))
  assert.equal(JSON.parse(crm)[0].确认询盘,13)
  const policy=reportInput(toJob('policy',{policy:{stage:'draft',clauses:[{state:'similar',source:hidden}]}}))
  assert.equal(JSON.parse(policy).find((v:{核查情况:string})=>v.核查情况==='文字相近').条数,1)
  const bid=reportInput(toJob('bid',{bid:{state:'candidate',matched:2,checked:20,records:[hidden],draft:hidden}}))
  assert.deepEqual(JSON.parse(bid),[{阶段:'候选公示',读取条数:20,匹配条数:2}])
  for(const text of [crm,policy,bid])assert.equal(text.includes(hidden),false)
  for(const kind of ['crm','policy','bid'])assert.throws(()=>reportInput(toJob(kind,{})))
})
