import assert from 'node:assert/strict'
import {fork} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {mkdtempDisposable} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {setTimeout as wait} from 'node:timers/promises'
import fastify from 'fastify'
import pg from 'pg'
import {initSchema,type Context} from '../server/store.ts'

// Only the disposable API process exits abruptly. Its database and data
// directory belong to the parent test and survive until that test cleans up.
if(process.argv[2]==='--fixture-owner'){
  assert.ok(process.connected&&process.send)
  process.once('disconnect',()=>process.exit(72))
  const [config]=await once(process,'message')
  const {connection,localRoot}=await import('../server/postgres.ts')
  const {registerDesktop}=await import('../server/desktop/http.ts')
  assert.equal(config.dir,localRoot)
  const pool=new pg.Pool(await connection())
  const app=fastify()
  const paired=(req:{headers:Record<string,unknown>})=>req.headers['x-workspace-scope']===config.scope
  registerDesktop(app,pool,async()=>config.session,paired,'fixture')
  const origin=await app.listen({host:'127.0.0.1',port:0})
  process.once('message',async action=>{
    if(action==='crash')process.exit(71)
    await app.close()
    await pool.end()
    process.exit(0)
  })
  process.send(origin)
}else test('云电脑 · 执行服务异常退出后，重启只返回中断回执，旧操作与取消均不能影响新任务',
  {skip:process.platform!=='darwin',timeout:30000},async()=>{
    await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-desk-crash-'))
    for(const k of Object.keys(process.env))if(k.startsWith('NEXUS_'))delete process.env[k]
    process.env.NEXUS_DATA_DIR=dir.path
    const {openCluster,localRoot}=await import('../server/postgres.ts')
    assert.equal(localRoot,dir.path)
    const db=await openCluster()
    const session:Context={tenant:randomUUID(),actor:'director',rev:1}
    const scope=randomUUID()
    async function owner(){
      const child=fork(new URL(import.meta.url),['--fixture-owner'],{
        execArgv:[],env:{NEXUS_DATA_DIR:dir.path,NEXUS_CODEX_CHAT:'1',NEXUS_CODEX_BIN:join(dir.path,'disabled')},
        stdio:['ignore','ignore','inherit','ipc']
      })
      const closed=once(child,'close')
      const ready=once(child,'message',{signal:AbortSignal.timeout(8000)})
      child.send({dir:dir.path,session,scope})
      const [origin]=await ready.catch(error=>{child.kill();throw error})
      assert.match(origin,/^http:\/\/127\.0\.0\.1:\d+$/)
      const post=async(body:object,status=200)=>{
        const res=await fetch(origin+'/v1/chat/desktop',{method:'POST',body:JSON.stringify(body),
          headers:{origin,'content-type':'application/json','sec-fetch-site':'same-origin',
            'x-session-revision':'1','x-workspace-scope':scope},signal:AbortSignal.timeout(5000)})
        assert.equal(res.status,status)
        return res.json()
      }
      const until=async(ready:(state:Awaited<ReturnType<typeof post>>)=>boolean)=>{
        for(let n=0;n<100;n++){
          const state=await post({op:'state'})
          if(ready(state))return state
          await wait(25)
        }
        assert.fail('未取得命令状态')
      }
      const close=async(crash=false)=>{
        if(child.connected)child.send(crash?'crash':'shutdown')
        assert.deepEqual(await closed,[crash?71:0,null])
      }
      return {post,until,close}
    }
    try{
      await initSchema(db.pool)
      await db.pool.query('INSERT INTO sessions(id,actor) VALUES ($1,$2)',[session.tenant,session.actor])
      const id=randomUUID()
      const command='(sleep 2; printf old >> handoff.txt) >/dev/null 2>&1 & echo ready; wait'
      const first=await owner()
      try{
        const {ticket}=await first.post({op:'state'})
        await first.post({op:'run',operationId:id,ticket,confirmed:true,command})
        const active=await first.until(s=>s.job?.output.includes('ready'))
        assert.equal(active.task.state,'running')
        assert.equal(active.task.step,'executing')
      }finally{await first.close(true)}
      const next=await owner()
      try{
        const {ticket,job,task}=await next.post({op:'state'})
        assert.equal(job,null)
        assert.equal(task.id,id)
        assert.equal(task.state,'interrupted')
        assert.equal(task.step,'executing')
        const replay={op:'run',operationId:id,ticket,confirmed:true,command}
        assert.deepEqual(await next.post(replay),{replayed:true,task})
        await next.post({...replay,command:'printf other'},409)
        const fresh=randomUUID()
        await next.post({...replay,operationId:fresh,command:'printf current > handoff.txt; sleep 0.3'})
        await next.post({op:'cancel',id},409)
        const done=await next.until(s=>s.task?.id===fresh&&s.task.state==='done')
        assert.equal(done.job.code,0)
        await wait(2100)
        const file=await next.post({op:'file',path:'handoff.txt'})
        assert.equal(Buffer.from(file.base64,'base64').toString(),'current')
        const history=await next.post({op:'tasks'})
        assert.deepEqual(history.tasks,[done.task,task])
        assert.doesNotMatch(JSON.stringify(history),/handoff|printf|ready|current/)
      }finally{await next.close()}
    }finally{await db.stop()}
  })
