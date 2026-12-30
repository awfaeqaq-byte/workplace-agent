import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempDisposable} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as wait} from 'node:timers/promises'
import type {LiveJob,LiveInput} from '../shared/live.ts'
import type {AgencyBoard,AgencyLiveItem,AgencyStart} from '../shared/agency-live.ts'
import type {AgencyAction,AgencyModel,AgencyState} from '../shared/agency.ts'
import type {AgencyLiveOptions} from '../server/agency/live/http.ts'
import {attentionSummary} from '../server/agency/live/attention.ts'
import {initSchema} from '../server/store.ts'

test('个人助理 · 活动区间只计当天，跨标签页去重，同一时段审批优先',()=>{
  const midnight=Date.UTC(2026,11,28)
  const summary=attentionSummary([
    {task:'a',kind:'review',end:midnight+10,duration:20},
    {task:'a',kind:'resume',end:midnight+8,duration:6},
    {task:'b',kind:'decision',end:midnight+7,duration:2},
    {task:'b',kind:'decision',end:midnight+12,duration:3},
    {task:'c',kind:'decision',end:midnight-1,duration:3},
  ],midnight+34)
  assert.deepEqual(summary,{day:'2026-12-28',activeMs:12,byKind:{review:3,decision:5,resume:4},tasks:2})
})

const plan=(action:AgencyAction,quote='',event=2)=>JSON.stringify({
  criteria:['按现有资料交付核查结果'],pending:[],expected:'如实记录核查进度',
  basis:quote?[{event,quote}]:[],action,
})
const read=plan({op:'read_source'})
const deliver=(body:string,quote:string,event=2)=>plan({op:'deliver',outcome:'complete',body},quote,event)
const until=async<T>(get:()=>Promise<T>,done:(x:T)=>boolean)=>{
  const end=Date.now()+25_000
  let value:T
  do{
    value=await get()
    if(done(value))return value
    await wait(120)
  }while(Date.now()<end)
  return assert.fail('超时 '+JSON.stringify(value))
}

test('个人助理 · 从真实职责注册到核查回执',async t=>{
  await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-agency-live-'))
  Object.assign(process.env,{NEXUS_DATA_DIR:dir.path,NEXUS_PRIVATE_LOG:'1',NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LIVE_MODEL:'0'})
  const {openCluster,localRoot}=await import('../server/postgres.ts')
  assert.equal(localRoot,dir.path)
  const db=await openCluster()
  const {pool}=db
  const steps:Parameters<NonNullable<AgencyLiveOptions['onStep']>>[0][]=[]
  const queue:(string|AgencyModel)[]=[]
  const reviews:(string|AgencyModel)[]=[]
  const requests:string[]=[]
  const driver:AgencyModel=async(messages,signal,schema)=>{
    requests.push(JSON.stringify(messages))
    if((schema?.properties as Record<string,unknown>|undefined)?.verdict){
      const next=reviews.shift()
      if(typeof next==='function')return next(messages,signal,schema)
      return next??JSON.stringify({facts:['已核对'],recalculated:{},checks:[{finding:'符合',status:'supported'}],verdict:'accept'})
    }
    const next=queue.shift()
    if(!next)throw Error('没有更多测试响应。')
    return typeof next==='string'?next:next(messages,signal,schema)
  }
  const options:AgencyLiveOptions={model:Object.assign(driver,{profile:'fixed',title:'受控测试模型'}),onStep:s=>steps.push(s)}
  try{
    await initSchema(pool)
    const {createApi}=await import('../server/api.ts')
    const start=()=>createApi(pool,0,undefined,undefined,undefined,options)
    let app=await start()
    try{
      const session=async()=>{
        const res=await app.inject({method:'GET',url:'/v1/session'})
        const key=res.cookies[0]
        return {[key.name]:key.value}
      }
      const owner=await session(),other=await session()
      const api=async(body?:object,status=200,path='agency',cookies=owner,rev=1)=>{
        const res=await app.inject({method:body?'POST':'GET',url:'/v1/'+path,cookies,
          headers:{'x-session-revision':String(rev)},payload:body})
        assert.equal(res.statusCode,status,res.body)
        return res.json()
      }
      const latest=async(id:string):Promise<AgencyLiveItem>=>(await api() as AgencyBoard).tasks.find(x=>x.id===id)!
      const waitFor=(id:string,status:AgencyLiveItem['status'])=>until(()=>latest(id),v=>v?.status===status)
      const duty=async(extra:Partial<LiveInput>={})=>{
        const input={notes:'本轮复核发现 A-315 已签收。',goal:'跟踪本批次收据',query:'',urls:[],everyMinutes:60,...extra}
        const job=(await api({op:'create',input},200,'live')).jobs[0]
        return until<LiveJob>(async()=>(await api(undefined,200,'live')).jobs.find((j:LiveJob)=>j.id===job.id),j=>j.status==='active')
      }
      const request=(j:LiveJob):AgencyStart=>({op:'start',id:randomUUID(),job:j.id,revision:j.rev,profile:'fixed',
        goal:'核实 A-315 是否签收并交付本人',dueAt:new Date(Date.now()+3600_000).toISOString(),
        updates:false,measure:false,confirmed:true})

      await t.test('授权绑定到原职责、模型和身份，保留本人可读回执，禁止恢复旧委托',async()=>{
        const job=await duty()
        const cmd=request(job)
        const board:AgencyBoard=await api()
        assert.equal(board.model?.profile,'fixed')
        await api({...cmd,confirmed:false},422)
        await api({...cmd,revision:job.rev+1},409)
        await api({...cmd,profile:'changed'},409)
        await api({...cmd,updates:true},422)
        await api({...cmd,dueAt:new Date(Date.now()-2000).toISOString()},422)
        await api(cmd,404,'agency',other)
        assert.equal(steps.length,0)
        queue.push(read,deliver('A-315 有签收记录。','A-315'))
        await api(cmd)
        await api(cmd)
        const v=await waitFor(cmd.id,'delivered')
        assert.equal(v.delivered?.body,'A-315 有签收记录。')
        assert.equal(v.actionCount,2)
        assert.equal(v.callCount,3)
        assert.deepEqual(steps.map(x=>x.action.op),['read_source','deliver'])
        assert.ok(!JSON.stringify(steps[0].input).includes('已签收。'))
        assert.ok(JSON.stringify(steps[1].input.event).includes('已签收。'))
        const stored=(await pool.query<{state:AgencyState}>("SELECT doc->'state' AS state FROM agency_live WHERE id=$1",[v.id])).rows[0].state
        assert.equal(stored.status,'delivered')
        assert.deepEqual(stored.receipts.map(r=>r.status),['accepted','delivered'])
        assert.equal(stored.receipts[1].id,v.delivered?.id)
        assert.deepEqual((await api(undefined,200,'agency',other)).tasks,[])
        assert.doesNotMatch(JSON.stringify(v),/已签收。|binding|work_binding|inputHash/)
        await api({op:'activity',id:v.id,kind:'review',record:randomUUID(),durationMs:55},403)
        await api({op:'cancel',id:v.id,rev:v.rev},404,'agency',other)
        await api({op:'cancel',id:v.id,rev:1})
        await api(cmd,409)
      })
      await t.test('账本已登记的审批只能通过同一版预览确认，原协作入口不能绕过校验',async()=>{
        const job=await duty()
        const cmd={...request(job),recipient:'finance',measure:true}
        const question='请核实 A-315 的签收记录。'
        queue.push(read,plan({op:'prepare_handoff',question},'A-315'))
        await api(cmd)
        const item=await waitFor(cmd.id,'decision')
        assert.equal(item.card?.detail,question)
        const stamp=(v:AgencyLiveItem)=>({id:v.id,rev:v.rev})
        const peek=async(v:AgencyLiveItem):Promise<AgencyLiveItem>=>(await api({...stamp(v),op:'preview'})).tasks.find((t:AgencyLiveItem)=>t.id===v.id)
        const send=(v:AgencyLiveItem)=>({...stamp(v),op:'send',preview:v.preview?.id,confirmed:true})
        const preview=await peek(item)
        assert.equal(preview.preview?.question,question)
        assert.equal((await api(undefined,200,'live/handoffs')).tickets.length,0)
        await api({...send(preview),confirmed:false},422)
        await api({op:'send',id:preview.preview?.id,rev:1,confirmed:true},404,'live/handoffs')
        await pool.query("UPDATE live_handoffs SET updated=clock_timestamp()-interval '20 min' WHERE id=$1",[preview.preview?.id])
        await api(send(preview),404)
        const current=await peek(preview)
        await api(send(preview),409)
        const posted=await api(send(current))
        await api(send(current),409)
        assert.equal(posted.tasks.find((t:AgencyLiveItem)=>t.id===item.id)?.handoff?.status,'pending')
        const shared=(await api(undefined,200,'live/handoffs')).tickets
        assert.equal(shared.length,1)
        assert.equal(shared[0].question,question)
        assert.equal(shared[0].excerpt,'')
        const event={op:'activity',kind:'decision',id:item.id,record:randomUUID(),durationMs:500}
        await api(event)
        const summary=await api(event)
        assert.ok(summary.attention.activeMs>0&&summary.attention.activeMs<=500)
        assert.equal((await pool.query('SELECT count(*)::int AS c FROM agency_attention WHERE task=$1',[cmd.id])).rows[0].c,1)
        const off=await api({...stamp(item),op:'stopMeasure'})
        assert.equal(off.attention.activeMs,0)
        await api(event,403)
        await api({...stamp(item),op:'cancel'})
      })
      await t.test('等待中的跨岗结果和回执同时到达时，仅提示已公开状态变化，答复正文不进模型',async()=>{
        const job=await duty()
        const cmd={...request(job),recipient:'finance'}
        queue.push(read,plan({op:'prepare_handoff',question:'请核对本批收据。'},'A-315'))
        await api(cmd)
        const item=await waitFor(cmd.id,'decision')
        const id=item.id
        const peek=await api({op:'preview',id,rev:item.rev})
        const preview:AgencyLiveItem=peek.tasks.find((v:AgencyLiveItem)=>v.id===id)
        await api({op:'send',id,rev:preview.rev,preview:preview.preview?.id,confirmed:true})
        await waitFor(id,'waiting')
        const start=requests.length
        queue.push(async messages=>{
          const packet=JSON.parse(messages[1].content)
          const last=packet.observations.at(-1).observation
          assert.equal(last.type,'decision')
          assert.equal(last.availability.handoff,'answered')
          assert.deepEqual(last.changes,[{field:'availability.handoff',value:'answered'}])
          assert.match(packet.turnGuidance,/并发消息/)
          assert.deepEqual(packet.evidenceEvents,[2])
          assert(!packet.catalog.some((c:{name:string})=>c.name==='prepare_handoff'))
          return plan({op:'deliver',outcome:'partial',body:'A-315 已签收。跨岗答复请查原件。'},'A-315')
        })
        // Simulate the other employee finishing in the isolated database.
        await pool.query("UPDATE live_handoffs SET status='answered',reply='隔离的答复正文' WHERE id=$1",[preview.preview?.id])
        const v=await waitFor(id,'delivered')
        assert.equal(v.handoff?.status,'answered')
        assert.equal(v.delivered?.outcome,'partial')
        assert.doesNotMatch(JSON.stringify(requests.slice(start)),/隔离的答复正文/)
        assert.equal(v.operations.filter(op=>op.op==='send').length,1)
        await api({op:'cancel',id,rev:v.rev})
      })
      await t.test('复核中的协作答复被撤回时，旧提议不能提交，按新状态重查且不重置消耗',async()=>{
        const job=await duty()
        const cmd={...request(job),recipient:'finance'}
        queue.push(read,plan({op:'prepare_handoff',question:'请复核本批状态。'},'A-315'))
        await api(cmd)
        const {id,rev}=await waitFor(cmd.id,'decision')
        const peek=await api({op:'preview',id,rev})
        const draft:AgencyLiveItem=peek.tasks.find((v:AgencyLiveItem)=>v.id===id)
        const ticket=draft.preview!.id
        await api({op:'send',id,rev:draft.rev,preview:ticket,confirmed:true})
        await waitFor(id,'waiting')
        const count=requests.length
        const obsolete=plan({op:'deliver',outcome:'partial',body:'A-315 已签收，协作有答复。'},'A-315')
        const corrected=plan({op:'deliver',outcome:'partial',body:'A-315 已签收，协作答复已撤回。'},'A-315')
        queue.push(obsolete,async messages=>{
          const last=JSON.parse(messages[1].content).observations.at(-1).observation
          assert.equal(last.availability.handoff,'sealed')
          assert.deepEqual(last.changes,[{field:'availability.handoff',value:'sealed'}])
          return corrected
        })
        reviews.push(async()=>{
          await pool.query("UPDATE live_handoffs SET status='sealed',reply='' WHERE id=$1",[ticket])
          return JSON.stringify({facts:['核过'],recalculated:{},checks:[{finding:'核过',status:'supported'}],verdict:'accept'})
        })
        await pool.query("UPDATE live_handoffs SET status='answered',reply='不可见的原答复' WHERE id=$1",[ticket])
        const v=await waitFor(id,'delivered')
        assert.equal(v.handoff?.status,'sealed')
        assert.equal(v.delivered?.body,'A-315 已签收，协作答复已撤回。')
        assert.equal(v.operations.filter(op=>op.op==='send').length,1)
        assert.equal(v.operations.filter(op=>op.op==='deliver').length,1)
        assert.equal(v.callCount,6)
        assert.equal(v.actionCount,3)
        assert.doesNotMatch(JSON.stringify(requests.slice(count)),/不可见的原答复/)
        await api({op:'cancel',id,rev:v.rev})
      })
      await t.test('重启后继续本人澄清，已完成动作没有再执行',async()=>{
        const cmd=request(await duty())
        queue.push(read,plan({op:'ask',question:'请确认验收标准。'},'A-315'))
        await api(cmd)
        const item=await waitFor(cmd.id,'decision')
        assert.equal(item.question,'ask')
        await app.close()
        app=await start()
        assert.equal((await latest(cmd.id)).card?.id,item.card?.id)
        await api({op:'preview',id:item.id,rev:item.rev},409)
        const reply={op:'reply',id:item.id,rev:item.rev,answer:'按原件签收即可。',confirmed:true}
        await api({...reply,confirmed:false},422)
        await api({...reply,rule:{mode:'replace',text:'只核对原件。',confirmed:true}},422)
        queue.push(deliver('A-315 已核验。','A-315'))
        await api(reply)
        await api(reply,409)
        const v=await waitFor(cmd.id,'delivered')
        assert.equal(v.callCount,4)
        assert.deepEqual(v.operations.map(it=>it.op),['read_source','ask','deliver'])
        assert.equal(v.card,undefined)
        assert.match(JSON.stringify(steps.at(-1)?.input.event),/按原件签收/)
      })
      await t.test('授予文件后续更新时，旧预览立刻失效，新版重新取证不重置消耗',async()=>{
        const {WorkFiles}=await import('../server/agent/files.ts')
        const ref=(await pool.query('SELECT tenant,substr(scope,6) AS actor,owner_rev AS rev FROM agency_live LIMIT 1')).rows[0]
        const files=new WorkFiles(pool,ref)
        const name='核对记录.txt'
        const original=(await files.put(name,Buffer.from('本次原单 A-158 尚未核实。')))[0]
        const job=await duty({notes:'',workFile:{name,version:original.version,confirmed:true},onFileChange:true})
        const cmd={...request(job),goal:'核查本次原单，缺材料先请示。',updates:true,recipient:'finance'}
        const question='请核对本次 A-158 是否签收。'
        queue.push(read,plan({op:'prepare_handoff',question},'A-158'))
        await api(cmd)
        const task=await waitFor(cmd.id,'decision')
        const preview=(await api({op:'preview',id:task.id,rev:task.rev})).tasks.find((t:AgencyLiveItem)=>t.id===cmd.id)
        assert.ok(preview.preview)
        queue.push(read,deliver('新单 A-204 已签收。','A-204'))
        await files.update(name,original.version,Buffer.from('新单 A-204 已签收。'))
        await api({op:'send',id:cmd.id,rev:preview.rev,preview:preview.preview.id,confirmed:true},409)
        assert.equal((await latest(cmd.id))?.preview,undefined)
        const delivered=await waitFor(cmd.id,'delivered')
        assert.equal(delivered.callCount,5)
        assert.match(delivered.delivered!.body,/A-204/)
        assert.doesNotMatch(JSON.stringify(steps.at(-1)?.state),/A-158/)
        assert.equal((await pool.query('SELECT 1 FROM live_handoffs WHERE agency_preview=$1',[cmd.id])).rowCount,0)
        const source=(await api(undefined,200,'live')).jobs.find((j:LiveJob)=>j.id===job.id)
        await api({op:'pause',id:job.id,rev:source.rev},200,'live')
        assert.equal(await latest(cmd.id),undefined)
      })
      const ruleFile=async(name:string)=>{
        const {WorkFiles}=await import('../server/agent/files.ts')
        const ref=(await pool.query('SELECT tenant,substr(scope,6) AS actor,owner_rev AS rev FROM agency_live LIMIT 1')).rows[0]
        const files=new WorkFiles(pool,ref)
        const original=(await files.put(name,Buffer.from('旧版登记项目 J-572 等待复核。'))).find(f=>f.name===name)
        assert.ok(original)
        const job=await duty({notes:'',workFile:{name,version:original.version,confirmed:true},onFileChange:true})
        const cmd={...request(job),goal:'按确认的口径核对本次登记项目。',updates:true}
        return {job,cmd,update:()=>files.update(name,original.version,Buffer.from('新版登记项目 J-806 已签收。'))}
      }
      const answer=(v:AgencyLiveItem,content:string,rule?:object)=>({op:'reply',id:v.id,rev:v.rev,answer:content,confirmed:true,rule})
      const useRule=(text:string)=>({mode:'replace',text,confirmed:true})
      const ask=(question:string)=>plan({op:'ask',question},'J-572')
      const eligible=async(id:string)=>((await api(undefined,200,'agency/sources')).sources as {job:string}[]).some(s=>s.job===id)
      for(const carry of [false,true])await t.test(carry?'明确确认的口径可跨版，计划和独立复核都能看见，不能作为证据':'普通答复只属于当前版，资料变化后重新读取，允许的来源动态更新',async()=>{
        const {job,cmd,update}=await ruleFile('版本复核-'+(carry?'沿用':'当次')+'.txt')
        assert.ok(await eligible(job.id))
        assert.deepEqual((await api(undefined,200,'agency/sources',other)).sources,[])
        queue.push(read,ask('请选择本轮核对方法。'))
        await api(cmd)
        const question=await waitFor(cmd.id,'decision')
        assert.equal(await eligible(job.id),false)
        const rule=useRule('同一项目按登记时间排序。')
        await api(answer(question,'旧单批注 K-983。',{...rule,confirmed:false}),422)
        await api(answer(question,'旧单批注 K-983。',{...rule,role:'finance'}),422)
        await api(answer(question,'旧单批注 K-983。',{...rule,text:''}),422)
        queue.push(plan({op:'sleep'}))
        await api(answer(question,'旧单批注 K-983。',carry?rule:undefined))
        const before=await waitFor(cmd.id,'waiting')
        assert.equal(before.rule?.text,carry?rule.text:undefined)
        assert.match(requests.at(-1)!,/K-983/)
        if(carry){
          await app.close()
          app=await start()
          assert.deepEqual((await latest(cmd.id)).rule,before.rule)
        }
        const count=requests.length
        queue.push(read)
        if(carry)queue.push(deliver('已按口径核实。',rule.text,1))
        queue.push(deliver('J-806 已签收。','J-806'))
        await update()
        const result=await waitFor(cmd.id,'delivered')
        assert.equal(result.rule,undefined)
        assert.equal(result.callCount,carry?7:6)
        assert.equal(result.delivered?.body,'J-806 已签收。')
        assert.deepEqual(result.delivered?.basis,['J-806'])
        assert.equal(steps.at(-2)?.input.event.type,'open')
        assert.equal(steps.at(-2)?.state,undefined)
        const renewed=requests.slice(count)
        assert.equal(renewed.length,carry?4:3)
        assert.doesNotMatch(renewed.join(''),/J-572|K-983|旧单批注/)
        assert.doesNotMatch(JSON.stringify(steps.at(-2)?.input.catalog),/prepare_handoff/)
        for(const messages of renewed)assert.equal(messages.includes(rule.text),carry)
        assert.match(renewed.at(-1)!,/proposedAction/)
        if(carry)assert.ok(steps.at(-1)?.trace.attempts[0].issue,'不能把口径当作业务证据')
        await api({op:'cancel',id:cmd.id,rev:result.rev})
        assert.ok(await eligible(job.id))
      })
      await t.test('口径可替换及撤回，旧卡不能回放，清除委托后新委托不继承口径',async()=>{
        const {job,cmd}=await ruleFile('替换复核.txt')
        queue.push(read,ask('请确认排序方式。'))
        await api({...cmd,recipient:'finance'})
        const first=await waitFor(cmd.id,'decision')
        queue.push(ask('请核实筛选方式。'))
        await api(answer(first,'第一份答复。',useRule('按货号排序。')))
        const second=await waitFor(cmd.id,'decision')
        assert.equal(second.rule?.text,'按货号排序。')
        await api({op:'clearRule',id:cmd.id,rev:second.rev},404,'agency',other)
        queue.push(read,ask('请确认最终口径。'))
        await api(answer(second,'第二份答复。',useRule('按接收时间排序。')))
        const third=await waitFor(cmd.id,'decision')
        assert.equal(third.rule?.text,'按接收时间排序。')
        assert.match(requests.at(-1)!,/第二份答复/)
        assert.doesNotMatch(requests.at(-1)!,/第一份答复|按货号排序/)
        await api({op:'clearRule',id:cmd.id,rev:second.rev},409)
        queue.push(read,ask('需要核对哪个范围？'))
        await api(answer(third,'仅核对本次登记项目。',{mode:'clear'}))
        const fourth=await waitFor(cmd.id,'decision')
        assert.equal(fourth.rule,undefined)
        assert.doesNotMatch(requests.at(-1)!,/第二份答复|按接收时间排序|ownerRule/)
        queue.push(plan({op:'prepare_handoff',question:'请核实 J-572。'},'J-572'))
        await api(answer(fourth,'请先给出问题。',useRule('合并重复记录。')))
        const card=await waitFor(cmd.id,'decision')
        const preview=(await api({op:'preview',id:cmd.id,rev:card.rev})).tasks.find((t:AgencyLiveItem)=>t.id===cmd.id)
        assert.ok(preview.preview)
        queue.push(read,ask('请确认仍需复核的内容。'))
        await api({op:'clearRule',id:cmd.id,rev:preview.rev})
        await api({op:'send',id:cmd.id,rev:preview.rev,preview:preview.preview.id,confirmed:true},409)
        const fifth=await waitFor(cmd.id,'decision')
        assert.equal(fifth.rule,undefined)
        assert.doesNotMatch(requests.at(-1)!,/合并重复记录|请先给出问题|ownerRule/)
        assert.equal((await pool.query('SELECT 1 FROM live_handoffs WHERE agency_preview=$1',[cmd.id])).rowCount,0)
        queue.push(plan({op:'sleep'}))
        await api(answer(fifth,'本版先等待。',useRule('优先核对签收日期。')))
        const sleeping=await waitFor(cmd.id,'waiting')
        await api({op:'cancel',id:cmd.id,rev:sleeping.rev})
        const next={...request(job),goal:'核查另一项委托。',updates:true}
        queue.push(read,deliver('J-572 仍待复核。','J-572'))
        await api(next)
        const independent=await waitFor(next.id,'delivered')
        assert.equal(independent.rule,undefined)
        assert.doesNotMatch(requests.at(-1)!,/优先核对签收日期|本版先等待|ownerRule/)
      })
      await t.test('撤销职责后丢弃迟到推理响应，不再执行或留下私有上下文',async()=>{
        const job=await duty()
        const cmd=request(job)
        let release!:()=>void
        const gate=new Promise<void>(resolve=>release=resolve)
        let started=false
        queue.push(async()=>{started=true;await gate;return read})
        await api(cmd)
        try{
          await until(async()=>started,v=>v)
          await api({op:'revoke',id:job.id,rev:job.rev},200,'live')
        }finally{release()}
        await wait(220)
        assert.equal(await latest(cmd.id),undefined)
        assert.equal((await pool.query('SELECT 1 FROM agency_live WHERE id=$1',[cmd.id])).rowCount,0)
      })
      await t.test('模型提议被拒最多纠正一次，不能借传输重试增加决策次数',async()=>{
        const job=await duty()
        const cmd=request(job)
        queue.push(plan({op:'send'}),plan({op:'send'}))
        await api(cmd)
        const v=await waitFor(cmd.id,'blocked')
        assert.match(v.note!,/执行前核验/)
        assert.equal(v.callCount,2)
        assert.equal(v.actionCount,0)
      })
      await t.test('独立复核未通过且修订后审核响应损坏时，原文和修订版都不交付',async()=>{
        const cmd=request(await duty())
        queue.push(read,deliver('A-315 已办结。','A-315'),deliver('A-315 已签收。','A-315'))
        reviews.push(JSON.stringify({facts:['范围未核实'],recalculated:{},checks:[{finding:'签收并不代表已办结。',status:'conflict'}],verdict:'revise'}),'{"verdict":"accept"')
        await api(cmd)
        const v=await waitFor(cmd.id,'blocked')
        assert.match(v.note!,/复核未通过/)
        assert.equal(v.callCount,5)
        assert.equal(v.actionCount,1)
        assert.equal(v.delivered,undefined)
        assert.deepEqual(v.operations.map(op=>op.op),['read_source'])
        assert.equal(reviews.length,0)
      })
      await t.test('以筛选小计宣告全量完成被宿主驳回，保留错误回执后可交付部分核实结果',async()=>{
        const job=await duty({notes:'区域,件数\n东方,25\n西方,33'})
        const cmd={...request(job),goal:'按区域核实已签收件数。'}
        queue.push(plan({op:'summarize_table',where:[{column:'区域',value:'东方'}],value:'件数'}),
          deliver('已汇总，东方 25 件。','25'),
          plan({op:'deliver',outcome:'partial',body:'合计=1\n仅核实东方，其余地区未核实。'},'25'),
          plan({op:'deliver',outcome:'partial',body:'合计=25\n仅核实东方，其余地区未核实。'},'25'))
        await api(cmd)
        const v=await waitFor(cmd.id,'delivered')
        assert.equal(v.delivered?.outcome,'partial')
        assert.equal(v.callCount,7)
        assert.equal(v.operations[1].result,'提议未生效')
        assert.equal(v.operations[2].result,'提议未生效')
        const stored=(await pool.query<{state:AgencyState}>("SELECT doc->'state' AS state FROM agency_live WHERE id=$1",[v.id])).rows[0].state
        assert.deepEqual(stored.receipts.map(r=>r.status),['accepted','error','error','delivered'])
        assert.match(JSON.stringify(stored.entries[2].event),/匹配范围不全/)
        assert.match(JSON.stringify(stored.entries[3].event),/统计指标/)
      })
      await t.test('子集对比先被驳回，按返回的缺口补读并一并引用，保留唯一真实交付',async()=>{
        const job=await duty({notes:'架号,位置\nXX,一层\nXX,三层\nAB,三层\nCD,二层'})
        const cmd={...request(job),goal:'对照一层与三层架号，交给我仅三层使用的架号。'}
        const action={op:'compare_sets',keys:['架号'],left:[{column:'位置',value:'一层'}],right:[{column:'位置',value:'三层'}]}
        const body='仅右侧的键=AB'
        queue.push(plan(action),deliver(body,'AB'),async messages=>{
          const packet=JSON.parse(messages[1].content)
          const result=packet.observations.at(-1).observation.response
          assert.equal(result.recovery.reason,'missing_original')
          assert(!JSON.stringify(result.recovery).includes('CD'))
          return plan({op:result.recovery.op,offset:result.recovery.offset})
        },JSON.stringify({...JSON.parse(deliver(body,'AB')),basis:[{event:2,quote:'AB'},{event:4,quote:'CD'}]}))
        await api(cmd)
        const v=await waitFor(cmd.id,'delivered')
        assert.equal(v.delivered?.outcome,'complete')
        assert.equal(v.delivered?.body,body)
        assert.deepEqual(v.delivered?.basis,['AB','CD'])
        assert.equal(v.callCount,6)
        assert.equal(v.operations[1].result,'提议未生效')
        assert.equal(v.operations.filter(op=>op.result==='本人可读').length,1)
      })
      await t.test('无回调时预约能唤醒，重新核对并交付一次',async()=>{
        const cmd=request(await duty())
        queue.push(read,plan({op:'schedule',at:new Date(Date.now()+4500).toISOString()}),plan({op:'sleep'}),
          read,deliver('A-315 已再次查验。','A-315',5))
        await api(cmd)
        const v=await waitFor(cmd.id,'waiting')
        assert.ok(v.nextAt&&Date.parse(v.nextAt)>Date.now())
        assert.equal(v.callCount,3)
        const result=await waitFor(cmd.id,'delivered')
        assert.equal(result.callCount,6)
        assert.equal(steps.at(-2)?.input.event.type,'alarm')
        assert.deepEqual(result.operations.map(op=>op.op),['read_source','schedule','sleep','read_source','deliver'])
        assert.equal(result.nextAt,undefined)
      })
      await t.test('一个模型慢请求不会堵住其他职责，空闲通道先处理临期委托，同一任务只占一把租约',async()=>{
        const slow={...request(await duty()),goal:'持续追踪签收状态'}
        const later={...request(await duty()),goal:'普通时限的核查'}
        const urgent={...request(await duty()),goal:'即将截止的核查',dueAt:new Date(Date.now()+300_000).toISOString()}
        const gate=Promise.withResolvers<void>()
        let started=false
        const order:string[]=[]
        const record:AgencyModel=async messages=>{
          const body=JSON.stringify(messages)
          order.push(body.includes(urgent.goal)?'urgent':body.includes(later.goal)?'later':'other')
          return read
        }
        const done=deliver('A-315 已签收。','A-315')
        queue.push(async()=>{started=true;await gate.promise;return read},record,done,record,done,done)
        await api(slow)
        try{
          await until(async()=>started,v=>v)
          await Promise.all([api(later),api(urgent)])
          await waitFor(urgent.id,'delivered')
          await waitFor(later.id,'delivered')
          assert.deepEqual(order,['urgent','later'])
          const v=await latest(slow.id)
          assert.equal(v.status,'running')
          assert.equal(v.callCount,1)
          assert.equal(v.actionCount,0)
          assert.equal(queue.length,1)
        }finally{gate.resolve()}
        const result=await waitFor(slow.id,'delivered')
        assert.equal(result.callCount,3)
        assert.deepEqual(result.operations.map(op=>op.op),['read_source','deliver'])
      })
      await t.test('关闭时中断未响应的模型，重建服务后恢复委托，迟到的动作不执行',async()=>{
        const cmd=request(await duty())
        const gate=Promise.withResolvers<void>()
        let started=false
        queue.push(async()=>{started=true;await gate.promise;return plan({op:'sleep'})},read,deliver('A-315 已签收。','A-315'))
        await api(cmd)
        try{
          await until(async()=>started,v=>v)
          const watchdog=setTimeout(()=>gate.resolve(),5000)
          try{await app.close()}finally{clearTimeout(watchdog)}
          app=await start()
          const result=await waitFor(cmd.id,'delivered')
          assert.equal(result.callCount,4,'中断前保留已占用的模型次数')
          assert.deepEqual(result.operations.map(op=>op.op),['read_source','deliver'])
        }finally{gate.resolve()}
        await wait(150)
        assert.equal((await latest(cmd.id)).status,'delivered')
      })
      await t.test('本人偏好 · 逐次授权、重启、私域隔离、在途撤回和旧授权失效',async()=>{
        const inbox=(body?:object)=>api(body,200,'companion')
        let book=await inbox()
        const add=async(text:string)=>{
          book=await inbox({op:'add',text,rev:book.rev})
          const id=book.addedId
          book=await inbox({op:'save',text,id,rev:book.rev,expiresAt:new Date(Date.now()+3600_000).toISOString()})
          return id
        }
        const primary=await add('我喜欢回答先给结论再解释')
        await add('我偏好周报标注私人代号梅花')
        assert.equal((await api()).presentation,undefined)
        book=await inbox({op:'configure',settings:{...book.settings,recall:true},rev:book.rev})
        const preview=(await api()).presentation
        assert.deepEqual(preview.labels,['先给结论'])
        assert.doesNotMatch(JSON.stringify(preview),/再解释|梅花/)
        assert.equal((await api(undefined,200,'agency',other)).presentation,undefined)
        await app.close()
        app=await start()
        assert.deepEqual((await api()).presentation,preview)
        const cmd=request(await duty())
        const opt={...cmd,presentationPin:preview.pin}
        await api({...opt,presentationPin:'0'.repeat(64)},409)
        await api({...opt,goal:'不用记忆，核对凭证。'},422)
        await api({...opt,recipient:(await api()).recipients[0]},422)
        const mark=requests.length
        queue.push(read,deliver('A-315 已签收。','A-315'))
        await api(cmd)
        await waitFor(cmd.id,'delivered')
        assert.doesNotMatch(requests.slice(mark).join(''),/先给结论|梅花/)
        const next={...request(await duty()),presentationPin:preview.pin}
        const from=requests.length
        queue.push(read,deliver('A-315 已签收。','A-315'))
        await api(next)
        const delivered=await waitFor(next.id,'delivered')
        const traffic=requests.slice(from)
        assert.equal(traffic.length,3)
        assert.match(traffic[0],/先给结论/)
        assert.match(traffic[1],/先给结论/)
        assert.match(traffic[2],/先给结论/)
        assert.doesNotMatch(traffic.join(''),/再解释|梅花/)
        assert.doesNotMatch(JSON.stringify(delivered.delivered),/先给结论|再解释|梅花/)
        const live={...request(await duty()),presentationPin:preview.pin}
        const barrier=Promise.withResolvers<void>()
        const called=Promise.withResolvers<void>()
        queue.push(read,async()=>{called.resolve();await barrier.promise;return deliver('旧交付 A-315 已签收。','A-315')},
          read,deliver('A-315 已签收。','A-315'))
        await api(live)
        await Promise.race([called.promise,wait(8000,undefined,{ref:false}).then(()=>assert.fail('未进入偏好规划'))])
        const off=requests.length
        try{
          book=await inbox({op:'withdraw',rev:book.rev,id:primary})
          assert.equal((await api()).presentation,undefined)
        }finally{barrier.resolve()}
        const rechecked=await waitFor(live.id,'delivered')
        assert.equal(rechecked.callCount,5)
        assert.equal(rechecked.delivered?.body,'A-315 已签收。')
        assert.doesNotMatch(requests.slice(off).join(''),/先给结论|旧交付|再解释|梅花/)
        assert.equal(rechecked.presentationPin,undefined)
        await api({...request(await duty()),presentationPin:preview.pin},409)
      })
      await t.test('模型服务在请求期间变更，丢弃返回值并停机',async()=>{
        const cmd=request(await duty())
        queue.push(async()=>{options.model.profile='changed';return read})
        try{
          await api(cmd)
          await until(async()=>String((await pool.query("SELECT doc#>>'{view,status}' AS status FROM agency_live WHERE id=$1",[cmd.id])).rows[0].status),s=>s==='blocked')
        }finally{options.model.profile='fixed'}
        const item=await latest(cmd.id)
        assert.equal(item.status,'blocked')
        assert.equal(item.actionCount,0)
        assert.equal(item.callCount,1)
      })
      await t.test('恢复记录的授权绑定不一致时，不显示历史正文或放行旧卡',async()=>{
        const cmd=request(await duty())
        queue.push(read,plan({op:'ask',question:'核实此单是否为旧表。'},'A-315'))
        await api(cmd)
        const initial=await waitFor(cmd.id,'decision')
        await pool.query("UPDATE agency_live SET doc=jsonb_set(doc,'{binding}',to_jsonb('copied'::text)) WHERE id=$1",[cmd.id])
        const hidden=await latest(cmd.id)
        assert.equal(hidden.status,'blocked')
        assert.equal(hidden.card,undefined)
        assert.doesNotMatch(JSON.stringify(hidden),/旧表|A-315/)
        await api({op:'reply',id:cmd.id,rev:initial.rev,answer:'本轮使用旧表。',confirmed:true},409)
        await api({op:'cancel',id:cmd.id,rev:initial.rev})
        assert.equal(queue.length,0)
      })
    }finally{await app.close()}
  }finally{await db.stop()}
})
