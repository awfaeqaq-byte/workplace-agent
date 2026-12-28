import assert from 'node:assert/strict'
import test from 'node:test'
import {setTimeout as delay} from 'node:timers/promises'
import {setup,until} from './fixtures/bridge-recovery.ts'

test('真实 HTTP 与临时 PostgreSQL · 办理与回执恢复',{timeout:90_000},async t=>{
  const {vendor:v,restart,login,pool,interrupt}=await setup(t)
  const own=await login()
  await own.start()
  const restartWithWitness=async(target:string)=>{
    const witness=await own.submit(target,{post:'pending'})
    await restart()
    await until(async()=>(await own.read(witness)).status==='confirmed')
  }

  await t.test('421 也只提交一个请求，原号查询核实结果',async()=>{
    const action=await own.submit('MISDIRECTED',{post:421})
    assert.equal(action.status,'unknown')
    assert.equal((await own.send('check',action)).status,'confirmed')
    await delay(60)
    assert.deepEqual(v.methods(action),['POST','GET'])
    assert.equal(v.calls.find(c=>c.id===action.id)?.bytes,Buffer.byteLength(JSON.stringify(v.actions.get(action.id))))
  })

  await t.test('人工单次查询遇到 421 时不在传输层重复发起',async()=>{
    const item=await own.submit('ONCE',{post:'pending',get:421})
    const after=await own.send('check',item)
    assert.equal(after.status,'pending')
    await delay(60)
    assert.deepEqual(v.methods(item),['POST','GET'])
    v.plans.delete(item.target)
    await own.send('check',after)
  })

  await t.test('已受理后查不到、对象错误或缺受理号，保留已核实的受理凭证',async()=>{
    let row=await own.submit('ACCEPTED',{post:'pending'})
    assert.equal(row.receipt,'IN-ACCEPTED')
    for(const get of [404,'other-object','no-number'] as const){
      v.plans.set(row.target,{get})
      row=await own.send('check',row)
      assert.deepEqual([row.status,row.receipt],['pending','IN-ACCEPTED'])
    }
    v.plans.delete(row.target)
    row=await own.send('check',row)
    assert.deepEqual([row.status,row.receipt],['confirmed','DONE-ACCEPTED'])
    assert.deepEqual(v.methods(row),['POST','GET','GET','GET','GET'])
  })

  await t.test('在途查询期间即使取到最新版本也不能抢占并覆盖正确回执',async()=>{
    const gate=Promise.withResolvers<void>()
    const row=await own.submit('RACING',{post:'pending',holdGet:gate.promise})
    const first=own.send('check',row)
    try{
      await until(()=>v.methods(row).includes('GET'))
      v.plans.set(row.target,{get:404})
      const busy=await own.read(row)
      assert.equal(busy.checking,true)
      await own.send('check',busy,409)
    }finally{gate.resolve();await first}
    assert.deepEqual(v.methods(row),['POST','GET'])
    assert.equal((await own.read(row)).status,'confirmed')
  })

  await t.test('作废或到期后旧预览不能批准或转成查询授权',async()=>{
    const item=await own.preview('CANCEL')
    await own.call('bridge',{op:'cancel',id:item.id,rev:item.rev})
    const cancelled=await own.read(item)
    assert.equal(cancelled.status,'cancelled')
    await own.send('approve',cancelled,409)
    await own.send('check',cancelled,409,{resume:true})
    await own.call('bridge',{op:'cancel',id:item.id,rev:cancelled.rev},409)
    const expired=await own.preview('CANCEL')
    await pool.query("UPDATE bridge_out SET expires=clock_timestamp()-interval '1 second' WHERE id=$1",[expired.id])
    await own.send('approve',expired,409)
    assert.deepEqual(v.methods(item),[])
    assert.deepEqual(v.methods(expired),[])
  })

  await t.test('启动时按原号核对上一笔，不能抢占启动后刚批准的写请求',async()=>{
    const previous=Promise.withResolvers<void>()
    const writing=Promise.withResolvers<void>()
    const old=await own.submit('OLD',{post:'pending',holdGet:previous.promise})
    await restart()
    await until(()=>v.methods(old).includes('GET'))
    const accepted=await own.submit('NEW-PENDING',{post:'pending'})
    const fresh=await own.preview('FRESH')
    v.plans.set(fresh.target,{holdPost:writing.promise,get:404})
    const submit=own.send('approve',fresh)
    try{
      await until(()=>v.methods(fresh).includes('POST'))
      previous.resolve()
      await until(async()=>(await own.read(old)).status==='confirmed')
      await delay(80)
    }finally{previous.resolve();writing.resolve();await submit}
    assert.deepEqual(v.methods(fresh),['POST'])
    assert.equal((await own.read(fresh)).status,'confirmed')
    assert.deepEqual(v.methods(accepted),['POST'])
  })

  await t.test('撤销批准设备后，同岗有效设备不会继承原设备的后台查询授权',async()=>{
    const owner=await login({op:'create',actor:'boss',name:'本机测试组',label:'管理设备'})
    const {code}=await owner.call('team',{op:'pair'})
    const device=await login({op:'join',code,label:'办理设备'})
    await device.start()
    const item=await device.submit('DEVICE',{post:'pending'})
    const id=device.session.team.device
    await owner.call('team',{op:'revoke',id})
    await device.call('bridge',undefined,401)
    await restartWithWitness('WITNESS')
    assert.deepEqual(v.methods(item),['POST'])
    const stopped=await owner.read(item)
    assert.equal(stopped.status,'pending')
    assert.equal(stopped.autoCheck,false)
    for(const privateValue of [id,owner.session.team.device,'check_device','check_rev','claimed_by'])
      assert.ok(!JSON.stringify(await owner.state()).includes(privateValue))
    v.plans.set(item.target,{get:'pending'})
    const once=await owner.send('check',stopped)
    assert.equal(once.autoCheck,false)
    await restartWithWitness('WITNESS-ONCE')
    assert.deepEqual(v.methods(item),['POST','GET'])
    await owner.send('check',once,400,{resume:false})
    await owner.send('check',once,400,{resume:true,device:id})
    const resumed=await owner.send('check',once,200,{resume:true})
    assert.equal(resumed.autoCheck,true)
    await owner.send('check',resumed,409,{resume:true})
    v.plans.delete(item.target)
    await restartWithWitness('WITNESS-RESUME')
    assert.equal((await owner.read(item)).status,'confirmed')
    assert.deepEqual(v.methods(item),['POST','GET','GET','GET'])
  })

  await t.test('设备自然到期与本机切回原岗位均不能复用旧授权',async()=>{
    const owner=await login({op:'create',actor:'boss',name:'本机到期组',label:'管理设备'})
    const {code}=await owner.call('team',{op:'pair'})
    const device=await login({op:'join',code,label:'即将到期设备'})
    await device.start()
    const expired=await device.submit('EXPIRY',{post:'pending'})
    await pool.query("UPDATE team_devices SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",
      [device.session.team.device])
    const demo=await login()
    await demo.start()
    const switched=await demo.submit('REVISION',{post:'pending'})
    await demo.switchTo('legal')
    await demo.switchTo('director')
    await restartWithWitness('WITNESS-EXPIRY')
    assert.deepEqual(v.methods(expired),['POST'])
    assert.deepEqual(v.methods(switched),['POST'])
    assert.equal((await owner.read(expired)).autoCheck,false)
    assert.equal((await demo.read(switched)).autoCheck,false)
  })

  await t.test('后台查询已登记但等待审计锁跨过设备期限，不能对企业发出请求',async()=>{
    const {readConfig}=await import('../server/bridge/connector.ts')
    const {recover}=await import('../server/bridge/outbox.ts')
    const service=await readConfig()
    assert.ok(service)
    const owner=await login({op:'create',actor:'boss',name:'本机到期竞态组',label:'管理设备'})
    const {tenant}=await owner.call('team')
    await owner.start()
    const action=await owner.submit('LOCKED',{post:'pending'})
    const blocker=await pool.connect()
    let stop:ReturnType<typeof recover>|undefined
    try{
      await blocker.query('BEGIN')
      await blocker.query('LOCK TABLE bridge_audit IN SHARE MODE')
      await pool.query("UPDATE team_devices SET expires_at=clock_timestamp()+interval '850 milliseconds' WHERE tenant=$1",[tenant])
      stop=recover(pool,{...service,tenant})
      await until(async()=>!!(await pool.query(`SELECT 1 FROM pg_stat_activity
        WHERE wait_event_type='Lock' AND query LIKE 'INSERT INTO bridge_audit%'`)).rowCount)
      await until(async()=>!!(await pool.query('SELECT 1 FROM team_devices WHERE tenant=$1 AND expires_at<=clock_timestamp()',[tenant])).rowCount)
    }finally{
      await blocker.query('ROLLBACK')
      blocker.release()
      await stop?.()
    }
    assert.deepEqual(v.methods(action),['POST'])
    assert.deepEqual((await pool.query('SELECT check_rev,check_device,next_at FROM bridge_out WHERE id=$1',[action.id])).rows,
      [{check_rev:null,check_device:null,next_at:null}])
  })

  await t.test('启动核对队首慢响应期间，后续职责暂停、设备撤权或人工已核对都必须生效',async()=>{
    const demo=await login()
    await demo.start()
    const owner=await login({op:'create',actor:'boss',name:'本机并发组',label:'管理设备'})
    const {code}=await owner.call('team',{op:'pair'})
    const device=await login({op:'join',code,label:'操作设备'})
    await device.start()
    const gate=Promise.withResolvers<void>()
    const head=await own.submit('BATCH-HEAD',{post:'pending',holdGet:gate.promise})
    // Each owner can now make progress independently. Hold the first GET
    // in each affected role to exercise the same mid-batch permission race.
    const demoHead=await demo.submit('BATCH-DEMO-HEAD',{post:'pending',holdGet:gate.promise})
    const deviceHead=await device.submit('BATCH-DEVICE-HEAD',{post:'pending',holdGet:gate.promise})
    const pause=await demo.submit('BATCH-PAUSE',{post:'pending'})
    const revoke=await device.submit('BATCH-REVOKE',{post:'pending'})
    const manual=await own.submit('BATCH-MANUAL',{post:'pending',get:'pending'})
    const tail=await own.submit('BATCH-TAIL',{post:'pending'})
    await restart()
    try{
      await until(()=>[head,demoHead,deviceHead].every(row=>v.methods(row).includes('GET')))
      const {snapshotTeams}=await import('../server/team/snapshot.ts')
      const saved=(await snapshotTeams(pool)).data.bridge_out.find(a=>a.id===revoke.id)
      assert.ok(saved)
      for(const value of ['check_device','check_rev','claimed_by',device.session.team.device])
        assert.ok(!JSON.stringify(saved).includes(value))
      await demo.control('pause')
      await owner.call('team',{op:'revoke',id:device.session.team.device})
      await own.send('check',manual)
    }finally{gate.resolve()}
    await until(async()=>(await own.read(tail)).status==='confirmed')
    assert.deepEqual(v.methods(pause),['POST'])
    assert.deepEqual(v.methods(revoke),['POST'])
    assert.deepEqual(v.methods(manual),['POST','GET'])
    assert.equal((await owner.read(revoke)).autoCheck,false)
    v.plans.delete(manual.target)
  })

  await t.test('职责暂停时重启和人工核对都不访问企业端，恢复后只读查询',async()=>{
    const demo=await login()
    await demo.start()
    const action=await demo.submit('PAUSE',{post:'pending'})
    await demo.control('pause')
    await demo.send('check',action,409)
    await restartWithWitness('WITNESS-PAUSE')
    assert.deepEqual(v.methods(action),['POST'])
    await demo.control('resume')
    await until(async()=>(await demo.live()).status==='active')
    await restartWithWitness('WITNESS-UNPAUSED')
    assert.deepEqual(v.methods(action),['POST','GET'])
    assert.equal((await demo.read(action)).status,'confirmed')
  })

  await t.test('旧版中断记录缺查询授权时只能手查，不能重发',async()=>{
    const item=await own.submit('LEGACY',{post:503})
    await pool.query("UPDATE bridge_out SET check_rev=NULL,check_device=NULL,status='sending' WHERE id=$1",[item.id])
    await restartWithWitness('WITNESS-LEGACY')
    const row=await own.read(item)
    assert.equal(row.status,'unknown')
    assert.equal(row.autoCheck,false)
    assert.deepEqual(v.methods(item),['POST'])
    await own.send('approve',row,409)
    assert.equal((await own.send('check',row)).status,'confirmed')
    assert.deepEqual(v.methods(item),['POST','GET'])
  })

  await t.test('工单已送达，API 进程在回执返回前被强制结束，重启后只查原号',async()=>{
    const item=await own.preview('CRASH')
    const gate=Promise.withResolvers<void>()
    v.plans.set(item.target,{holdPost:gate.promise})
    try{await interrupt(item,()=>own.send('approve',item))}
    finally{gate.resolve()}
    await until(async()=>(await own.read(item)).status==='confirmed')
    assert.deepEqual(v.methods(item),['POST','GET'])
    assert.equal((await own.read(item)).receipt,'DONE-CRASH')
  })

  await t.test('在途工单撤权后，迟到响应不能把正文、授权和状态恢复',async()=>{
    const demo=await login()
    await demo.start()
    const item=await demo.preview('REVOKED')
    const gate=Promise.withResolvers<void>()
    v.plans.set(item.target,{holdPost:gate.promise})
    const submitted=demo.send('approve',item)
    try{
      await until(()=>v.actions.has(item.id))
      await demo.control('revoke')
    }finally{gate.resolve();await submitted}
    await restartWithWitness('WITNESS-REVOKED')
    const row=await demo.read(item)
    assert.deepEqual([row.status,row.message,row.autoCheck,row.receipt],['unknown','',false,''])
    await demo.send('check',row,404,{resume:true})
    assert.deepEqual(v.methods(item),['POST'])
  })

  await t.test('仅用报告办理，批准前报告变更要作废，提交后恢复只查原号',async t=>{
    if(!(await own.state()).reports)return t.skip('此平台未提供工作区报告')
    const {WorkFiles}=await import('../server/agent/files.ts')
    const owner=await login({op:'create',actor:'boss',name:'本机资料组',label:'资料复核设备'})
    const {tenant}=await owner.call('team')
    const files=new WorkFiles(pool,{tenant,actor:'boss',rev:owner.session.rev,device:owner.session.team.device})
    const name='测试报告.md'
    const [old]=await files.put(name,Buffer.from('初次版本'))
    const source={name,version:old.version}
    const preview=async(version:string,code=200)=>(await owner.call('bridge',{op:'preview',kind:'ticket_note',
      target:'REPORT',report:{name,version,line:1},message:'已复核本次进度。'},code)).outbox?.[0]
    assert.equal((await owner.call('bridge/reports')).files.length,1)
    assert.equal((await owner.call('bridge/reports',source)).text,'初次版本')
    const stale=await preview(old.version)
    const [fresh]=await files.update(name,old.version,Buffer.from('已复核'))
    await owner.send('approve',stale,409)
    assert.deepEqual(v.methods(stale),[])
    assert.equal((await owner.read(stale)).status,'cancelled')
    await preview(old.version,409)
    v.plans.set('REPORT',{post:'pending'})
    const submitted=await owner.send('approve',await preview(fresh.version))
    await files.update(name,fresh.version,Buffer.from('再次修订'))
    await restartWithWitness('WITNESS-REPORT')
    assert.equal((await owner.read(submitted)).status,'confirmed')
    assert.deepEqual(v.methods(submitted),['POST','GET'])
    assert.equal(JSON.stringify(v.actions.get(submitted.id)).includes(name),false)
  })

  await t.test('回执超出长度、非 JSON 媒体类型或只返回半截时只能保留待核对',async()=>{
    const row=await own.submit('INCOMPLETE',{post:'too-large'})
    assert.equal(row.status,'unknown')
    for(const get of ['wrong-media','partial'] as const){
      v.plans.set(row.target,{get})
      const result=await own.send('check',await own.read(row))
      assert.deepEqual([result.status,result.receipt],['unknown',''])
    }
    assert.deepEqual(v.methods(row),['POST','GET','GET'])
  })
})
