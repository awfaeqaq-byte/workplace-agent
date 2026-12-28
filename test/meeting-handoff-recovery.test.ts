import assert from 'node:assert/strict'
import {fork} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {mkdtempDisposable} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {basename,join} from 'node:path'
import {test} from 'node:test'
import {setTimeout as wait} from 'node:timers/promises'
import type {LiveState} from '../shared/live.ts'
import {dayAt,type RoomView} from '../shared/meeting-room.ts'
import {identify,meetingDraft} from '../shared/meeting-desk.ts'
import {localMinutes,minutesMarkdown} from '../shared/meeting-minutes.ts'

const original='许宁：我明天下午三点前核对合同。'
const correction='许宁：更正，合同改到后天下午四点。'
const withdraw='许宁：取消合同核查。'

async function until(check:()=>Promise<boolean>){
  const limit=Date.now()+4000
  while(Date.now()<limit){
    if(await check())return
    await wait(10)
  }
  assert.fail('没有进入预定的会议处理阶段')
}

if(process.argv[2]==='interrupted-reply'){
  // A real HTTP server in a separate process. Stop between the durable
  // registration and the first byte of the receipt, leaving PostgreSQL up.
  assert.ok(process.connected&&process.send)
  process.once('disconnect',()=>process.exit(1))
  const {connection,localRoot}=await import('../server/postgres.ts')
  assert.match(basename(localRoot),/^nexus-meeting-replay-[a-z0-9]{6}$/i)
  const {Pool}=await import('pg')
  const {createApi}=await import('../server/api.ts')
  const api=await createApi(new Pool(await connection()),0)
  api.addHook('onSend',async(req,reply,body)=>{
    if(req.url==='/v1/live'&&req.method==='POST'){
      process.send!({pending:reply.statusCode})
      return new Promise<never>(()=>{})
    }
    return body
  })
  process.send({address:await api.listen({host:'127.0.0.1',port:0})})
}else test('会议管家 · 更正、撤回和重投在同一场会议中只影响本次核查',{timeout:60000},async t=>{
  await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-meeting-replay-'))
  for(const k of Object.keys(process.env))if(k.startsWith('NEXUS_')&&k!=='NEXUS_UI_DIR')delete process.env[k]
  Object.assign(process.env,{NEXUS_DATA_DIR:dir.path,NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LIVE_MODEL:'0'})
  const {openCluster,localRoot}=await import('../server/postgres.ts')
  const {initSchema}=await import('../server/store.ts')
  const {createApi}=await import('../server/api.ts')
  assert.equal(localRoot,dir.path)
  let db=await openCluster()
  assert.equal(db.reused,false)
  await initSchema(db.pool)
  let app=await createApi(db.pool,0)
  async function blockInsert(){
    // Ordinary reads including the duplicate check can proceed. Hold the
    // first INSERT so the other request has to wait for the same room.
    const lock=await db.pool.connect()
    await lock.query('BEGIN')
    await lock.query('LOCK TABLE live_jobs IN SHARE MODE')
    const {rows:[{pid}]}=await lock.query('SELECT pg_backend_pid() AS pid')
    const reached=()=>until(async()=>!!(await db.pool.query(`SELECT 1 FROM pg_stat_activity
      WHERE query LIKE 'INSERT INTO live_jobs%' AND $1=ANY(pg_blocking_pids(pid))`,[pid])).rowCount)
    const contended=()=>until(async()=>!!(await db.pool.query(`SELECT 1 FROM pg_stat_activity
      WHERE wait_event='advisory' AND query LIKE 'SELECT pg_advisory_xact_lock%'`)).rowCount)
    return {reached,contended,async release(){try{await lock.query('ROLLBACK')}finally{lock.release()}}}
  }
  async function client(auto=true,team?:object){
    const cookies:Record<string,string>={}
    let revision=1
    async function request(path:string,payload?:object){
      const res=await app.inject({url:'/v1/'+path,method:payload?'POST':'GET',cookies,
        headers:{'x-session-revision':String(revision)},payload})
      for(const cookie of res.cookies)cookies[cookie.name]=cookie.value
      return res
    }
    async function api(path:string,payload?:object){
      const res=await request(path,payload)
      assert.equal(res.statusCode,200,res.body)
      return res.json()
    }
    await api('session')
    if(team){
      await api('team',team)
      revision=(await api('session')).rev
    }
    const meeting=async(payload?:object):Promise<RoomView>=>(await api('meetings',payload)).room
    const room=await meeting({op:'invite',grant:{auto,minutes:true,consent:true}})
    const day=dayAt(room.started)
    const caption=(r:RoomView,text:string,eventId:string=randomUUID())=>({
      op:'caption',id:r.id,rev:r.rev,eventId,text
    })
    const jobs=async()=>(await api('live') as LiveState).jobs
    const manual=async(text:string)=>{
      const [item]=identify(text,day)
      const {notes,goal}=meetingDraft({...item,id:randomUUID()},room.id,day)
      const confirmed=await api('meetings/followup',{confirmed:true,goal,notes})
      return {op:'create',key:randomUUID(),input:{notes:confirmed.notes,goal,urls:[],query:'',everyMinutes:60}}
    }
    const archive=(text:string)=>{
      const title='核对安排'
      const content=minutesMarkdown({...localMinutes(text,day),title},text,day)
      return {op:'save',id:randomUUID(),sourceId:room.id,day,content,title,confirmed:true}
    }
    return {request,api,meeting,room,caption,jobs,manual,archive,cookies}
  }
  try{
    await t.test('另一页重发已取消的原话，不让改期前的安排重新生效',async()=>{
      const {meeting,room,caption,jobs,api}=await client()
      const first=caption(room,original)
      const created=await meeting(first)
      assert.equal(created.created,1)
      assert.equal((await meeting(first)).batches,1)
      const amended=await meeting(caption(created,correction))
      assert.equal(amended.notes[0].state,'changed')
      const stopped=await meeting(caption(amended,withdraw))
      assert.equal(stopped.notes[0].state,'paused')
      const [{id,reviewAt}]=await jobs()
      const duplicate=await meeting(caption(stopped,original))
      assert.equal(duplicate.created,1)
      assert.equal(duplicate.batches,4)
      assert.equal(duplicate.notes[0].state,'conflict')
      assert.match(duplicate.notes[0].detail,/原话.*停止|已暂停/)
      const [j,...other]=await jobs()
      assert.deepEqual(other,[])
      assert.equal(j.id,id)
      assert.equal(j.status,'paused')
      assert.equal(j.reviewAt,reviewAt)
      const progress=await api('meetings/progress')
      assert.deepEqual(progress.rows.map((r:{state:string})=>r.state),['paused'])
      const fresh=await meeting(caption(duplicate,'许宁：我明天上午十点前核对合同。'))
      assert.equal(fresh.created,2)
      assert.equal(fresh.notes[0].state,'created')
      assert.equal((await jobs()).filter(j=>j.status!=='paused').length,1)
    })
    await t.test('相同事件编号的大小写变化仍是重试，不能用同一个编号改写发言',async()=>{
      const {meeting,room,caption,jobs,request}=await client()
      const eventId=randomUUID()
      const first=await meeting(caption(room,original,eventId))
      const replay=await request('meetings',caption(room,original,eventId.toUpperCase()))
      assert.equal(replay.statusCode,200)
      assert.equal(replay.json().room.batches,1)
      assert.equal((await request('meetings',caption(first,correction,eventId.toUpperCase()))).statusCode,409)
      assert.equal((await jobs()).length,1)
    })
    await t.test('手工核对已生效时，自动处理同一句不再另建一份职责',async()=>{
      const {api,meeting,room,caption,jobs,manual}=await client()
      const registered=await api('live',await manual(original))
      const echoed=await meeting(caption(room,original))
      assert.equal(echoed.created,0)
      assert.equal(echoed.notes[0].state,'conflict')
      assert.deepEqual((await jobs()).map(j=>j.id),[registered.createdId])
    })
    await t.test('来源补上或省略句号都不能重开核查，问号和责任人仍有区别',async()=>{
      const {request,api,meeting,room,caption,jobs,manual}=await client()
      const unpunctuated=original.slice(0,-1)
      const active=await meeting(caption(room,original))
      assert.equal((await request('live',await manual(unpunctuated))).statusCode,409)
      const stopped=await meeting(caption(active,withdraw))
      const replayed=await meeting(caption(stopped,unpunctuated))
      assert.equal(replayed.notes[0].state,'conflict')
      assert.equal(replayed.created,1)
      const uncertain=await meeting(caption(replayed,unpunctuated+'？'))
      assert.equal(uncertain.notes[0].state,'uncertain')
      await api('live',await manual(original.replace('许宁','许佳')))
      assert.equal((await jobs()).length,2)
    })
    for(const first of ['手工','自动'])await t.test(first+'先写时，另一标签页并发登记同一句只保留一份',async()=>{
      const {request,room,caption,jobs,manual}=await client()
      const submit=await manual(original)
      const automatic=()=>request('meetings',caption(room,original))
      const handoff=()=>request('live',submit)
      const lock=await blockInsert()
      let a,b
      try{
        a=first==='自动'?automatic():handoff()
        await lock.reached()
        b=first==='自动'?handoff():automatic()
        await lock.contended()
      }finally{await lock.release()}
      const [auto,confirm]=await Promise.all(first==='自动'?[a,b]:[b,a])
      assert.equal(auto.statusCode,200)
      assert.equal(auto.json().room.notes[0].state,first==='自动'?'created':'conflict')
      assert.equal(confirm.statusCode,first==='自动'?409:200)
      const saved=await jobs()
      assert.equal(saved.length,1)
      const replay=await request('live',submit)
      assert.equal(replay.statusCode,confirm.statusCode)
      if(first==='手工'){
        assert.equal(replay.json().replayed,true)
        assert.equal(replay.json().createdId,saved[0].id)
      }
      assert.equal((await jobs()).length,1)
    })
    await t.test('旧稿遗漏改期不能重开已暂停的职责，补全后续更正才允许替换',async()=>{
      const {request,api,meeting,room,caption,jobs,manual}=await client()
      const stale=await manual(original)
      const stopped=await meeting(caption(room,[original,correction,withdraw].join('\n')))
      assert.equal(stopped.notes[0].state,'paused')
      const result=await request('live',stale)
      assert.equal(result.statusCode,409)
      assert.match(result.body,/会议原话/)
      assert.equal((await jobs()).length,1)
      const cancellation=await manual([original,correction,withdraw].join('\n'))
      assert.equal((await request('live',cancellation)).statusCode,409)
      const fresh=await manual([original,correction,'许宁：更正，合同改到周五下午五点。'].join('\n'))
      await api('live',fresh)
      assert.equal((await jobs()).filter(j=>j.status!=='paused').length,1)
    })
    await t.test('部分纪要不能只引用已撤回的旧安排，仍可存档和核对独立事项',async()=>{
      const {request,api,meeting,room,caption,archive}=await client(false)
      const other='张敏：我明天上午十点前盘点库存。'
      const text=[other,original,correction,withdraw].join('\n')
      const echoed=await meeting(caption(room,text))
      const end={op:'end',id:room.id,rev:echoed.rev,deliveryId:randomUUID()}
      const closed=await meeting(end)
      assert.equal((await meeting(end)).rev,closed.rev)
      for(const subset of [[other,original],[other,original,correction]]){
        const stale=archive(subset.join('\n'))
        const saved=await api('meetings/archive',stale)
        assert.deepEqual(saved,{saved:true,linked:false})
        assert.equal((await api('meetings/archive/'+stale.id)).content,stale.content.trim())
        assert.equal((await request('meetings/archive/'+stale.id+'/progress')).statusCode,409)
      }
      const separate=await api('meetings/archive',archive(other))
      assert.equal(separate.linked,true)
      const full=archive(text)
      assert.equal((await api('meetings/archive',full)).linked,true)
      const progress=await api('meetings/archive/'+full.id+'/progress')
      assert.deepEqual(progress.rows.map((r:{eligible:boolean})=>r.eligible),[true,false])
    })
    await t.test('只摘一份合同时，不能把原本指代不明的改期套给它',async()=>{
      const {request,api,meeting,room,caption,archive}=await client(false)
      const first='许宁：我明天下午三点前核对甲方合同。'
      const other='许宁：我明天下午四点前核对乙方合同。'
      const vague='许宁：更正，改到后天下午五点。'
      const text=[first,other,vague].join('\n')
      const echoed=await meeting(caption(room,text))
      await meeting({op:'end',id:room.id,rev:echoed.rev,deliveryId:randomUUID()})
      const full=archive(text)
      assert.equal((await api('meetings/archive',full)).linked,true)
      const progress=await api('meetings/archive/'+full.id+'/progress')
      assert.deepEqual(progress.rows.map((r:{item:{kind:string}})=>r.item.kind),['commitment','commitment','change'])
      const content=full.content.replace('> 第 2 行　'+other+'\n','')
      assert.notEqual(content,full.content)
      const partial={...full,id:randomUUID(),content}
      assert.equal((await api('meetings/archive',partial)).linked,false)
      assert.equal((await request('meetings/archive/'+partial.id+'/progress')).statusCode,409)
    })
    await t.test('字幕等待数据库写入时撤回授权，旧写入必须回滚',async()=>{
      const {request,room,caption,jobs,meeting}=await client()
      const lock=await blockInsert()
      let writing,revoking
      try{
        writing=request('meetings',caption(room,original))
        await lock.reached()
        revoking=request('meetings',{op:'revoke',id:room.id,rev:room.rev})
        await until(async()=>(await request('meetings/transcript/'+room.id)).statusCode===409)
      }finally{await lock.release()}
      const [written,revoked]=await Promise.all([writing,revoking])
      assert.equal(written?.statusCode,409)
      assert.equal(revoked?.statusCode,200)
      const ended=await meeting()
      assert.equal(ended.state,'revoked')
      assert.equal(ended.created,0)
      assert.deepEqual(await jobs(),[])
    })
    await t.test('字幕导入许可只使用一次，断开后旧许可失效，结束回执可安全重试',async()=>{
      const {request,api,meeting,room,caption,jobs}=await client()
      const issued=await api('meetings',{op:'issue',id:room.id,rev:room.rev})
      const {id,rev}=issued.room
      const push={id,rev,eventId:randomUUID(),text:original,ticket:issued.ticket}
      const accepted=await api('meetings/captions',push)
      assert.notEqual(accepted.ticket,issued.ticket)
      assert.equal((await request('meetings/captions',push)).statusCode,403)
      const disconnected=await meeting({op:'disconnect',id,rev:accepted.rev})
      const stale={...push,ticket:accepted.ticket,rev:disconnected.rev,eventId:randomUUID(),text:correction}
      assert.equal((await request('meetings/captions',stale)).statusCode,403)
      const end={op:'end',id,rev:disconnected.rev,deliveryId:randomUUID()}
      const closed=await meeting(end)
      const retry=await meeting({...end,deliveryId:end.deliveryId.toUpperCase()})
      assert.deepEqual(retry,closed)
      assert.equal((await request('meetings',caption(closed,correction))).statusCode,409)
      assert.equal((await jobs()).length,1)
    })
    await t.test('配对设备不能继承听会或确认，录入过程中设备到期整批回滚',async()=>{
      const host=await client(true,{op:'create',name:'核对测试',label:'主持人',actor:'lin'})
      const {code}=await host.api('team',{op:'pair'})
      const spare=await client(true,{op:'join',label:'同岗位另一台设备',code})
      const old=await host.manual(original)
      assert.equal((await spare.request('live',old)).statusCode,422)
      assert.equal((await spare.request('meetings/transcript/'+host.room.id)).statusCode,404)
      const event=host.caption(host.room,original)
      assert.equal((await spare.request('meetings',event)).statusCode,404)
      const {team}=await host.api('session')
      const lock=await blockInsert()
      let writing
      try{
        const set=await db.pool.query(`UPDATE team_devices SET expires_at=clock_timestamp()+interval '1 second'
          WHERE id=$1`,[team.device])
        assert.equal(set.rowCount,1)
        writing=host.request('meetings',event)
        await lock.reached()
        await until(async()=>!!(await db.pool.query(`SELECT 1 FROM team_devices
          WHERE id=$1 AND expires_at<=clock_timestamp()`,[team.device])).rowCount)
      }finally{await lock.release()}
      assert.equal((await writing).statusCode,401)
      assert.equal((await host.request('meetings')).statusCode,401)
      assert.equal((await host.request('live',old)).statusCode,401)
      assert.deepEqual(await spare.jobs(),[])
      const continued=await spare.meeting(spare.caption(spare.room,original))
      assert.equal(continued.created,1)
      assert.equal((await spare.jobs()).length,1)
    })
    await t.test('服务在登记提交后、发回执前被强制结束，重试取回首次登记',async()=>{
      const {api,request,room,jobs,cookies}=await client(false)
      const child=fork(import.meta.filename,['interrupted-reply'],{execArgv:[],env:{...process.env,NODE_TEST_CONTEXT:undefined}})
      const exited=once(child,'exit')
      const message=async()=> (await once(child,'message',{signal:AbortSignal.timeout(9000)}))[0]
      const day=dayAt(room.started)
      const [item]=identify(original,day)
      const {notes,goal}=meetingDraft(item,room.id,day)
      let lost,command
      try{
        const {address}=await message()
        assert.match(address,/^http:\/\/127\.0\.0\.1:\d+$/)
        const headers={'x-session-revision':'1','content-type':'application/json',
          cookie:Object.entries(cookies).map(([k,v])=>k+'='+v).join('; ')}
        const post=(path:string,data:object)=>fetch(address+'/v1/'+path,{method:'POST',headers,
          body:JSON.stringify(data),signal:AbortSignal.timeout(10000)})
        const approval=await post('meetings/followup',{goal,notes,confirmed:true})
        assert.equal(approval.status,200)
        const approved=await approval.json()
        command={op:'create',key:randomUUID(),input:{goal,notes:approved.notes,everyMinutes:60,urls:[],query:''}}
        const pending=message()
        lost=post('live',command).then(r=>r.status,()=>0)
        assert.deepEqual(await pending,{pending:200})
        assert.equal((await jobs()).length,1)
      }finally{
        child.kill('SIGKILL')
        await exited
      }
      assert.equal(await lost,0)
      const [first]=await jobs()
      const receipt=await api('live',command)
      assert.equal(receipt.replayed,true)
      assert.equal(receipt.createdId,first.id)
      assert.equal((await request('live',{...command,key:randomUUID()})).statusCode,409)
      assert.deepEqual((await jobs()).map(j=>j.id),[first.id])
    })
    await t.test('服务和数据库重启后仍从存档指向原职责，旧场次不能接收或另建',async()=>{
      const {request,api,meeting,room,caption,archive,jobs,manual}=await client()
      const text=[original,correction].join('\n')
      const event=caption(room,text)
      const echoed=await meeting(event)
      const [before]=await jobs()
      const end={op:'end',id:room.id,rev:echoed.rev,deliveryId:randomUUID()}
      await meeting(end)
      const saved=archive(text)
      assert.equal((await api('meetings/archive',saved)).linked,true)
      await app.close()
      await db.stop()
      db=await openCluster()
      assert.equal(db.reused,false)
      await initSchema(db.pool)
      app=await createApi(db.pool,0)
      assert.deepEqual(await api('meetings'),{})
      assert.equal((await request('meetings',event)).statusCode,404)
      assert.equal((await request('meetings',end)).statusCode,404)
      assert.equal((await api('meetings/archive',saved)).linked,true)
      assert.equal((await api('meetings/archive',archive(text))).linked,false)
      const progress=await api('meetings/archive/'+saved.id+'/progress')
      assert.equal(progress.rows.length,1)
      assert.equal(progress.rows[0].prior.id,before.id)
      assert.equal(progress.rows[0].prior.reviewAt,before.reviewAt)
      assert.equal(progress.rows[0].eligible,false)
      assert.equal((await request('live',await manual(original))).statusCode,409)
      assert.deepEqual((await jobs()).map(j=>j.id),[before.id])
    })
  }finally{
    await app.close()
    await db.stop()
  }
})
