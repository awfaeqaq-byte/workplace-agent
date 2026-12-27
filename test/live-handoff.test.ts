import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as wait} from 'node:timers/promises'
import {initSchema} from '../server/store.ts'
import {appendQuestion,handoffQuestions,type Ticket} from '../shared/handoff.ts'
import {handoffTopics} from '../server/live/handoff.ts'

test('协作建议 · 优先本轮缺项与未恢复信号，按岗位给出静态问题，不带来源文字和数值',()=>{
  const topics=handoffTopics('库存和毛利周会',{
    missing:['A-039 极密新设备报价 89000 美元','旧机可变现残值'],
    signals:[{field:'A-039 合格率',state:'recovered',dimension:'质量'},
      {field:'A-039 停机 719 分钟',state:'adverse',dimension:'可用性'}]
  })
  assert.deepEqual(topics,['replacement','downtime'])
  const buyer=handoffQuestions(topics,'buyer')
  const finance=handoffQuestions(topics,'finance')
  assert.match(buyer[0],/报价有效期/)
  assert.match(buyer[1],/备件到货/)
  assert.match(finance[0],/残值/)
  assert.match(finance[1],/停机损失/)
  assert.doesNotMatch([...buyer,...finance].join(''),/极密|A-039|\d|美元/)
  const signals=handoffTopics('保障产线运行',{signals:[
    {field:'停机分钟',state:'adverse',dimension:'可用性'},
    {field:'良品率',state:'adverse',dimension:'质量'},
    {field:'新机报价',state:'opportunity',dimension:'采购价'}]})
  assert.match(handoffQuestions(signals,'buyer')[0],/报价有效期/)
  assert.match(handoffQuestions(signals,'legal')[0],/质量/)
  assert.deepEqual(handoffQuestions(topics,'guest'),[])
  assert.deepEqual(handoffQuestions(topics,'status'),[])
  assert.deepEqual(handoffTopics('经营情况',{summary:'库存偏低，毛利率下降'}),['margin','inventory'])
  assert.deepEqual(handoffTopics('会议后续跟进'),['meeting'])
  assert.match(handoffQuestions(['meeting'],'legal')[0],/书面确认/)
  assert.match(handoffQuestions(['inventory'],'buyer')[0],/预留/)
  assert.match(handoffQuestions(['margin'],'finance')[0],/退货/)
  assert.deepEqual(handoffTopics('经营情况',{summary:'库存已恢复',
    signals:[{field:'可用库存',state:'recovered',dimension:'数值'}]}),[])
  assert.equal(handoffQuestions([],'legal').length,1)
})

test('协作建议 · 点击只追加，保留手写内容，拒绝重复与超长追加',()=>{
  const [suggestion]=handoffQuestions(['credit'],'finance')
  const current='请核对最新付款政策。'
  assert.equal(appendQuestion('',suggestion),suggestion)
  const joined=appendQuestion(current,suggestion)
  assert.equal(joined,current+'\n'+suggestion)
  assert.equal(appendQuestion(joined,suggestion),joined)
  assert.equal(appendQuestion('甲'.repeat(250),suggestion),'甲'.repeat(250))
})

test('协作 · 两个岗位独立查证、预览和撤权，拒绝重放、冒用、跨会话与过期读取',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'nexus-handoff-'))
  process.env.NEXUS_DATA_DIR=dir
  process.env.NEXUS_LIVE_MODEL='0'
  const {openCluster,localRoot}=await import('../server/postgres.ts')
  assert.equal(localRoot,dir)
  const db=await openCluster()
  t.after(async()=>{await db.stop();await rm(dir,{recursive:true,maxRetries:3})})
  await initSchema(db.pool)
  const {createApi}=await import('../server/api.ts')
  const app=await createApi(db.pool,0)
  try{
    const cookie=async()=>{
      const c=(await app.inject({method:'GET',url:'/v1/session'})).cookies[0]
      return {[c.name]:c.value}
    }
    const cookies=await cookie(),other=await cookie()
    let rev=1
    const call=async(body?:object,expected=200,path='live/handoffs',jar=cookies,r=rev)=>{
      const res=await app.inject({method:body?'POST':'GET',url:'/v1/'+path,cookies:jar,
        headers:{'x-session-revision':String(r)},payload:body})
      assert.equal(res.statusCode,expected,res.body)
      if(expected===404)assert.deepEqual(res.json(),{})
      return res.json()
    }
    const who=async(actor:string)=>{rev=(await call({actor},200,'demo/actor')).rev}
    const create=async(notes:string)=>{
      const input={notes,goal:'私有职责',query:'',urls:[],everyMinutes:60}
      const job=(await call({op:'create',input},200,'live')).jobs[0]
      for(let i=0;i<100;i++){
        const row=(await call(undefined,200,'live')).jobs.find((j:Ticket)=>j.id===job.id)
        if(row.status==='active')return row
        await wait(40)
      }
      return assert.fail('调查未完成')
    }
    await who('lin')
    const job=await create('客户申请 90 天。私有原信不得披露。')
    const own=(await call()).jobs[0]
    assert.deepEqual(own.topics,['credit'])
    assert.deepEqual(Object.keys(own).sort(),['goal','hasNotes','id','rev','topics'])
    assert(!JSON.stringify(own).includes('私有原信'))
    const question='请核实客户的可接受账期'
    const preview={op:'preview',job:job.id,revision:job.rev,recipient:'finance',hours:24,question,excerpt:'客户申请 90 天'}
    const op=(t:Ticket,op:string)=>({id:t.id,rev:t.rev,op})
    const first=(s:{tickets:Ticket[]})=>s.tickets[0]
    const narrow='live/handoffs/question?job='+job.id+'&revision='+job.rev
    await call(undefined,404,narrow,other,1)
    await call(undefined,409,narrow,cookies,rev+1)
    await call(undefined,422,narrow+'&role=finance')
    await call(undefined,409,narrow.replace(/revision=\d+$/,'revision='+(job.rev+1)))
    const only=await call(undefined,200,narrow)
    assert.equal(only.jobs.length,1)
    assert.deepEqual(only.jobs[0].topics,['credit'])
    assert.deepEqual(only.links,[])
    assert.deepEqual(only.tickets,[])
    assert.doesNotMatch(JSON.stringify(only),/私有原信|申请 90/)
    await call(preview,422,narrow)
    await call({...preview,excerpt:'',revision:job.rev+1},409,narrow)
    await call({op:'accept',id:job.id,rev:1},422,narrow)
    await call({...preview,recipient:'lin'},422)
    await call({...preview,recipient:'guest'},422)
    await call({...preview,sender:'boss'},422)
    await call({...preview,excerpt:'无关原文'},422)
    await call({...preview,revision:job.rev-1},409)
    const p=(await call(preview)).preview
    // A preview of an excerpt made in the full desk cannot be confirmed as
    // a question-only request, even by the same sender in another tab.
    await call({...op(p,'send'),confirmed:true},404,narrow)
    await call(op(p,'send'),422)
    await who('finance')
    assert.deepEqual((await call()).tickets,[])
    await call({...op(p,'send'),confirmed:true},404)
    const local=await create('本部门核查记录不外发')
    await who('lin')
    const send={...op(p,'send'),confirmed:true}
    const sent=first(await call(send))
    assert.equal(sent.job,job.id)
    const count=()=>call(undefined,200,'live/handoffs/count')
    const replies='live/handoffs/replies?job='+job.id
    assert.deepEqual(await count(),{count:0})
    await call(send,404)
    await call(op(sent,'accept'),404)
    await who('buyer')
    assert.deepEqual((await call()).tickets,[])
    await call(op(sent,'accept'),404)
    await who('finance')
    await call(undefined,409,'live/handoffs',cookies,rev-1)
    await call(op(sent,'accept'),404,'live/handoffs',other,1)
    const incoming=await call()
    assert.deepEqual(await count(),{count:1})
    await call(undefined,404,replies)
    assert.equal(Object.hasOwn(first(incoming),'job'),false)
    assert.equal(Object.hasOwn(first(incoming),'topics'),false)
    assert(!JSON.stringify(incoming).includes('私有原信'))
    assert(!JSON.stringify(incoming).includes(job.id))
    assert.equal(first(incoming).excerpt,preview.excerpt)
    await call({...op(sent,'reply'),confirmed:true,reply:'提前回复'},409)
    const accepted=first(await call(op(sent,'accept')))
    assert.deepEqual(await count(),{count:1})
    await call(op(sent,'accept'),409)
    await call({...op(accepted,'draft'),personalJob:job.id},404)
    const draft=await call({...op(accepted,'draft'),personalJob:local.id})
    assert.deepEqual(draft.draft,{goal:question,notes:local.notes})
    const answered=first(await call({...op(accepted,'reply'),confirmed:true,reply:'建议不超过 60 天'}))
    assert.deepEqual(await count(),{count:0})
    await who('lin')
    const got=await call()
    assert.equal(first(got).reply,'建议不超过 60 天')
    assert.equal(first(await call(undefined,200,replies)).reply,'建议不超过 60 天')
    assert(!JSON.stringify(got).includes(local.notes))
    await who('finance')
    const sealed=first(await call(op(answered,'retract')))
    await who('lin')
    assert.equal(first(await call()).reply,'')
    assert.equal(first(await call(undefined,200,replies)).reply,'')
    await call(op(sealed,'withdraw'))
    // A valid reply may have finished one local review before it was
    // retracted. Use the now stable revision for the next independent issue.
    const source=(await call()).jobs.find((row:Ticket)=>row.id===job.id)
    preview.revision=source.rev
    const submit=async()=>{
      const v=(await call(preview)).preview
      return first(await call({...op(v,'send'),confirmed:true}))
    }
    const expired=await submit()
    await db.pool.query("UPDATE live_handoffs SET expires=clock_timestamp()-interval '1 minute' WHERE id=$1",[expired.id])
    await who('finance')
    assert.deepEqual((await call()).tickets,[])
    await call(op(expired,'accept'),404)
    await who('lin')
    const live=await submit()
    await who('finance')
    const released=first(await call(op(first(await call(op(live,'accept'))),'release')))
    assert.equal(first(await call(op(released,'decline'))).status,'declined')
    await who('lin')
    await call({op:'revoke',id:job.id,rev:source.rev},200,'live')
    await call(undefined,404,replies)
    assert.equal((await db.pool.query('SELECT 1 FROM live_handoffs WHERE job=$1',[job.id])).rowCount,0)
    const otherJob=await create('其他岗位已获准的公开说明')
    const next=(await call({...preview,job:otherJob.id,revision:otherJob.rev,excerpt:''})).preview
    await call({...op(next,'send'),confirmed:true})
    await call({op:'delete',id:otherJob.id,rev:otherJob.rev},200,'live')
    await who('finance')
    assert.deepEqual((await call()).tickets,[])
    await who('guest')
    await call(undefined,404)
  }finally{await app.close()}
})
