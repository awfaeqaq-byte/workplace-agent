import test,{type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempDisposable} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {initSchema,type Context} from '../server/store.ts'
import {initWorkFiles,WorkFiles} from '../server/agent/files.ts'
import {initLiveStore} from '../server/live/store.ts'
import {change,enqueue,initStudio,owned,readStudio} from '../server/kernel/store.ts'
import {claimOne,executeClaim} from '../server/kernel/runtime.ts'
import {checkNextWatch,manageWatch} from '../server/kernel/watches.ts'
import {catalog,requireService} from '../server/kernel/catalog.ts'
import {listRemote} from '../server/kernel/mcp.ts'
import {launchPeer} from './studio-servers.mjs'

const material='货号,金额\nA,3\nB,8'
const create=()=>({op:'create' as const,key:randomUUID(),input:{
  goal:'合计金额',mode:'agent' as const,model:'rules',source:{kind:'note' as const,text:material}
}})
const retired={statusCode:409,message:/已清理/}

test('执行中心 · 清理委托和自动复算后，旧请求无法重新获得执行权限',{timeout:60000},async t=>{
  await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-studio-replay-'))
  for(const key of Object.keys(process.env))if(key.startsWith('NEXUS_'))delete process.env[key]
  process.env.NEXUS_DATA_DIR=dir.path
  process.env.NEXUS_DISABLE_LOCAL_MODEL='1'
  process.env.NEXUS_LIVE_MODEL='0'
  const {openCluster,localRoot}=await import('../server/postgres.ts')
  assert.equal(localRoot,dir.path)
  let db=await openCluster()
  const signal=AbortSignal.timeout(55000)
  const setup=async()=>{
    await initSchema(db.pool)
    await initWorkFiles(db.pool)
    await initLiveStore(db.pool)
    await initStudio(db.pool)
  }
  const login=async(child:TestContext):Promise<Context>=>{
    const s:Context={tenant:randomUUID(),actor:'lin',rev:1}
    await db.pool.query('INSERT INTO sessions(id,actor) VALUES($1,$2)',[s.tenant,s.actor])
    child.after(async()=>{await db.pool.query('DELETE FROM sessions WHERE id=$1',[s.tenant])})
    return s
  }
  const finish=async(s:Context,id:string)=>{
    const job=await claimOne(db.pool)
    assert.equal(job?.id,id)
    assert.ok(job)
    await executeClaim(db.pool,job,signal)
    const run=(await readStudio(db.pool,s)).runs.find(r=>r.id===id)
    assert.equal(run?.status,'done',run?.issue)
    return run
  }
  try{
    await setup()
    await t.test('停止、删除和重启后拒绝重投，同一岗位仍能明确发起新委托',async child=>{
      const s=await login(child)
      const cmd=create()
      const ids=await Promise.all(Array.from({length:6},()=>enqueue(db.pool,s,cmd)))
      const id=ids[0]
      assert.equal(new Set(ids).size,1)
      await change(db.pool,s,{op:'cancel',id,rev:1})
      assert.equal(await enqueue(db.pool,s,cmd),id)
      await change(db.pool,s,{op:'delete',id,rev:2})
      await db.stop()
      db=await openCluster()
      await setup()
      await assert.rejects(enqueue(db.pool,s,cmd),retired)
      await assert.rejects(enqueue(db.pool,s,{...cmd,input:{...cmd.input,goal:'另一项业务'}}),retired)
      assert.equal(await claimOne(db.pool),undefined)
      assert.deepEqual((await readStudio(db.pool,s)).runs,[])
      const fresh=await enqueue(db.pool,s,create())
      assert.notEqual(fresh,id)
      assert.equal(JSON.parse((await finish(s,fresh)).computed!)[0].合计,11)
    })
    await t.test('已停止并清理的复算不会因迟到的旧授权再次读取同名原文件',async child=>{
      const s=await login(child)
      const cmd=create()
      const id=await enqueue(db.pool,s,cmd)
      const done=await finish(s,id)
      await change(db.pool,s,{op:'save',id,rev:done.rev,title:'合计金额',description:''})
      const skill=(await readStudio(db.pool,s)).skills[0]
      const [file]=await new WorkFiles(db.pool,s).put('货单.csv',Buffer.from(material))
      const track={op:'track',key:cmd.key,name:file.name,version:file.version,skill:skill.id,skillRev:skill.rev,
        interval:60,confirmed:true}
      const saved=await manageWatch(db.pool,s,track)
      assert.deepEqual(await manageWatch(db.pool,s,track),saved)
      assert.deepEqual(await manageWatch(db.pool,s,{...track,key:track.key.toUpperCase()}),saved)
      await assert.rejects(manageWatch(db.pool,s,{...track,key:track.key.toUpperCase(),interval:61}),{statusCode:409,message:/相同操作号/})
      assert.equal(await checkNextWatch(db.pool,signal),true)
      const read=async()=>(await readStudio(db.pool,s)).watches[0]
      const first=await read()
      assert.equal(first.checked,1)
      await manageWatch(db.pool,s,{op:'stopWatch',id:saved.id,rev:first.rev})
      await manageWatch(db.pool,s,{op:'forgetWatch',id:saved.id,rev:(await read()).rev})
      await assert.rejects(manageWatch(db.pool,s,track),retired)
      await assert.rejects(manageWatch(db.pool,s,{...track,key:track.key.toUpperCase()}),retired)
      assert.equal(await checkNextWatch(db.pool,signal),false)
      assert.equal(await read(),undefined)
      assert.equal(await enqueue(db.pool,s,cmd),id)
      const key=randomUUID().toUpperCase()
      const fresh=await manageWatch(db.pool,s,{...track,key})
      assert.notEqual(fresh.id,saved.id)
      await db.pool.query("DELETE FROM studio_request_keys WHERE request=$1 AND kind='track'",[key])
      await initStudio(db.pool)
      assert.deepEqual(await manageWatch(db.pool,s,{...track,key:key.toLowerCase()}),fresh)
      assert.equal(await checkNextWatch(db.pool,signal),true)
      assert.equal((await read()).checked,1)
    })
    await t.test('同一工具编号的大小写变化不能重复授权，早期混合写法也能停用并清除结果',async child=>{
      const s=await login(child)
      const id=await enqueue(db.pool,s,create())
      const done=await finish(s,id)
      await change(db.pool,s,{op:'save',id,rev:done.rev,title:'按货号合计',description:''})
      const [skill]=(await readStudio(db.pool,s)).skills
      const [file]=await new WorkFiles(db.pool,s).put('金额.csv',Buffer.from(material))
      const input={op:'track',key:randomUUID(),name:file.name,version:file.version,skill:skill.id,skillRev:skill.rev,
        interval:60,confirmed:true}
      const upper=skill.id.toUpperCase()
      const result=await manageWatch(db.pool,s,input)
      await assert.rejects(manageWatch(db.pool,s,{...input,key:randomUUID(),skill:upper}),{statusCode:409,message:/已在跟踪/})
      assert.deepEqual(await manageWatch(db.pool,s,{...input,skill:upper}),result)
      await assert.rejects(manageWatch(db.pool,s,{...input,skill:randomUUID()}),{statusCode:409,message:/相同操作号/})
      assert.equal(await checkNextWatch(db.pool,signal),true)
      const read=async()=>(await readStudio(db.pool,s)).watches
      assert.equal((await read()).length,1)
      // Restore the exact spelling and digest used by pre-normalization clients.
      const {hash}=await import('../server/kernel/catalog.ts')
      await db.pool.query("UPDATE studio_watches SET body=jsonb_set(body,'{skill}',to_jsonb($2::text)),digest=$3 WHERE id=$1",
        [result.id,upper,hash({...input,skill:upper})])
      assert.deepEqual(await manageWatch(db.pool,s,input),result)
      await assert.rejects(manageWatch(db.pool,s,{...input,key:randomUUID()}),{statusCode:409,message:/已在跟踪/})
      assert.ok((await read())[0].output)
      await change(db.pool,s,{op:'toggle',id:skill.id,rev:skill.rev,enabled:false})
      const [stopped]=await read()
      assert.equal(stopped.status,'stopped')
      assert.equal(stopped.output,undefined)
      assert.equal(stopped.next,undefined)
      assert.equal(await checkNextWatch(db.pool,signal),false)
    })
    await t.test('另一会话或另一岗位可独立使用相同操作号，旧岗位的登记只保留键且不能篡改',async child=>{
      const s=await login(child),other=await login(child)
      const cmd=create()
      const id=await enqueue(db.pool,s,cmd)
      await change(db.pool,s,{op:'cancel',id,rev:1})
      await change(db.pool,s,{op:'delete',id,rev:2})
      const keys=async(owner:Context)=>owned(db.pool,owner,async c=>(await c.query('SELECT * FROM studio_request_keys')).rows)
      assert.deepEqual(await keys(s),[{tenant:s.tenant,scope:'studio-lin',kind:'create',request:cmd.key}])
      assert.deepEqual(await keys(other),[])
      await assert.rejects(owned(db.pool,s,c=>c.query('DELETE FROM studio_request_keys')),{code:'42501'})
      await assert.rejects(owned(db.pool,s,c=>c.query("UPDATE studio_request_keys SET kind='track'")),{code:'42501'})
      await assert.rejects(owned(db.pool,s,c=>c.query(
        "INSERT INTO studio_request_keys (tenant,scope,kind,request) VALUES ($1,'studio-lin','create',$2)",[other.tenant,cmd.key])),{code:'42501'})
      assert.notEqual(await enqueue(db.pool,other,cmd),id)
      const buyer:Context={...s,actor:'buyer',rev:2}
      await db.pool.query('UPDATE sessions SET actor=$1,rev=$2 WHERE id=$3',[buyer.actor,buyer.rev,s.tenant])
      assert.deepEqual(await keys(buyer),[])
      assert.notEqual(await enqueue(db.pool,buyer,cmd),id)
      await db.pool.query("UPDATE sessions SET actor='lin',rev=3 WHERE id=$1",[s.tenant])
      await assert.rejects(enqueue(db.pool,{...s,rev:3},cmd),retired)
      await db.pool.query('DELETE FROM sessions WHERE id=$1',[s.tenant])
      assert.equal((await db.pool.query('SELECT 1 FROM studio_request_keys WHERE tenant=$1',[s.tenant])).rowCount,0)
    })
    await t.test('新建写入失败可安全重试，升级时为旧记录补齐操作号，删除和重投并发不会生成新运行',async child=>{
      const s=await login(child)
      const cmd=create()
      await db.pool.query('ALTER TABLE studio_runs ADD CONSTRAINT test_block_run CHECK(false) NOT VALID')
      try{await assert.rejects(enqueue(db.pool,s,cmd),{code:'23514'})}
      finally{await db.pool.query('ALTER TABLE studio_runs DROP CONSTRAINT test_block_run')}
      const id=await enqueue(db.pool,s,cmd)
      await change(db.pool,s,{op:'cancel',id,rev:1})
      // Simulate a database created before request keys existed.
      await db.pool.query('DROP TABLE studio_request_keys')
      await initStudio(db.pool)
      await initStudio(db.pool)
      assert.equal(await enqueue(db.pool,s,cmd),id)
      const [removed,...replays]=await Promise.allSettled([
        change(db.pool,s,{op:'delete',id,rev:2}),...Array.from({length:8},()=>enqueue(db.pool,s,cmd))
      ])
      assert.equal(removed.status,'fulfilled')
      for(const r of replays){
        if(r.status==='fulfilled')assert.equal(r.value,id)
        else assert.match(r.reason.message,/已清理/)
      }
      await assert.rejects(enqueue(db.pool,s,cmd),retired)
      assert.deepEqual((await readStudio(db.pool,s)).runs,[])
      assert.equal(await claimOne(db.pool),undefined)
    })
    await t.test('已核对的 MCP 记录清理后，旧操作号连目录查询也不会重新发出',async child=>{
      const peer=await launchPeer()
      process.env.NEXUS_INTEGRATIONS=peer.path
      try{
        const s=await login(child)
        const [tool]=await listRemote(requireService(await catalog(s.actor),'warehouse'),signal)
        const cmd={op:'create' as const,key:randomUUID(),input:{
          mode:'mcp' as const,model:'rules',goal:'核实库存',source:{kind:'note' as const,text:''},
          remote:{service:'warehouse',tool:'inventory',schema:tool.fingerprint,arguments:'{"sku":"AX-3"}'}
        }}
        const id=await enqueue(db.pool,s,cmd)
        await change(db.pool,s,{op:'approve',id,rev:1})
        const done=await finish(s,id)
        assert.equal(peer.calls.length,1)
        await change(db.pool,s,{op:'delete',id,rev:done.rev})
        const methods=peer.methods.length
        await assert.rejects(enqueue(db.pool,s,cmd),retired)
        assert.equal(peer.methods.length,methods)
        assert.equal(peer.calls.length,1)
        assert.deepEqual((await readStudio(db.pool,s)).runs,[])
      }finally{delete process.env.NEXUS_INTEGRATIONS;await peer.close()}
    })
  }finally{await db.stop()}
})
