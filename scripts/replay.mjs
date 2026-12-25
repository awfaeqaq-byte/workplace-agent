#!/usr/bin/env node
// This file is deliberately plain JS so Windows hosts with Node 18 can start
// the packaged runtime before importing any of the application's TypeScript.
import assert from 'node:assert/strict'
import {ready,relaunch} from './runtime.mjs'
import {existsSync} from 'node:fs'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {basename, dirname, join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'

const entry=fileURLToPath(import.meta.url)
const commands=new Map([
  ['demo',['远川设备跟进',demo]],
  ['trace',['客户证据、触发原因与交期交付',trace]],
  ['continuity',['提前回调、原预约与提醒恢复',continuity]],
  ['pricing',['运价核实',pricing]],
  ['quote-wake',['报价订阅与唤醒',wake]],
  ['contracts',['OA-17 申请与移交',contracts]],
  ['meeting',['交期评审',meeting]],
  ['market',['五区汇总与展会复查',market]],
])
const usage='node scripts/replay.mjs <'+[...commands.keys(),'all'].join('|')+'> [--json]'

// Reuse the real route handlers, cookies, projections, transaction scopes and
// worker. Fastify inject does not bind an HTTP port. PostgreSQL alone listens
// on its temporary loopback port, with a new generated password per invocation.
async function withServer(run) {
  const parent=resolve(tmpdir())
  const folder=await mkdtemp(join(parent,'nexus-replay-'))
  const previous={NEXUS_DATA_DIR:process.env.NEXUS_DATA_DIR,NEXUS_LOCAL_REVIEW:process.env.NEXUS_LOCAL_REVIEW}
  process.env.NEXUS_DATA_DIR=folder
  process.env.NEXUS_LOCAL_REVIEW='0'
  let app,db,stopping=false
  const cancel=()=>{stopping=true}
  for(const signal of ['SIGINT','SIGTERM'])process.on(signal,cancel)
  const check=()=>{if(stopping)throw Error('已停止本次离线回放')}
  async function close() {
    try {if(app)await app.close()}
    finally {
      app=null
      if(db)await db.stop()
      db=null
    }
  }
  try {
    const {openCluster,localRoot}=await import('../server/postgres.ts')
    const {initSchema}=await import('../server/store.ts')
    const {createApi}=await import('../server/api.ts')
    const {workOnce}=await import('../server/runner.ts')
    assert.equal(localRoot,folder,'隔离目录不匹配，停止回放')
    async function open() {
      check()
      const own=await openCluster()
      assert.equal(own.reused,false,'临时库已有其他进程，停止回放')
      db=own
      await initSchema(db.pool)
      app=await createApi(db.pool,0)
    }
    await open()
    async function newSession() {
      const cookies={}
      const request=async(path,payload,expected=200)=>{
        check()
        const res=await app.inject({url:'/v1/'+path,method:payload?'POST':'GET',
          cookies,...(payload?{payload,headers:{'content-type':'application/json'}}:{})})
        assert.equal(res.statusCode,expected,path+' HTTP '+res.statusCode+'，预期 '+expected)
        for(const cookie of res.cookies)cookies[cookie.name]=cookie.value
        const body=res.json()
        if(expected===404)assert.deepEqual(body,{})
        return body
      }
      const {actor}=await request('session')
      assert.equal(actor,'director')
      // Wake workers only when a scenario delivers an event or advances time.
      // Exactly one of the two competing claims may consume the current task.
      async function sales(op,fields={}) {
        let v=await request('sales')
        if(op) {
          await request('sales/commands',{op,...fields,generation:v.generation,revision:v.rev})
          v=await request('sales')
        }
        if(v.waitingWorker) {
          const workers=await Promise.all(['A','B'].map(id=>workOnce(db.pool,'Replay '+id)))
          assert.equal(workers.filter(Boolean).length,1,'同一轮必须由一个 Worker 完成')
          v=await request('sales')
        }
        assert.ok(!v.waitingWorker,'存在未处理的触发')
        return v
      }
      await sales()
      async function flow(name,cmd,expected=200) {
        const path='flows/'+name
        const current=await request(path)
        if(!cmd)return current.data
        await request(path+'/command',{rev:current.rev,cmd},expected)
        return (await request(path)).data
      }
      const as=actor=>request('demo/actor',{actor})
      const restart=async()=>{
        const before=await request('session')
        await close()
        await open()
        const after=await request('session')
        assert.deepEqual([after.actor,after.rev],[before.actor,before.rev])
      }
      return {request,as,sales,flow,restart}
    }
    await run(newSession)
  } finally {
    try {
      await close()
      // Only remove the specific directory allocated above, after our server
      // is closed and the private cluster's postmaster has exited.
      assert.equal(dirname(folder),parent)
      assert.match(basename(folder),/^nexus-replay-[A-Za-z0-9]{6}$/)
      if(existsSync(join(folder,'pgdata','postmaster.pid')))throw Error('临时库仍在运行，已保留 '+folder)
      await rm(folder,{recursive:true,maxRetries:5,retryDelay:200})
    } finally {
      for(const signal of ['SIGINT','SIGTERM'])process.off(signal,cancel)
      for(const [key,value] of Object.entries(previous)) {
        if(value===undefined)delete process.env[key]
        else process.env[key]=value
      }
    }
  }
}

const sale=v=>{
  if(v.redacted)return {status:v.status,redacted:true,reason:v.reason}
  const round=v.activity.find(a=>a.kind==='round')?.extra
  const tools=round?.tools.map(t=>t.tool)??[]
  return {
    caseId:v.caseId, at:v.at, runs:v.runs, status:v.status,
    evidence:v.result.evidence.map(e=>e.id), triggers:round?.triggers,
    inquiryRead:tools.includes('readOwn(inquiry)'), saveDraft:tools.includes('saveDraft'),
    draftId:v.draft?.id??null, dueAt:v.nextReviewAt, reason:v.result.reason,
  }
}
const reset=(api,scenario)=>api.sales('reset',{scenario})
const monday=v=>{
  assert.deepEqual([v.status,v.at,v.runs,v.nextReviewAt,v.draft],['waiting',1022,1,1980,null])
  assert.deepEqual(sale(v).evidence,['N8','C17'])
}
async function demo(api,log) {
  const first=await api.sales()
  monday(first)
  log('周一 17:02 · 缺询价，预约次日九点',sale(first))
  await api.restart()
  const recovered=await api.sales()
  assert.deepEqual(sale(recovered),sale(first))
  assert.equal(recovered.generation,first.generation)
  log('数据库与接口重启 · 沿用原事项',{caseId:recovered.caseId,rev:recovered.rev,nextReviewAt:recovered.nextReviewUtc})
  const poll=await api.sales('poll')
  assert.deepEqual([poll.at,poll.runs,poll.draft],[1975,1,null])
  log('周二 08:55 · 公告未变，保留原预约',sale(poll))
  const due=await api.sales('due')
  assert.deepEqual([due.at,due.status,due.runs,due.nextReviewAt],[1980,'review',2,null])
  assert.deepEqual(sale(due).triggers.toSorted(),['询价回调','到期复查'].toSorted())
  assert.deepEqual(sale(due).evidence,['N8','C17','Q17'])
  log('周二 09:00 · 回调与到期合并',sale(due))
  const again=await api.sales('callback')
  assert.equal(again.runs,due.runs)
  assert.deepEqual(again.draft,due.draft)
  await api.as('lin')
  const draft=await api.request('drafts/'+due.generation+'/'+due.draft.id)
  assert.match(draft.content,/二号线输送机/)
  log('回调重放 · 林岚仍只有原私稿',{runs:again.runs,id:draft.id,version:draft.version,content:draft.content})
  await api.as('zhou')
  await api.request('drafts/'+due.generation+'/'+due.draft.id,undefined,404)
  log('主管无权读取正文',{http:404})
}

async function trace(api,log) {
  for(const [scenario,status,read,write] of [
    ['normal','review',true,true],['missing','waiting',false,false],['namesake','silent',false,false],
    ['wrong','waiting',true,false],['noDraft','review',true,false],
  ]) {
    await reset(api,scenario)
    const v=await api.sales('due'), result=sale(v)
    assert.deepEqual([v.status,result.inquiryRead,result.saveDraft,!!v.draft],[status,read,write,write])
    if(status==='review')assert.ok(v.result.suggestion)
    if(scenario==='wrong')assert.equal(v.result.evidence.at(-1).confirmed,false)
    if(!read)assert.ok(!result.evidence.includes('Q17'))
    log('H3a · '+scenario,{...result,suggestion:v.result.suggestion})
  }
  for(const [label,op,scenario] of [
    ['未到期','poll','normal'],['仅回调','callback','normal'],['仅到期','timer','normal'],
    ['同时到达','due','normal'],['到期前撤权','due','revoked'],
  ]) {
    const first=await reset(api,scenario)
    monday(first)
    const v=await api.sales(op)
    if(scenario==='revoked') {
      assert.equal(v.status,'stopped')
      await api.request('sales/commands',{op,generation:v.generation,revision:v.rev},409)
      assert.equal((await api.sales('restore')).status,'stopped')
      log('R3a · '+label,{...sale(v),replayHttp:409,afterRestore:'stopped'})
      continue
    }
    const again=await api.sales(op)
    assert.equal(v.runs,op==='poll'?1:2)
    assert.equal(again.runs,v.runs)
    assert.deepEqual(again.draft,v.draft)
    assert.equal(!!v.draft,op!=='poll')
    log('R3a · '+label,{...sale(v),afterReplay:again.runs})
  }
  await delivery(api,log,'标准交付','standard',true,true,'draft',null)
  await delivery(api,log,'仅禁分享','standard',false,true,'waiting','13:30',true)
  await delivery(api,log,'仅禁拟稿','standard',true,false,'received',null)
  await delivery(api,log,'禁分享且无更正','noCorrection',false,true,'waiting','14:30')
}

async function continuity(api,log) {
  for(const [scenario,label,status,runs,next] of [
    ['noDraft','仅有建议','review',2,null],
    ['corrected','品名更正','review',3,null],
    ['wrong','品名仍不匹配','waiting',3,3420],
  ]) {
    const first=await reset(api,scenario)
    monday(first)
    const early=await api.sales('early')
    assert.deepEqual([early.at,early.runs,early.nextReviewAt],[1978,2,scenario==='noDraft'?null:1980])
    const due=await api.sales(scenario==='noDraft'?'due':'timer')
    assert.deepEqual([due.status,due.runs,due.nextReviewAt,!!due.draft],[status,runs,next,scenario==='corrected'])
    if(runs===3)assert.deepEqual(sale(due).triggers,['到期复查'])
    log('R3b · '+label,{'08:58':sale(early),'09:00':sale(due)})
  }
  await delivery(api,log,'其他人更正无效','other',false,false,'waiting','14:30')
  await api.restart()
  const previous=await api.flow('meeting')
  assert.equal(previous.notifiedAt,'周二 14:30')
  await api.flow('meeting',{op:'clock',time:'14:35'})
  const shared=await api.flow('meeting',{op:'grant',field:'disclose',enabled:true})
  assert.equal(shared.notifiedAt,previous.notifiedAt)
  assert.equal(shared.sales.status,'received')
  assert.equal(shared.sales.sent,false)
  log('重启后 14:35 · 恢复分享，仅收到意见',{notifiedAt:shared.notifiedAt,status:shared.sales.status,sent:shared.sales.sent})
  await api.flow('meeting',{op:'revoke'})
  await api.restart()
  const revoked=await api.flow('meeting')
  assert.equal(revoked.revoked,true)
  await api.flow('meeting',{op:'clock',time:'14:35'},409)
  log('再次重启 · 撤权保持生效',{revoked:revoked.revoked,replayHttp:409})
}

const meetingStart=(api,sample,fields={})=>api.flow('meeting',
  {op:'start',sample,sales:true,legal:true,consent:true,closed:true,...fields})
async function approve(api) {
  await api.as('legal')
  const {document}=await api.flow('meeting')
  await api.flow('meeting',{op:'approve',document})
  await api.as('director')
}
async function delivery(api,log,label,sample,disclose,draft,status,expected,restart=false) {
  const opened=await meetingStart(api,sample)
  for(const [field,enabled] of Object.entries({disclose,draft})) {
    if(!enabled)await api.flow('meeting',{op:'grant',field,enabled})
  }
  await approve(api)
  const added={}
  let prior
  for(const time of ['13:30','14:30']) {
    if(time==='14:30'&&restart)await api.restart()
    const v=await api.flow('meeting',{op:'clock',time})
    assert.deepEqual([v.legal.status,v.sales.status,v.sales.sent],['approved',status,false])
    const fresh=v.notifiedAt&&v.notifiedAt!==prior
    added[time]=fresh?v.legal.task.owner:null
    assert.equal(added[time],time===expected?'许宁':null)
    prior=v.notifiedAt
  }
  log('A7a · '+label,{due:opened.legal.task.due,status,newReminders:added,sent:false})
}
async function meeting(api,log) {
  const start=await meetingStart(api,'standard',{closed:false})
  assert.equal(start.lines.length,0)
  for(let i=1;i<=4;i++) {
    const heard=await api.flow('meeting',{op:'advance'})
    assert.equal(heard.lines.length,i)
    assert.equal(heard.legal,undefined)
  }
  await api.flow('meeting',{op:'finish'})
  const redelivered=await api.flow('meeting',{op:'redeliver'})
  assert.equal(redelivered.duplicates,1)
  assert.equal(redelivered.lines.length,4)
  assert.deepEqual(redelivered.legal.task.evidence,['T2','T3'])
  assert.match(redelivered.legal.task.due,/T14:00/)
  log('H7 · 散会后按承诺人更正期限',{legal:{task:redelivered.legal.task},sales:redelivered.sales,duplicates:redelivered.duplicates})
  const hidden=await api.flow('meeting',{op:'grant',field:'readContract',enabled:false})
  assert.equal(hidden.legal.status,'needsContract')
  const due=await api.flow('meeting',{op:'clock',time:'13:30'})
  assert.equal(due.notifiedAt,'周二 13:30')
  log('A7 · 未获合同查阅权',{status:due.legal.status,remind:due.legal.task.owner,sales:due.sales.status})
  for(const sample of ['other','unrelated','uncertain']) {
    const v=await meetingStart(api,sample)
    if(sample==='uncertain')assert.equal(v.legal.task,undefined)
    else assert.equal(v.legal.task.due.slice(11,16),sample==='other'?'15:00':'14:00')
    log('H7 · '+sample,{legal:{task:v.legal.task,status:v.legal.status},sent:v.sales.sent})
  }
  const denied=await meetingStart(api,'standard',{consent:false})
  assert.equal(denied.lines.length,0)
  log('R9 · 未取得主持人许可',{lines:denied.lines.length,status:denied.legal.status})
  await meetingStart(api,'standard')
  await approve(api)
  await api.flow('meeting',{op:'amend',stage:'draft'})
  const changed=await api.flow('meeting',{op:'amend',stage:'effective'})
  assert.equal(changed.sales.draft,undefined)
  await approve(api)
  await api.as('lin')
  const result=await api.flow('meeting')
  assert.equal('legal' in result,false)
  assert.equal(result.sales.sent,false)
  assert.match(result.sales.draft,/第一批安排不变/)
  log('A3 · 新版生效后法务重核',{document:result.draftFor,sales:result.sales})
}

async function pricing(api,log) {
  for(const [mode,label,status] of [
    ['base','乙线浮动','verified'],['swap','互换条款','verified'],
    ['neither','两线锁价','skip'],['wait','缺原通知','wait'],
    ['late','十点生效','wait'],['delay','推迟交付','verified'],
    ['edit','条款更新','recheck'],['revoked','投递前撤权','stop'],
  ]) {
    const v=await api.flow('pricing',{op:'sample',mode})
    if(v.stopped) {
      assert.equal(status,'stop')
      assert.equal(v.decision,undefined)
      log('O1a · '+label,{status:'stop',reason:v.reason})
      continue
    }
    const d=v.decision
    assert.equal(d.status,status)
    assert.equal(d.sendQuote,false)
    if(status==='verified') {
      assert.deepEqual([d.lane,d.margin,d.delta,d.externalReads,d.notify],
        [mode==='swap'?'甲':'乙',800,400,1,mode==='delay'?'digest':'owner'])
    }
    if(status==='wait')assert.equal(d.reviewAt,510)
    if(mode==='neither')assert.equal(d.externalReads,0)
    log('O1a · '+label,d)
    if(mode==='edit') {
      const updated=await api.flow('pricing',{op:'refresh'})
      assert.equal(updated.decision.status,'skip')
      log('重查条款 · 旧试算失效',updated.decision)
    }
  }
}
async function wake(api,log) {
  const wait=()=>api.flow('pricing',{op:'sample',mode:'wait'})
  const fire=(event,code)=>api.flow('pricing',{op:'wake',event},code)
  const v=await wait()
  assert.deepEqual([v.queue.revision,v.queue.reviewAt],[4,510])
  log('07:20 · 登记报价复查',v.queue)
  const merged=await fire('same')
  assert.equal(merged.queue.runs,1)
  assert.equal(merged.queue.reviewAt,null)
  assert.equal(merged.decision.draft,true)
  assert.deepEqual(await fire('same'),merged)
  assert.deepEqual(await fire('due'),merged)
  log('08:10 · 同轮合并，回调重放和迟到定时器不重复',{queue:merged.queue,decision:merged.decision})
  await wait()
  const partial=await fire('internal')
  assert.equal(partial.queue.reviewAt,510)
  const full=await fire('vendor')
  assert.equal(full.queue.runs,1)
  log('仅 K9 先到，再补 S8',{pending:partial.queue.pending,status:full.decision.status,runs:full.queue.runs})
  await wait()
  const narrow=await fire('narrow')
  assert.deepEqual(narrow.queue.scope,['甲'])
  assert.deepEqual([narrow.queue.revision,narrow.queue.reviewAt,narrow.decision.draft],[5,null,false])
  assert.deepEqual(await fire('same'),narrow)
  log('同时缩至甲线 · 旧回调无效',narrow.queue)
  await wait()
  const due=await fire('due')
  assert.equal(due.decision.status,'ask')
  log('08:30 · 缺少两份一致的依据',due.decision)
  await wait()
  const stop=await fire('off')
  assert.equal(stop.stopped,true)
  await fire('same',409)
  log('林岚叫停 · 旧回调被拒',{stopped:stop.stopped,replayHttp:409})
}

async function contracts(api,log) {
  const {workflow}=await import('../server/flows/oa.ts')
  const event={eventId:'oa-in-001',caseId:'OA-17',revision:1,customerId:'C-042',requestedDays:90}
  const path='cases/OA-17'
  const steps=path+'/steps'
  const received=await api.request('events',event,202)
  assert.deepEqual(await api.request('events',event,202),received)
  await api.request('events',{...event,requestedDays:60},409)
  log('J5a · 受理申请',{...received,http:202,replayHttp:202,conflictHttp:409})
  let revision=1
  let approved
  for(const [op,actor,label] of workflow) {
    const cmd={key:op+'-1',op,expectedRevision:revision,artifactRevision:event.revision}
    if(op==='approve') {
      await api.as('lin')
      const v=await api.request(path)
      assert.deepEqual([v.caseRevision,v.requestedDays,v.adviceDays],[6,90,60])
      await api.as('status')
      const limited=await api.request(path)
      assert.deepEqual(limited,{status:'已核查'})
      await api.request(steps,cmd,403)
      await api.as('guest')
      await api.request(path,undefined,404)
      log('工单第六次修订 · 按身份过滤',{requestedDays:v.requestedDays,adviceDays:v.adviceDays,limited,denied:403,hidden:404})
    }
    await api.as(actor)
    if(op==='approve') {
      await api.request(steps,{...cmd,artifactRevision:2},409)
      approved=cmd
    }
    const receipt=await api.request(steps,cmd)
    assert.equal(receipt.caseRevision,++revision)
    assert.equal(receipt.artifactRevision,event.revision)
    log(label,receipt)
    if(op==='transfer') {
      await api.as('approver')
      const replay=await api.request(steps,approved)
      const current=await api.request(path)
      assert.deepEqual([replay.caseRevision,current.caseRevision],[7,8])
      await api.request(steps,{...approved,artifactRevision:2},409)
      log('审批重投 · 返回原签收',{replay:replay.caseRevision,current:current.caseRevision,changedBody:409})
    }
  }
  const current=await api.request(path)
  assert.equal(current.owner,'陈远')
  await api.as('lin')
  await api.request(path,undefined,404)
  log('移交后原负责人失去查阅权',{owner:current.owner,caseRevision:current.caseRevision,oldOwnerHttp:404})
}

async function market(api,log) {
  const run=(op,fields={},code)=>api.flow('market',{op,...fields},code)
  for(const [mode,decision] of [['event','wait'],['organic','verify'],['base','check_other_regions'],
    ['incomplete','incomplete'],['tie','hold'],['empty','hold']]) {
    const v=await run('sample',{mode})
    assert.equal(v.result.decision,decision)
    if(['event','organic','base'].includes(mode))assert.deepEqual(v.result.sharePct,[10,12.5,20])
    log('A4 · '+mode,{region:v.result.region,sharePct:v.result.sharePct,nextDay:v.result.nextDay,
      decision,title:v.result.title,tagsComplete:v.rows.every(r=>r.tagged!==null)})
  }
  // The renamed-region counterexample uses the same ranker imported by the
  // market flow. The application UI only offers the six fixed samples above.
  const {marketScenario,inspectMarket}=await import('../server/reference/market.mjs')
  const renamed=marketScenario('event')
  renamed.rows[0].region='南区'
  const region=inspectMarket(renamed)
  assert.deepEqual([region.region,region.nextDay],['南区',30])
  log('同样三季数据 · 更名后重新选区',{region:region.region,nextDay:region.nextDay})
  for(const [converted,result] of [[14,'verify'],[7,'close'],[8,'verify']]) {
    await run('sample',{mode:'event'})
    const review=await run('review',{day:30,total:35,converted,callback:true})
    assert.equal(review.fair.current.decision,result)
    assert.equal(review.fair.current.coalesced,true)
    const again=await run('replay')
    assert.equal(again.fair.delivered,review.fair.delivered)
    log('A5 · 第 30 天，'+converted+' 条转化',{reviewFair:review.fair.current.detail,decision:result,delivered:again.fair.delivered})
  }
  await run('sample',{mode:'event'})
  for(const day of [30,31]) {
    const partial=await run('review',{day,total:34,converted:14,callback:true})
    assert.equal('converted' in partial.fair,false)
    assert.equal(partial.fair.current.nextDay,day===30?31:undefined)
    log('第 '+day+' 天 · 仅到齐 34 条',{decision:partial.fair.current.decision,title:partial.fair.current.title,nextDay:partial.fair.current.nextDay})
  }
  const blocked=await run('validate',{rule:'zero'})
  await run('trial',{},409)
  const fixed=await run('validate',{rule:'sync'})
  assert.deepEqual(blocked.test.results.map(r=>r.passed),[true,false,true])
  assert.ok(fixed.test.results.every(r=>r.passed))
  await api.as('boss')
  const trial=await run('trial')
  const rolled=await run('rollback')
  assert.deepEqual([trial.trial,rolled.trial],['active','rolled-back'])
  log('A6 · 先核对标签是否已同步',{badRule:blocked.test.results.map(r=>r.passed),revised:fixed.test.results,trial:trial.trial,rollback:rolled.trial})
}

export async function replay(name,args=process.argv.slice(2)) {
  try {
    if((name!=='all'&&!commands.has(name))||args.length>1||args.length===1&&args[0]!=='--json')throw Error(usage)
    if(!ready(process.versions.node))return relaunch(entry,[name,...args])
    const json=args.includes('--json')
    const runs=[]
    if(!json)console.log('Nexus v0.14 · 合成输入，本机规则与临时 PostgreSQL。未连接企业系统，未外发。')
    await withServer(async create=>{
      for(const [key,[title,play]] of commands) {
        if(name!=='all'&&key!==name)continue
        const rows=[]
        if(!json)console.log('\n'+title+'  /  '+key+'.mjs')
        const log=(label,fields)=>{
          rows.push({label,...fields})
          if(!json)console.log('  '+label+'\n    '+JSON.stringify(fields))
        }
        await play(await create(),log)
        runs.push({command:key,title,rows})
      }
    })
    if(json)console.log(JSON.stringify({mode:'offline-demo',database:'temporary-postgresql',runs},null,2))
    else console.log('\n✓ 已通过 '+runs.length+' 组场景断言，临时库已清理。')
  } catch(error) {
    console.error('回放未完成。'+error.message)
    if(error.stack)console.error(error.stack.split('\n').find(line=>line.includes('replay.mjs:'))??'')
    process.exitCode=1
  }
}
if(process.argv[1]&&resolve(process.argv[1])===entry)
  await replay(process.argv[2],process.argv.slice(3))
