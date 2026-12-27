import assert from 'node:assert/strict'
import {mkdtempDisposable} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {setTimeout as wait} from 'node:timers/promises'
import type {Ticket} from '../shared/handoff.ts'

test('管家互通 · 仅授权岗位能询问，后台一次性签收与答复，撤销后保留人工路径',async()=>{
  await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-relay-'))
  for(const key of Object.keys(process.env))if(key.startsWith('NEXUS_'))delete process.env[key]
  Object.assign(process.env,{NEXUS_DATA_DIR:dir.path,NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LIVE_MODEL:'0'})
  const {openCluster,localRoot}=await import('../server/postgres.ts')
  const {initSchema}=await import('../server/store.ts')
  const {createApi}=await import('../server/api.ts')
  assert.equal(localRoot,dir.path)
  const db=await openCluster()
  try{
    await initSchema(db.pool)
    const app=await createApi(db.pool,0)
    try{
      const cookie=(await app.inject({method:'GET',url:'/v1/session'})).cookies[0]
      let rev=1
      async function call(payload?:object,expected=200,path='live/handoffs'){
        const res=await app.inject({url:'/v1/'+path,method:payload?'POST':'GET',payload,
          cookies:{[cookie.name]:cookie.value},headers:{'x-session-revision':String(rev)}})
        assert.equal(res.statusCode,expected,res.body)
        return res.json()
      }
      const who=async(actor:string)=>{rev=(await call({actor},200,'demo/actor')).rev}
      const grant={op:'offer',asker:'lin',question:'设备 A3 报价含安装吗？',reply:'含标准安装，不含吊装。',confirmed:true}
      await who('buyer')
      await call({...grant,asker:'buyer'},422)
      await call({...grant,confirmed:false},422)
      const own=(await call(grant)).offers[0]
      assert.equal(own.reply,grant.reply)
      await call(grant,409)
      await who('legal')
      assert.deepEqual((await call()).offers,[])
      await call({op:'unlist',id:own.id},404)
      await who('lin')
      const listed=await call()
      assert.equal(listed.offers[0].question,grant.question)
      assert(!JSON.stringify(listed).includes(grant.reply))
      await call({op:'unlist',id:own.id},404)
      await call({op:'create',input:{notes:'销售内部底稿',goal:'设备换新',query:'',urls:[],everyMinutes:60}},200,'live')
      for(let i=0;i<100&&(await call(undefined,200,'live')).jobs[0].status!=='active';i++)await wait(40)
      const ask=async(id:string)=>{
        const job=(await call()).jobs[0]
        return {op:'preview',recipient:'buyer',hours:1,job:job.id,revision:job.rev,question:grant.question,excerpt:'',offer:id}
      }
      const q=await ask(own.id)
      await call({...q,question:'另一个问题'},409)
      await call({...q,excerpt:'销售内部底稿'},409)
      await call({...q,recipient:'legal'},409)
      const send=(t:Ticket)=>call({op:'send',id:t.id,rev:t.rev,confirmed:true})
      const p=(await call(q)).preview
      const p2=(await call(q)).preview
      assert.equal(p.automatic,true)
      await Promise.all([send(p),send(p2)])
      const until=async()=>{
        for(let i=0;i<100;i++){
          const {tickets}=await call()
          if(tickets.length===2&&tickets.every((t:Ticket)=>t.status==='answered'||!t.automatic)
            &&tickets.some((t:Ticket)=>t.review?.state==='done'))return tickets as Ticket[]
          await wait(60)
        }
        assert.fail('未收到后台答复与复核')
      }
      const tickets=await until()
      assert.equal(tickets.filter(t=>t.status==='answered'&&t.automatic&&t.reply===grant.reply).length,1)
      assert.equal(tickets.filter(t=>t.status==='pending'&&!t.reply).length,1)
      assert.deepEqual((await call()).offers,[])
      await who('buyer')
      assert(!JSON.stringify(await call()).includes('销售内部底稿'))
      const again=(await call(grant)).offers[0]
      await who('lin')
      const request=(await call(await ask(again.id))).preview
      await who('buyer')
      await call({op:'unlist',id:again.id})
      await who('lin')
      await send(request)
      await wait(1500)
      const item=(await call()).tickets.find((t:Ticket)=>t.id===request.id)
      assert.equal(item.status,'pending')
      assert.equal(item.reply,'')
      assert(!item.automatic)
      await who('buyer')
      const expiring=(await call(grant)).offers[0]
      await who('lin')
      const beforeExpiry=(await call(await ask(expiring.id))).preview
      await db.pool.query("UPDATE live_handoff_offers SET expires=clock_timestamp()-interval '1 second' WHERE id=$1",[expiring.id])
      assert.deepEqual((await call()).offers,[])
      await send(beforeExpiry)
      await wait(1500)
      const expired=(await call()).tickets.find((t:Ticket)=>t.id===beforeExpiry.id)
      assert.ok(!expired.automatic&&!expired.reply&&expired.status==='pending')

      // Read the latest receipt on delivery, never the private name, source, or old run.
      await who('buyer')
      const progress={op:'offer',asker:'lin',question:'A3 价格跟踪进度如何？',confirmed:true}
      await call({...progress,progress:{id:q.job,rev:q.revision}},409)
      const live=(cmd?:object)=>call(cmd,200,'live')
      const ready=async()=>{
        for(let i=0;i<100;i++){
          const job=(await live()).jobs[0]
          if(job?.status==='active')return job
          await wait(40)
        }
        assert.fail('未完成本岗调查')
      }
      await live({op:'create',input:{notes:'采购底稿 X120',goal:'私有报价计划',query:'',urls:[],everyMinutes:60}})
      const first=await ready()
      const stamp=({id,rev}:Ticket)=>({id,rev})
      await call({...progress,progress:stamp(first),reply:'不可混用'},422)
      const card=(await call({...progress,progress:stamp(first)})).offers[0]
      assert.equal(card.progressJob,first.id)
      await live({op:'run',...stamp(first)})
      const latest=await ready()
      assert.notEqual(latest.runs[0].at,first.runs[0].at)
      await who('lin')
      const board=await call()
      assert.equal(board.offers[0].question,progress.question)
      assert(!JSON.stringify(board).includes(first.id))
      const query={...await ask(card.id),question:progress.question}
      const sent=(await call(query)).preview
      await send(sent)
      let receipt:Ticket|undefined
      for(let i=0;i<100;i++){
        receipt=(await call()).tickets.find((t:Ticket)=>t.id===sent.id)
        if(receipt?.status==='answered')break
        await wait(40)
      }
      assert.ok(receipt?.automatic&&receipt.reply.includes(latest.runs[0].at))
      assert.doesNotMatch(JSON.stringify(await call()),/采购底稿|私有报价计划|X120/)
      await who('buyer')
      await call({...progress,progress:stamp(latest)})
      await live({op:'pause',...stamp(latest)})
      assert.deepEqual((await call()).offers,[])
      assert.equal((await db.pool.query('SELECT id FROM live_handoff_answers')).rowCount,0)
    }finally{await app.close()}
  }finally{await db.stop()}
})
