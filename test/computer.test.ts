import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {initSchema,scoped} from '../server/store.ts'
import {localBrowserMode} from '../server/agent/sandbox.ts'
import {WorkFiles} from '../server/agent/files.ts'
import {analyze,execute,formula,recipe} from '../server/agent/terminal.ts'
import {readTable} from '../shared/computer-table.ts'
import type {ComputerState,SavedFile} from '../shared/computer.ts'
const source='产线,单价,数量,合格\n甲,0.1,3,是\n乙,6,5,是\n甲,0.2,3,是\n甲,80,1,否\n'
const program={source:'销售.csv',groupBy:'产线',where:{column:'合格',test:'eq',value:'是'},operation:'sum',expression:'[单价]*[数量]'} as const
const csv='产线,合计（[单价]*[数量]）\n甲,0.9\n乙,30\n'
const virtual={
  list:async()=>[{name:'销售.csv',size:Buffer.byteLength(source)}],
  get:async(name:string)=>Buffer.from(name==='分析.json'?JSON.stringify(program):source)
}
test('工作电脑 · 数据程序只解释受限指令，支持条件、分组、算式与导出',async()=>{
  assert.equal(await analyze(program,virtual),csv)
  assert.equal(await execute('run 分析.json',virtual),csv)
  assert.equal(await execute('calc (17+3)*2',virtual),'40\n')
  assert.equal(await execute('calc -1 + 2 * 3 % 4',virtual),'1\n')
  assert.equal(await execute('cat 销售.csv | grep 甲 | wc -l',virtual),'3\n')
  assert.equal(await execute('cat 销售.csv | cut -d, -f1 | sort | uniq',virtual),'乙\n产线\n甲\n')
  assert.equal(await execute('head -n 1 销售.csv',virtual),'产线,单价,数量,合格\n')
  assert.match(await execute('ls -l',virtual),/销售.csv/)
  assert.equal((await execute('sha256sum 销售.csv',virtual)).trim().length,64)
  assert.equal(await execute('pwd',virtual),'/work\n')
  assert.match(await analyze({source:'销售.csv',groupBy:'产线',operation:'stats',column:'数量'},virtual),/甲,3,7,2.33333333333333,1,3/)
  assert.deepEqual(readTable('\ufeff名称,备注\r\n"a,b","第\n二行""结束"""\r\n'),{headers:['名称','备注'],rows:[['a,b','第\n二行"结束"']]})
  for(const raw of ['a,a\n2,1','a,b\nx','x\n"oops','a,b\n1,2,3'])assert.throws(()=>readTable(raw))
  for(const invalid of ['1/0','Infinity','2 + 3 *','[列]','3 4','process.cwd()','2**30','(1+2']){
    assert.throws(()=>formula(invalid)([]))
  }
  for(const invalid of ['cat ../sales.csv','cat /etc/passwd','cat /work/../x','cat sales.csv > copy','echo $HOME','open https://example.org',
    'curl localhost','rm sales.csv','ls | wc -l | wc -l | wc -l | wc -l','cat x.txt; pwd','run file.js','calc 1/0']){
    await assert.rejects(execute(invalid,virtual))
  }
  assert.throws(()=>recipe({...program,source:'../源.csv'}))
  assert.throws(()=>recipe({...program,custom:'ignored'}))
  await assert.rejects(analyze({...program,expression:'[错误列]'},virtual),/找不到/)
  await assert.rejects(analyze({...program,expression:'[合格]'},virtual),/非数值/)
  await assert.rejects(analyze({...program,where:{column:'数量',test:'gt',value:'9000'}},virtual),/没有符合/)
  const dangerous={...virtual,get:async()=>Buffer.from('产线,值\n=foo,1\n+bar,2\n')}
  assert.equal(await analyze({source:'销售.csv',groupBy:'产线',operation:'sum',column:'值'},dangerous),"产线,合计（值）\n'=foo,1\n'+bar,2\n")
})
test('工作电脑 · 导入、更新、审核重放、接管中断、独立岗位、重开与跨进程恢复',
  {skip:!localBrowserMode,timeout:120_000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'nexus-computer-'))
  process.env.NEXUS_DATA_DIR=dir
  process.env.NEXUS_LIVE_MODEL='0'
  const {openCluster,localRoot}=await import('../server/postgres.ts')
  assert.equal(localRoot,dir)
  let db=await openCluster()
  await initSchema(db.pool)
  const {createApi}=await import('../server/api.ts')
  let app=await createApi(db.pool,0)
  t.after(async()=>{await app.close();await db.stop();await rm(dir,{recursive:true,maxRetries:3})})
  async function issue(){
    const c=(await app.inject({method:'GET',url:'/v1/session'})).cookies[0]
    return {[c.name]:c.value}
  }
  const cookies=await issue(),other=await issue()
  let rev=1
  const one=randomUUID(),two=randomUUID()
  const route=async(path:string,payload?:object,code=200,client=one,jar=cookies,r=rev)=>{
    const res=await app.inject({method:payload?'POST':'GET',url:'/v1/'+path,payload,cookies:jar,
      headers:{'x-workspace-client':client,'x-session-revision':String(r)}})
    assert.equal(res.statusCode,code,res.body)
    return res
  }
  const desk=async(path='state',payload?:object,code=200,client=one)=>(
    await route('workspace/'+path,payload,code,client)).json<ComputerState>()
  const idle=async()=>{
    for(let i=0;i<450;i++){
      const current=await desk()
      assert.notEqual(current.state,'error',current.status)
      if(current.state==='idle')return current
      await delay(75)
    }
    return assert.fail('工作区未恢复空闲')
  }
  const start=async()=>{await desk('start',{});return idle()}
  const stamp=({id,epoch}:ComputerState)=>({id,epoch})
  const control=async(d:ComputerState,op:string,client=one)=>desk('control',{...stamp(d),op},200,client)
  const upload=(d:ComputerState,name:string,text:string,code=200,client=one)=>desk('upload',{
    ...stamp(d),name,base64:Buffer.from(text).toString('base64')},code,client)
  const download=async(d:ComputerState,name:string)=>(
    await route('workspace/file?'+new URLSearchParams({id:d.id,name}))).rawPayload.toString()
  const opened=await start()
  assert.ok(opened.persistent)
  await upload(opened,'销售.csv',source,409)
  const held=await control(opened,'take')
  await upload(held,'销售.csv',source,409,two)
  await upload(held,'../坏.csv',source,422)
  await upload(held,'秘密.txt','密码=hello',422)
  const saved=await upload(held,'销售.csv',source)
  await upload(saved,'销售.CSV',source,409)
  const version=(saved.files[0] as SavedFile).version
  assert.ok(version)
  await desk('edit',{...stamp(saved),op:'delete',name:'销售.csv',version,confirmed:false},400)
  await desk('command',{...stamp(saved),command:'ls && pwd'},422)
  const edited=await desk('edit',{...stamp(saved),op:'update',name:'销售.csv',version,confirmed:true,text:source+'\n'})
  await desk('edit',{...stamp(saved),op:'update',name:'销售.csv',version,confirmed:true,text:'旧请求'},409)
  assert.equal(await download(edited,'销售.csv'),source+'\n')
  const withProgram=await upload(held,'分析.json',JSON.stringify(program))
  const ran=await desk('command',{...stamp(held),command:'run 分析.json'})
  assert.match(ran.terminal,/甲,0.9/)
  const running=await control(withProgram,'release')
  await desk('work',{...stamp(held),program},409)
  await desk('work',{...stamp(running),program:{...program,source:'/etc/passwd'}},422)
  await desk('work',{...stamp(running),program,output:'中断.csv'})
  const taken=await control(running,'take',two)
  await control(taken,'release',two)
  const returned=await idle()
  assert.ok(!returned.files.some(f=>f.name==='中断.csv'))
  await desk('work',{...stamp(returned),program,output:'计算.csv'})
  const computed=await idle()
  assert.equal(await download(computed,'计算.csv'),csv)
  await desk('work',{...stamp(computed),goal:'按产线分组汇总 销售.csv 的数量，保存为 合计.csv'})
  const completed=await idle()
  assert.equal(await download(completed,'合计.csv'),'产线,合计（数量）\n甲,7\n乙,5\n')
  const thread=(await route('chat')).json()
  const response=await route('chat/send',{id:thread.id,rev:thread.rev,source:'auto',text:'按产线统计 销售.csv 的数量，保存为 对话.csv',
    computer:{client:one,id:completed.id}})
  assert.match(response.body,/已写入并读回 对话.csv/)
  assert.match(await download(await idle(),'对话.csv'),/甲,3,7/)
  await route('workspace/file?'+new URLSearchParams({id:completed.id,name:'计算.csv'}),undefined,404,one,other,1)
  await control(completed,'close')
  const reopened=await start()
  assert.notEqual(reopened.id,completed.id)
  assert.equal(await download(reopened,'计算.csv'),csv)
  assert.equal(reopened.terminal,'')
  assert.ok(reopened.steps.some(e=>e.title.includes('已恢复本岗位')))
  const tenant=(await db.pool.query("SELECT id FROM sessions WHERE id IN (SELECT tenant FROM work_files)")).rows[0].id
  const f=new WorkFiles(db.pool,{tenant,actor:'director',rev})
  const stop=AbortSignal.abort()
  await assert.rejects(f.put('停止.csv',Buffer.from(csv),stop))
  const attempts=await Promise.allSettled([f.put('并发.txt',Buffer.from('甲')),f.put('并发.txt',Buffer.from('乙'))])
  assert.equal(attempts.filter(r=>r.status==='fulfilled').length,1)
  await scoped(db.pool,{tenant,actor:'director',rev},'computer-finance',async c=>{
    assert.equal((await c.query('SELECT * FROM work_files')).rowCount,0)
  })
  rev=(await route('demo/actor',{actor:'finance'})).json().rev
  await assert.rejects(f.get('销售.csv'),{statusCode:409})
  await route('workspace/state',undefined,409,one,cookies,1)
  const finance=await start()
  assert.deepEqual(finance.files,[])
  await route('workspace/file?'+new URLSearchParams({id:finance.id,name:'计算.csv'}),undefined,404)
  rev=(await route('demo/actor',{actor:'director'})).json().rev
  await app.close()
  await db.stop()
  db=await openCluster()
  app=await createApi(db.pool,0)
  const restarted=await start()
  assert.equal(await download(restarted,'计算.csv'),csv)
  assert.equal(restarted.terminal,'')
  const human=await control(restarted,'take')
  const old=(human.files as SavedFile[]).find(f=>f.name==='销售.csv')!
  await desk('edit',{...stamp(human),op:'delete',name:old.name,version:old.version,confirmed:true})
  await route('workspace/file?'+new URLSearchParams({id:human.id,name:old.name}),undefined,404)
})
