import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempDisposable} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {directReminder,isCompanionPending,isCompanionScheduled,reminderExpiry,restoredExpiry} from '../shared/companion.ts'
import {blank,collect,day,derive,iso,suggestedReminder,tidy} from '../server/companion/derive.ts'
import {badge,command,tickCompanion} from '../server/companion/store.ts'
import {companionContext} from '../server/companion/chat.ts'
import {initSchema,scoped,type Context} from '../server/store.ts'
import {applyLive,initLiveStore} from '../server/live/store.ts'

const authored=new Date(2026,11,31,16,30).getTime()
const note=(quote:string,at=authored)=>derive({source:'note',ref:randomUUID(),quote,at:iso(at)})
const at=(day:number,hour:number,minute=0)=>iso(new Date(2027,0,day,hour,minute).getTime())

test('对话直接提醒 · 明确本人、单一时点、有效内容才允许直接排期',()=>{
  for(const [text,expected] of [
    ['明天上午9点提醒我核对报价',at(1,9)],['请明天下午三点半提醒我核对报价。',at(1,15,30)],
    ['请在明天 14:20 提醒我核对报价',at(1,14,20)],['提醒我下周一上午十点复核合同',at(4,10)],
    ['明早七点，提醒我核对交期',at(1,7)],
    ['明天9:00提醒我登录网页',at(1,9)],['明天上午九点提醒我上传报价',at(1,9)],
  ])assert.equal(directReminder(text,authored),expected,text)
  for(const text of [
    '我明天上午9点要核对报价','帮我明天上午9点查询报价','假设明天上午9点提醒我核对报价',
    '同事说，明天上午9点提醒我核对报价','“明天上午9点提醒我核对报价”','明天上午9点提醒我核对报价吗？',
    '明天上午9点提醒我核对报价，如果有空','明天上午9点提醒我核对密码','明天上午9点提醒我核对报价或取消',
    '明天9点提醒我核对报价','明天上午9点左右提醒我核对报价','今天上午9点提醒我核对报价',
    '明天上午9点和10点提醒我核对报价','每天上午9点提醒我核对报价','明天上午17点提醒我核对报价',
    '明天9:00提醒我登录网页 密码123456','明天9:00提醒我登录 www.example.org',
    '明天上午九点提醒我上传报价到 a@example.org','明天上午九点提醒我发给 13800000000',
    '明天9:00提醒我使用 API_KEY=example 登录','明天9:00提醒我登录会议号123456789',
    '明天上午九点提醒我上传报价\n','明天上午九点提醒我执行命令 sudo echo',
    '明天上午9点提醒我核对报价，后天上午10点提醒我办结','明天上午9点提醒我核对报价是假设',
  ])assert.equal(directReminder(text,authored),undefined,text)
})

test('收件箱 · 明确约定只预填时间，依据发言日解析，跨年、周次与过期不漂移',()=>{
  for(const [line,expected] of [
    ['我明天上午九点要核对船期',at(1,9)],
    ['请明天下午三点半提醒我复核合同',at(1,15,30)],
    ['明天 14:20 提醒我核对付款日期',at(1,14,20)],
    ['我会在下周一上午10点核对材料',at(4,10)],
    ['我后天上午9点复查停机时长',at(2,9)],
    ['明早七点提醒我核对交期',at(1,7)],
    ['我明晚八点要核对当前报价',at(1,20)],
    ['我会明天下午15点检查清单',at(1,15)],
    ['明天9:00提醒我登录网页',at(1,9)],['明天上午九点提醒我上传报价',at(1,9)],
  ]){
    const hint=note(line)
    assert.equal(hint?.kind,'task',line)
    const item=collect(blank(),hint,authored)!
    assert.equal(item.remindAt,undefined,'提及时间不会自动排期')
    assert.equal(item.citations[0].quote,line)
    assert.equal(suggestedReminder(item,authored),expected)
    assert.equal(suggestedReminder(item,Date.parse(expected)-1),expected)
    assert.equal(suggestedReminder(item,Date.parse(expected)),undefined,'过了时间不能挪到第二天')
    assert.equal(suggestedReminder({...item,text:'我明天下午三点要复核报价'},authored),undefined)
  }
})

test('收件箱 · 旁人、转述、假设、否定、敏感信息、时间歧义均不预填',()=>{
  for(const text of [
    '同事说我明天9点要核对报价','他明天9点要核对报价','请明天9点提醒我核对密码',
    '明天9:00提醒我核对密码：123456','小张：明天9:00提醒我核对运价','明天9:00提醒我登录网页 密码123456',
    '明天9:00提醒我上传报价到 a@example.org','我会登录网页','我明天上午九点要上传报价',
    '明天9:00提醒我核对供应商，取消提醒','假如提价了，明天下午3点提醒我核价','我明天9点不要核对运价',
  ])assert.equal(note(text),undefined,text)
  for(const text of [
    '我会明天9点或后天10点核对船期','我会明天下午三点左右核对船期','我会明天9点前核对合同',
    '我会明天下午三点到四点检查合同','我会明天25点跟进报价','我会明天10点60分检查合同',
    '提醒我明天核对库存','我会明天9点和10点核对船期','我会每周五9点复核合同',
    '我明天下午三点前要核对船期','我会明天上午17点核对报价','明晚九点半以后提醒我核对运价',
    '我会明天晚上十一点或明早七点核价','我会明天中午九点核对合同','我会明早十五点检查交期',
    '我会明天下午三点多核对合同','我会明天9点后复核报价','我会明天9点一刻复核报价',
  ]){
    const hint=note(text)
    if(hint)assert.equal(suggestedReminder(collect(blank(),hint,authored)!,authored),undefined,text)
  }
})

test('勿扰时段 · 只提示明确预约并到点的提醒，建议时刻不算预约',()=>{
  const item=collect(blank(),note('明早七点，提醒我核对交期'),authored)!
  const early=Date.parse(at(1,7))
  const scheduled={...item,remindAt:iso(early)}
  assert.equal(isCompanionPending({...item,suggestedAt:iso(early)},early,true),false)
  assert.equal(isCompanionPending(scheduled,early-1,true),false)
  assert.equal(isCompanionPending(scheduled,early,true),true)
  assert.equal(isCompanionPending({...scheduled,status:'saved'},early,true),false)
  assert.equal(isCompanionPending(scheduled,Date.parse(item.expiresAt),true),false)
  assert.equal(isCompanionPending(item,early,false),true)
})

test('收件箱 · 原条目只在一个队列，按时恢复且不越过原文保留期',()=>{
  const item=collect(blank(),note('我会核对运价'),authored)!
  const due=authored+day
  assert.ok(isCompanionPending(item,authored))
  assert.equal(reminderExpiry(item,due),Date.parse(item.expiresAt))
  const scheduled={...item,remindAt:iso(due)}
  assert.ok(isCompanionScheduled(scheduled,due-1))
  assert.equal(isCompanionPending(scheduled,due-1),false)
  assert.equal(isCompanionScheduled(scheduled,due),false)
  assert.equal(isCompanionPending(scheduled,due),true)
  assert.equal(isCompanionPending(scheduled,Date.parse(item.expiresAt)),false)
  assert.equal(isCompanionScheduled({...scheduled,expiresAt:iso(authored)},authored),false)
  assert.equal(isCompanionPending({...scheduled,status:'saved'},due),false)
  const book=blank()
  book.entries=[scheduled]
  tidy(book,Date.parse(item.expiresAt),new Set())
  assert.equal(book.entries.length,0)
})

test('收件箱 · 独立 PostgreSQL 持久排期、静默、去重、改期冲突、取消、授权隔离与清理',async()=>{
  await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-companion-reminder-'))
  process.env.NEXUS_DATA_DIR=dir.path
  const {openCluster,localRoot}=await import('../server/postgres.ts')
  assert.equal(localRoot,dir.path)
  const db=await openCluster()
  assert.equal(db.reused,false)
  const {pool}=db
  try{
    await initSchema(pool)
    await initLiveStore(pool)
    const s:Context={actor:'director',tenant:randomUUID(),rev:1},other={...s,tenant:randomUUID()}
    await pool.query('INSERT INTO sessions(id) VALUES ($1),($2)',[s.tenant,other.tenant])
    const text='明天上午九点提醒我跟进交期'
    const now=Date.now()
    let v=await command(pool,s,{op:'add',rev:0,text},undefined,now)
    const id=v.items[0].id,original=v.items[0].expiresAt
    v=await command(pool,s,{op:'configure',rev:v.rev,settings:{...v.settings,recall:true,quiet:false}})
    const schedule=(t:number)=>({op:'remind' as const,id,remindAt:iso(t),rev:v.rev,expiresAt:iso(reminderExpiry(v.items[0],t))})
    assert.equal((await badge(pool,s)).count,1)
    for(const invalid of [schedule(now-1),schedule(now+31*day),{...schedule(now+2*day),expiresAt:iso(now+6*day)}]){
      await assert.rejects(command(pool,s,invalid),{statusCode:422})
    }
    const reminder=schedule(now+7*day)
    const old=v.rev
    v=await command(pool,s,reminder)
    assert.equal(v.rev,old+1)
    assert.equal(v.items[0].expiresAt,iso(now+8*day))
    assert.deepEqual(await badge(pool,s),{count:0})
    assert.deepEqual((await command(pool,other)).items,[])
    await assert.rejects(command(pool,other,{...reminder,rev:0}),{statusCode:409})
    await assert.rejects(command(pool,s,reminder),{statusCode:409})
    assert.equal((await companionContext(pool,s,'我还有什么任务？')).prompt,'')
    v=await command(pool,s,{op:'add',rev:v.rev,text})
    assert.equal(v.items.length,1)
    assert.equal(v.items[0].id,id)
    assert.equal(v.items[0].remindAt,reminder.remindAt)
    assert.equal(v.items[0].citations.length,2)
    const stale=v.rev
    v=await command(pool,s,schedule(now+5*day))
    assert.equal(v.items[0].expiresAt,iso(now+6*day))
    await assert.rejects(command(pool,s,{op:'unschedule',id,rev:stale}),{statusCode:409})
    v=await command(pool,s,{op:'unschedule',id,rev:v.rev})
    assert.equal(v.items[0].expiresAt,original)
    assert.equal(v.items[0].remindAt,undefined)
    assert.equal((await badge(pool,s)).count,1)
    const beforeRace=v.rev
    const requests=await Promise.allSettled([command(pool,s,schedule(now+4*day)),command(pool,s,schedule(now+6*day))])
    assert.equal(requests.filter(r=>r.status==='fulfilled').length,1)
    assert.equal(requests.find(r=>r.status==='rejected')?.reason.statusCode,409)
    v=await command(pool,s)
    assert.equal(v.rev,beforeRace+1)
    assert.equal(v.items.length,1)
    v=await command(pool,s,schedule(now+5*day))
    assert.equal(restoredExpiry(v.items[0],now+4*day),now+5*day)
    assert.deepEqual(await badge(pool,s,now+5*day-1),{count:0})
    assert.deepEqual(await badge(pool,s,now+5*day),{count:1})
    assert.deepEqual(await badge(pool,s,now+5*day+1000),{count:1})
    const due=await command(pool,s,undefined,undefined,now+5*day)
    assert.equal(due.rev,v.rev,'进出提醒时间不创建新记录')
    assert.equal(due.items[0].remindAt,iso(now+5*day))
    assert.equal(due.items.length,1)
    await tickCompanion(pool,now+6*day)
    assert.deepEqual((await command(pool,s)).items,[])
    await assert.rejects(command(pool,s,{op:'unschedule',id,rev:v.rev}),{statusCode:409})

    v=await command(pool,s)
    v=await command(pool,s,{op:'add',rev:v.rev,text:'我想了解设备价格'})
    await assert.rejects(command(pool,s,{...schedule(now+day),id:v.items[0].id}),{statusCode:422})
    v=await command(pool,s,{op:'add',rev:v.rev,text:'我会复核成本清单'})
    const task=v.items[0]
    v=await command(pool,s,{...schedule(now+day),id:task.id})
    v=await command(pool,s,{op:'save',id:task.id,text:task.text,rev:v.rev,expiresAt:iso(now+day)})
    assert.equal(v.items[0].remindAt,undefined)
    await assert.rejects(command(pool,s,{...schedule(now+day),id:task.id}),{statusCode:422})
    v=await command(pool,s,{op:'withdraw',id:task.id,rev:v.rev})
    assert.equal(v.items[0].remindAt,undefined)
    v=await command(pool,s,{...schedule(now+day),id:task.id})
    v=await command(pool,s,{op:'forget',id:task.id,rev:v.rev})
    await assert.rejects(command(pool,s,{op:'add',text:task.text,rev:v.rev}),{statusCode:422})
    assert.equal(JSON.stringify(v).includes(task.text),false)

    const input={goal:'核对供应商到货记录',urls:[],notes:'未授权的原始资料',query:'',everyMinutes:60}
    const job=(await applyLive(pool,s,{op:'create',input})).jobs[0]
    const accepted={key:randomUUID(),goal:input.goal,changedAt:iso(Date.now()),state:'tracking',receipt:'私有凭证'}
    await scoped(pool,s,'live-director',c=>c.query("UPDATE live_jobs SET body=jsonb_set(body,'{book}',$1::jsonb) WHERE id=$2",[{cases:[accepted]},job.id]))
    v=await command(pool,s,{op:'recent',rev:v.rev},{id:'',rev:0,turns:[]})
    assert.equal(v.items[0].kind,'decision')
    v=await command(pool,s,{...schedule(now+day),id:v.items[0].id})
    assert.doesNotMatch(JSON.stringify(v),/未授权的原始资料|私有凭证/)
    await applyLive(pool,s,{op:'revoke',id:job.id,rev:job.rev})
    assert.equal((await badge(pool,s,now+day)).count,0)
    assert.equal((await command(pool,s)).items.some(i=>i.remindAt),false)

    // A reminder survives a real PostgreSQL restart, not a browser timer.
    v=await command(pool,s)
    v=await command(pool,s,{op:'configure',rev:v.rev,settings:{...v.settings,quiet:true,from:'20:00',to:'09:00'}})
    v=await command(pool,s,{op:'add',rev:v.rev,text:'我会复核生产计划'})
    const lastId=v.items[0].id,clock=new Date(now)
    clock.setDate(clock.getDate()+1)
    clock.setHours(7,0,0,0)
    v=await command(pool,s,{...schedule(+clock),id:lastId})
    await db.stop()
    const restarted=await openCluster()
    try{
      const before=await command(restarted.pool,s,undefined,undefined,+clock-1)
      assert.equal(before.rev,v.rev)
      assert.ok(before.items.some(i=>i.id===lastId&&isCompanionScheduled(i,+clock-1)))
      const after=await command(restarted.pool,s,undefined,undefined,+clock)
      assert.equal(after.rev,v.rev)
      assert.ok(after.quiet&&after.items.some(i=>i.id===lastId&&isCompanionPending(i,+clock)))
      assert.deepEqual(await badge(restarted.pool,s,+clock-1),{count:0})
      assert.deepEqual(await badge(restarted.pool,s,+clock),{count:1})
      assert.deepEqual(await badge(restarted.pool,s,+clock+2*3_600_000),{count:1})
      await command(restarted.pool,s,{op:'clear',rev:after.rev})
      assert.deepEqual(await badge(restarted.pool,s,+clock+60_000),{count:0})
    }finally{await restarted.stop()}
  }finally{await db.stop()}
})
