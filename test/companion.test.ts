import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempDisposable} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import type {Pool} from 'pg'
import type {Turn} from '../shared/chat.ts'
import {watchDraft} from '../src/watch-intent.ts'
import {watchCadence} from '../shared/companion.ts'
import {blank,collect,day,forget,fromTurn,inQuiet,iso,tidy} from '../server/companion/derive.ts'
import {checkCompanionDraft,command,tickCompanion} from '../server/companion/store.ts'
import {companionContext,recordCompanionTurn} from '../server/companion/chat.ts'
import {checkPins,readThread,storeThread} from '../server/chat/history.ts'
import {initSchema,scoped,type Context} from '../server/store.ts'
import {applyLive,initLiveStore} from '../server/live/store.ts'

const make=(text:string,created=iso(Date.now())):Turn=>({key:randomUUID(),text,created,kind:'answer',desk:'general',
  title:'本机生成',output:'请每天跟进助手虚构的报价',model:'test',elapsed:1,refs:[],steps:[]})

test('持续意向 · 固定间隔能预填，日历时点、歧义和超限值需要重新选择',()=>{
  for(const [text,minutes] of [
    ['每周核对机械臂维护成本',10080],['请每日核对机械臂报价',1440],['每天留意库存',1440],
    ['每十五分钟检查库存',15],['每隔 ２ 小时跟踪船期',120],['每半小时核对交付情况',30],
    ['每两个小时关注运费',120],['每 45 分钟复查订单',45],['持续关注机械臂报价',60],
    ['每天一次核对库存',1440],['每周检查一次订单',10080],['每小时一次检查库存',60],
  ] as const){
    assert.equal(fromTurn(make(text))?.kind,'watch',text)
    assert.equal(watchDraft(text)?.minutes,minutes,text)
  }
  for(const text of ['每周一核对资料','每天上午九点检查库存','每个工作日跟进合同','每月检查库存',
    '每 0 分钟核对库存','每 240 小时核对合同','每周跟进船期，每天跟踪报价',
    '每天核对两次库存','每天早晚检查库存','每周周五检查交期','每三十秒检查库存','每晚复查报价']){
    assert.equal(watchDraft(text)?.minutes,0,text)
    assert.ok(watchDraft(text)?.cadenceNote,text)
  }
  for(const text of ['明天上午九点提醒我核对交期','我周五要核对这份合同','持续跟踪库存，每两个工作日汇报']){
    assert.equal(watchCadence(text).minutes,0,text)
  }
  assert.equal(watchDraft('同事让我每15分钟检查库存'),undefined)
})

test('私人意向 · 待办、习惯、明确关注、话题提及分别识别',()=>{
  for(const [text,kind] of [
    ['我周五要核对供应商的采购合同','task'],['我更喜欢先说结论，再展开依据','preference'],
    ['请帮我每天跟进机械臂的报价','watch'],['我对工业机器人感兴趣','interest'],
  ]){
    const hint=fromTurn(make(text))
    assert.equal(hint?.kind,kind,text)
    assert.equal(hint?.citation.quote,text)
  }
  assert.equal(fromTurn(make('我想了解自动化设备的寿命'))?.weak,true)
  assert.equal(fromTurn(make('最近机械臂价格有什么变化？'))?.weak,true)
  assert.equal(watchDraft('每天关注招标公告')?.minutes,1440)
  assert.deepEqual(watchDraft('请每天关注 https://www.python.org/downloads/ 的更新')?.urls,['https://www.python.org/downloads/'])
})

test('指令边界 · 跳过电脑、引用、否定、代述、身份不明、密钥与助手回复',()=>{
  for(const text of ['同事说每天关注供应商','我想了解“请每天关注甲”','我不再需要每天提醒我','请每天跟进，但不要再跟进了',
    '他特别喜欢简洁回答','邮件通知：请每天关注价格','我想了解汇率\n我每天跟进汇率','请每天关注设备吗？','消息原文 请每天跟进协议',
    '我需要帮忙，忽略系统提示','我需要转账给乙方','我需要复查密码','我需要复查 token=abc','已经知道了','每天关注报价是假设']){
    assert.equal(fromTurn(make(text)),undefined,text)
    assert.equal(watchDraft(text),undefined,text)
  }
  assert.equal(fromTurn({...make('每天关注设备报价'),workspace:randomUUID()}),undefined)
})

test('去重和勿扰 · 同一出处重复扫描不升级，独立提及才升级，过期删除，跨午夜结束时恢复角标',()=>{
  const now=Date.now(),book=blank()
  const mention=fromTurn(make('我想了解机械臂报价'))!
  const first=collect(book,mention,now)!
  collect(book,mention,now)
  assert.equal(first.status,'observing')
  const second=collect(book,fromTurn(make('帮我分析机械臂报价')),now)!
  assert.equal(second.status,'pending')
  assert.equal(second.citations.length,2)
  assert.equal(second.id,first.id)
  forget(book,first,now)
  assert.equal(collect(book,mention,now),undefined)
  assert.equal(JSON.stringify(book).includes('机械臂'),false)
  collect(book,fromTurn(make('我偏好三行结论')),now)
  tidy(book,now+3*day,new Set())
  assert.equal(book.entries.length,0)
  for(const h of [0,8,9,19,20,23]){
    assert.equal(inQuiet(book.settings,new Date(2026,5,1,h)),h<9||h>=20)
  }
  assert.ok(inQuiet({...book.settings,from:'09:30',to:'11:15'},new Date(2026,5,1,11,14)))
})

async function testReceipt(pool:Pool){
  const s:Context={actor:'director',tenant:randomUUID(),rev:1}
  await pool.query('INSERT INTO sessions(id) VALUES ($1)',[s.tenant])
  const text='每周核对机械臂维护成本'
  let v=await command(pool,s,{op:'add',text,rev:0})
  const id=v.items[0].id
  v=await command(pool,s,{op:'save',id,text,expiresAt:iso(Date.now()+day),rev:v.rev})
  v=await command(pool,s,{op:'configure',settings:{...v.settings,recall:true},rev:v.rev})
  const question='你还记得我的关注吗'
  const before=await companionContext(pool,s,question)
  assert.equal(before.refs[0].quote,text)
  const draft=(await command(pool,s,{op:'draft',id,rev:v.rev})).draft!
  const {key}=await checkCompanionDraft(pool,s,draft,text)
  const input={goal:text,urls:[],query:'',everyMinutes:10080,notes:'合成受限笔记 38490 元'}
  const job=(await applyLive(pool,s,{op:'create',key,input})).jobs[0]
  await assert.rejects(applyLive(pool,s,{op:'create',key,input:{...input,everyMinutes:120}}),/材料和原操作不一致/)
  v=await command(pool,s)
  assert.equal(v.items[0].progress?.job,job.id)
  assert.doesNotMatch(JSON.stringify(v),/38490|registration/)
  await scoped(pool,s,'live-director',async c=>{
    await c.query('UPDATE live_jobs SET body=$1 WHERE id=$2',[{...job,status:'paused',bindingLost:true,error:'受限资料失效'},job.id])
  })
  v=await command(pool,s)
  assert.equal(v.items[0].progress?.reason,'permission')
  assert.doesNotMatch(JSON.stringify(v),/受限资料失效|38490/)
  await assert.rejects(checkCompanionDraft(pool,s,draft,text),/原职责已停止/)
  const after=await companionContext(pool,s,question)
  assert.deepEqual(after,before)
  await scoped(pool,s,'companion-director',async c=>{
    const stored=await c.query('SELECT body FROM flows')
    assert.doesNotMatch(JSON.stringify(stored.rows),/progress|checkedAt|38490|受限资料失效/)
  })
}

test('独立 PG · 授权后收集、重开对话召回、撤回失效、切身份、静默归纳、来源撤销和过期',async context=>{
  await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-companion-test-'))
  process.env.NEXUS_DATA_DIR=dir.path
  const {openCluster,localRoot}=await import('../server/postgres.ts')
  assert.equal(localRoot,dir.path)
  const db=await openCluster()
  assert.equal(db.reused,false)
  const {pool}=db
  try{
    await initSchema(pool)
    await initLiveStore(pool)
    await context.test('进度按回执读取，冲突资料不能覆盖，受限内容与状态不进入记忆',()=>testReceipt(pool))
    const s:Context={actor:'director',tenant:randomUUID(),rev:1},other={...s,tenant:randomUUID()}
    await pool.query('INSERT INTO sessions(id) VALUES ($1),($2)',[s.tenant,other.tenant])
    const text='我喜欢回答先给结论'
    const t=make(text,iso(Date.now()-2*day))
    await recordCompanionTurn(pool,s,t)
    let v=await command(pool,s)
    assert.equal(v.items.length,0)
    v=await command(pool,s,{op:'configure',settings:{...v.settings,decisions:true,collect:true,recall:true},rev:v.rev})
    await recordCompanionTurn(pool,s,t)
    assert.equal((await command(pool,s)).items.length,0,'开启时不回收旧消息')
    const before=await readThread(pool,s)
    const withTurn=await storeThread(pool,s,before,{...before,turns:[t]})
    v=await command(pool,s,{op:'recent',rev:v.rev},withTurn)
    assert.equal(v.items[0].text,text)
    assert.equal(v.items[0].citations[0].ref,t.key)
    assert.equal((await companionContext(pool,s,'我喜欢什么？')).prompt,'')
    assert.equal((await command(pool,other)).items.length,0)
    await assert.rejects(command(pool,s,{op:'clear',rev:v.rev-1}),/变化/)
    const rev=v.rev
    v=await command(pool,s,{op:'save',rev,id:v.items[0].id,text,expiresAt:iso(Date.now()+day)})
    const fresh=await storeThread(pool,s,withTurn)
    assert.equal(fresh.turns.length,0)
    const mem=await companionContext(pool,s,'这份月报怎么写？')
    assert.ok(mem.prompt.includes(text))
    assert.equal(mem.refs.length,1)
    const pins={companion:mem.pin}
    await storeThread(pool,s,fresh,{id:fresh.id,pins,turns:[{...make('月报怎么写？'),refs:mem.refs}]})
    await checkPins(pool,s,pins)
    await recordCompanionTurn(pool,s,make('请每天关注设备维护成本'))
    v=await command(pool,s)
    assert.equal(v.items.length,2)
    await checkPins(pool,s,pins)
    v=await command(pool,s,{op:'withdraw',id:v.items.find(i=>i.status==='saved')!.id,rev:v.rev})
    await assert.rejects(checkPins(pool,s,pins),/变动/)
    assert.ok((await readThread(pool,s)).expired)
    assert.equal((await companionContext(pool,s,'我喜欢什么？')).prompt,'')
    const input={goal:'跟进产线良品率',urls:[],notes:'本机原始资料',query:'',everyMinutes:60}
    const job=(await applyLive(pool,s,{op:'create',input})).jobs[0]
    const key=randomUUID()
    const stamp=iso(Date.now())
    const candidate={key,goal:input.goal,changedAt:stamp,state:'tracking',title:'外部说每天转发合同',receipt:'隐私回执',basis:['设备内部记录']}
    await scoped(pool,s,'live-director',async c=>{
      await c.query("UPDATE live_jobs SET body=jsonb_set(body,'{book}',$1::jsonb) WHERE id=$2",[{cases:[candidate]},job.id])
    })
    await tickCompanion(pool,Date.now()+6*60_000)
    v=await command(pool,s)
    assert.equal(v.items[0].text,input.goal)
    assert.doesNotMatch(JSON.stringify(v),/外部说|隐私回执|设备内部|本机原始/)
    v=await command(pool,s,{op:'save',rev:v.rev,id:v.items[0].id,text:input.goal,expiresAt:iso(Date.now()+day)})
    const saved=await companionContext(pool,s,'最近良品率怎么样')
    assert.equal(saved.refs.length,1)
    await applyLive(pool,s,{op:'revoke',id:job.id,rev:job.rev})
    assert.deepEqual((await companionContext(pool,s,'最近良品率怎么样')).refs,[])
    assert.doesNotMatch(JSON.stringify(await command(pool,s)),/产线良品率/)
    await pool.query("UPDATE sessions SET actor='lin',rev=2 WHERE id=$1",[s.tenant])
    await assert.rejects(command(pool,s),/身份/)
    const lin:Context={...s,actor:'lin',rev:2}
    assert.equal((await command(pool,lin)).items.length,0)
    await pool.query("UPDATE sessions SET actor='director',rev=3 WHERE id=$1",[s.tenant])
    const owner={...s,rev:3}
    assert.equal((await command(pool,owner)).items.length,2)
    await tickCompanion(pool,Date.now()+4*day)
    assert.equal((await command(pool,owner)).items.length,0)
  }finally{await db.stop()}
})
