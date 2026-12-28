// Full local HTTP service. All identities, files and Postgres data are disposable.
import assert from 'node:assert/strict'
import {fork} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {mkdtempDisposable} from 'node:fs/promises'
import {createServer} from 'node:net'
import {tmpdir} from 'node:os'
import {basename,join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import pg from 'pg'

const host='127.0.0.1'
const name='费用.csv'
const csv=(a,b)=>'部门,金额\n甲,'+a+'\n乙,'+b
const stamp=({id,rev})=>({id,rev})
const amount=text=>JSON.parse(text)[0].合计
async function until(title,fn,timeout=12000,step=90){
  const start=Date.now()
  while(Date.now()-start<timeout){
    const value=await fn()
    if(value)return value
    await wait(step)
  }
  assert.fail('未等到'+title)
}

if(process.argv[2]==='test-service'){
  assert.ok(process.connected&&process.send)
  process.once('disconnect',()=>process.exit(1))
  const {connection,localRoot}=await import('../server/postgres.ts')
  assert.match(basename(localRoot),/^nexus-watch-clock-[a-z0-9]{6}$/i)
  const {createApi}=await import('../server/api.ts')
  const port=Number(process.argv[3])
  const pool=new pg.Pool({...await connection(),max:9})
  const app=await createApi(pool,port)
  await app.listen({host,port})
  process.once('message',async message=>{
    assert.equal(message,'stop')
    await app.close()
    await pool.end()
    process.exit(0)
  })
  process.send('ready')
}else await verify()

async function verify(){
  await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-watch-clock-'))
  for(const key of Object.keys(process.env))if(key.startsWith('NEXUS_'))delete process.env[key]
  Object.assign(process.env,{NEXUS_DATA_DIR:dir.path,NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LIVE_MODEL:'0'})
  const {openCluster,localRoot}=await import('../server/postgres.ts')
  const {initSchema}=await import('../server/store.ts')
  assert.equal(localRoot,dir.path)
  const reserve=createServer().listen(0,host)
  await once(reserve,'listening')
  const {port}=reserve.address()
  await new Promise(resolve=>reserve.close(resolve))
  const base='http://'+host+':'+port
  let db=await openCluster()
  let {pool}=db
  let child
  async function start(){
    child=fork(new URL(import.meta.url),['test-service',String(port)],{cwd:dir.path})
    const ready=await once(child,'message',{signal:AbortSignal.timeout(20000)})
    assert.equal(ready[0],'ready')
  }
  async function stop(crash=false){
    if(!child||child.exitCode!==null||child.signalCode!==null)return
    const exit=once(child,'exit')
    if(crash)child.kill('SIGKILL')
    else child.send('stop')
    const limit=setTimeout(()=>child.kill('SIGKILL'),8000)
    try{
      const [code,signal]=await exit
      assert.equal(crash?signal:code,crash?'SIGKILL':0)
    }finally{clearTimeout(limit)}
  }
  function device(){
    const cookies=new Map()
    let rev=1
    async function api(route,data,expected=200){
      const cookie=Array.from(cookies,([k,v])=>k+'='+v).join('; ')
      const headers={cookie,origin:base,'x-session-revision':String(rev)}
      if(data)headers['content-type']='application/json'
      const reply=await fetch(base+'/v1/'+route,{headers,method:data?'POST':'GET',body:JSON.stringify(data),
        redirect:'error',signal:AbortSignal.timeout(8000)})
      for(const line of reply.headers.getSetCookie()){
        const [key,value]=line.split(';')[0].split('=')
        if(value)cookies.set(key,value)
        else cookies.delete(key)
      }
      const result=await reply.json()
      assert.equal(reply.status,expected,[route,data?.op,result.message].filter(Boolean).join(' '))
      if(route==='session')rev=result.rev
      return result
    }
    const state=()=>api('studio')
    const read=async id=>(await state()).watches.find(w=>w.id===id)
    const watch=(input,expected)=>api('studio/watch',input,expected)
    const write=async(text,version)=>{
      const cmd=version?{op:'edit',name,text,version,confirmed:true}:{op:'new',name,text}
      return (await api('studio/files',cmd)).file.version
    }
    return {api,read,state,watch,write}
  }
  const teach=async user=>{
    const version=await user.write(csv(1,2))
    const input={goal:'合计金额',mode:'agent',model:'rules',source:{kind:'file',name,version}}
    const cmd={op:'create',key:randomUUID(),input}
    const {id}=await user.api('studio',cmd)
    assert.deepEqual(await user.api('studio',cmd),{id})
    const run=await until('规则试跑',async()=>{
      const run=(await user.state()).runs.find(r=>r.id===id)
      return run&&!['running','queued'].includes(run.status)&&run
    })
    assert.equal(run.status,'done',run.issue)
    assert.equal(amount(run.computed),3)
    await user.api('studio',{op:'save',...stamp(run),title:'合计费用',description:''})
    const [sk]=(await user.state()).skills
    return {op:'track',key:randomUUID(),skill:sk.id,skillRev:sk.rev,name,version,interval:1440,confirmed:true}
  }
  const track=async(user,input)=>{
    const {id}=await user.watch(input)
    assert.deepEqual(await user.watch(input),{id})
    const initial=await until('复算建立基线',async()=>{
      const w=await user.read(id)
      return w?.checked&&w
    })
    assert.equal(initial.status,'waiting')
    assert.equal(initial.checked,1)
    assert.equal(initial.unread,false)
    assert.equal(initial.history[0].trigger,'initial')
    return initial
  }
  // Bind the next check to a precise boundary. While the watch is skipped
  // by the scheduler, commit the HTTP edit and hold the replacement file.
  // At the final FOR SHARE wait, the sandbox has already returned its answer.
  async function duringCommit(user,w,text,action){
    const gate=await pool.connect(),file=await pool.connect()
    try{
      await gate.query('BEGIN')
      await gate.query('SELECT id FROM studio_watches WHERE id=$1 FOR UPDATE',[w.id])
      const version=await user.write(text,w.history[0].version)
      await file.query('BEGIN')
      const held=await file.query('SELECT version FROM work_files WHERE version=$1 FOR UPDATE',[version])
      assert.equal(held.rowCount,1)
      const {rows:[{pid}]}=await file.query('SELECT pg_backend_pid() AS pid')
      await gate.query('ROLLBACK')
      await until('复算等待文件提交锁',async()=>(await pool.query(`
        SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))
          AND query LIKE '%work_files%' AND query LIKE '%FOR SHARE%'`,[pid])).rowCount,10000,25)
      const running=await user.read(w.id)
      assert.equal(running.status,'running')
      assert.equal(running.output,undefined)
      await action(running,version)
      return version
    }finally{
      await gate.query('ROLLBACK')
      await file.query('ROLLBACK')
      gate.release()
      file.release()
    }
  }
  async function complete(user,id,checks){
    return until('第 '+checks+' 次复算',async()=>{
      const w=await user.read(id)
      return w?.checked===checks&&w.status==='waiting'&&w
    },8500)
  }
  async function expectPaused(user,w,reason){
    const paused=await until('原授权终止后自动暂停',async()=>{
      const item=await user.read(w.id)
      return item?.status==='paused'&&item
    },6200)
    assert.match(paused.issue,reason)
    assert.equal(paused.checked,w.checked)
    assert.equal(paused.output,undefined)
    assert.equal(paused.next,undefined)
    assert.equal(paused.unread,true)
    return paused
  }
  try{
    assert.equal(db.reused,false)
    await initSchema(pool)
    await start()
    const owner=device(),sales=device(),second=device(),local=device()
    for(const user of [owner,sales,second,local])await user.api('session')
    await owner.api('team',{op:'create',actor:'boss',name:'合成费用台账',label:'管理工位'})
    await owner.api('session')
    const invite=await owner.api('team',{op:'invite',actor:'lin'})
    await sales.api('team',{op:'join',code:invite.code,label:'销售工位甲'})
    const first=await sales.api('session')
    const pair=await sales.api('team',{op:'pair'})
    await second.api('team',{op:'join',code:pair.code,label:'销售工位乙'})
    const replacement=await second.api('session')
    assert.notEqual(replacement.team.device,first.team.device)
    const input=await teach(sales)
    const original=await track(sales,input)
    assert.equal(amount(original.output),3)
    assert.equal((await owner.state()).watches.length,0)
    assert.equal((await local.state()).watches.length,0)
    assert.equal(amount((await second.read(original.id)).output),3)
    await owner.watch({op:'stopWatch',...stamp(original)},404)
    const localInput=await teach(local)
    const localWatch=await track(local,localInput)
    const same=await duringCommit(second,original,csv(2,1),async()=>{
      const start=performance.now()
      await local.write(csv(3,4),localInput.version)
      const peer=await complete(local,localWatch.id,2)
      assert.equal(amount(peer.output),7)
      assert.equal(peer.changed,1)
      assert.equal(peer.unread,true)
      console.log('独立工作区在首项被锁期间完成复算，耗时 '+Math.round(performance.now()-start)+' ms')
    })
    const quiet=await complete(second,original.id,2)
    assert.equal(quiet.history[0].version,same)
    assert.equal(quiet.history[0].trigger,'file')
    assert.equal(quiet.changed,0)
    assert.equal(quiet.quiet,1)
    assert.equal(quiet.unread,false)
    assert.equal(amount(quiet.output),3)

    // Shorten only the test device. The service clock and all schedule
    // timestamps are real. No file change may be needed to notice a logout.
    await pool.query("UPDATE team_devices SET expires_at=clock_timestamp()+interval '250 ms' WHERE id=$1",[first.team.device])
    await wait(350)
    await sales.api('studio',undefined,401)
    const paused=await expectPaused(second,quiet,/设备|授权/)
    assert.equal((await second.api('studio/count')).count,1)
    await second.watch({op:'readWatch',...stamp(paused)})
    assert.equal((await second.api('studio/count')).count,0)
    const reissued=await track(second,{...input,version:same,key:randomUUID()})
    assert.notEqual(reissued.id,original.id)
    const peer=await local.read(localWatch.id)
    for(const actor of ['lin','director']){
      await local.api('demo/actor',{actor})
      await local.api('session')
    }
    await expectPaused(local,peer,/身份已切换/)
    console.log('原设备到期、同岗续接、跨岗隔离、本机身份切换通过')
    const replaced=await duringCommit(second,reissued,csv(8,6),async running=>{
      await second.watch({op:'stopWatch',...stamp(running)})
      const stopped=await second.read(running.id)
      assert.equal(stopped.status,'stopped')
      assert.equal(stopped.output,undefined)
      await second.watch({op:'forgetWatch',...stamp(stopped)})
    })
    assert.equal(await second.read(reissued.id),undefined)
    assert.equal((await second.read(original.id)).unread,false)
    console.log('运行中停止并删除跟踪、原提醒保持已读通过')
    if(process.argv.includes('--quick'))return

    const due=new Date(Date.now()+7500).toISOString()
    const continuing=await track(second,{...input,key:randomUUID(),version:replaced,due})
    assert.equal(amount(continuing.output),14)
    const pending=await duringCommit(second,continuing,csv(5,6),async()=>stop(true))
    const crashAt=Date.now()
    assert.ok(crashAt<Date.parse(due),'期限应在关机期间跨过')
    await db.stop()
    await wait(Math.max(0,Date.parse(due)-Date.now()+120))
    db=await openCluster()
    pool=db.pool
    await initSchema(pool)
    await start()
    const afterRestart=await second.read(continuing.id)
    assert.equal(afterRestart.checked,1)
    assert.equal(afterRestart.status,'running')
    assert.equal(afterRestart.output,undefined)
    const newest=await second.write(csv(2,5),pending)
    const delivered=await until('真实租约交接后的到期回执',async()=>{
      const w=await second.read(continuing.id)
      return w?.dueChecked&&w
    },57000,350)
    assert.equal(delivered.history.length,2)
    assert.equal(delivered.history[0].version,newest)
    assert.equal(delivered.history[0].trigger,'due')
    assert.equal(delivered.changed,1)
    assert.equal(delivered.checked,2)
    assert.equal(delivered.unread,true)
    assert.equal(amount(delivered.output),7)
    assert.equal((await second.api('studio/count')).count,1)
    await second.watch({op:'readWatch',...stamp(delivered)})
    await stop()
    await start()
    await wait(3000)
    const confirmed=await second.read(continuing.id)
    assert.equal(confirmed.checked,2)
    assert.equal(confirmed.unread,false)
    assert.equal(confirmed.dueChecked,delivered.dueChecked)
    assert.equal((await second.api('studio/count')).count,0)
    assert.equal(await second.read(reissued.id),undefined)
    console.log('真实宕机、跨期限及重启后只交付最新版一次，已读不复发，耗时 '+Math.round((Date.now()-crashAt)/1000)+' s')
  }finally{
    try{await stop()}finally{await db.stop()}
  }
}
