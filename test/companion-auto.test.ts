import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempDisposable} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {companionContext,recordCompanionTurn,scheduleChatReminderTx} from '../server/companion/chat.ts'
import {command} from '../server/companion/store.ts'
import {blank,collect,day,forget,fromTurn,iso} from '../server/companion/derive.ts'
import {initLiveStore} from '../server/live/store.ts'
import {initSchema,scoped,type Context} from '../server/store.ts'
import type {Turn} from '../shared/chat.ts'
import {reminderExpiry,type CompanionSettings} from '../shared/companion.ts'

function turn(text:string):Turn{
  return {key:randomUUID(),created:iso(Date.now()),text,desk:'general',kind:'answer',
    title:'本机答复',output:'我叫小松',model:'fixture',elapsed:1,refs:[],steps:[]}
}

test('个人记忆 · 新工作区在本机自主记录，旧授权保持原范围',async t=>{
  await using temp=await mkdtempDisposable(join(tmpdir(),'nexus-inbox-auto-'))
  process.env.NEXUS_DATA_DIR=temp.path
  const {openCluster}=await import('../server/postgres.ts')
  const db=await openCluster()
  const {pool}=db
  try{
    assert.equal(db.reused,false)
    await initSchema(pool)
    await initLiveStore(pool)
    const owner=async()=>{
      const s:Context={actor:'director',tenant:randomUUID(),rev:1}
      await pool.query('INSERT INTO sessions(id) VALUES($1)',[s.tenant])
      return s
    }
    const configure=async(s:Context,patch:Partial<CompanionSettings>,paired=true)=>{
      const v=await command(pool,s)
      return command(pool,s,{op:'configure',settings:{...v.settings,...patch},rev:v.rev},undefined,undefined,paired)
    }
    await t.test('已满时仅报告无法收录的新线索，保留记忆和提醒，过期后自动腾出位置',async()=>{
      const s=await owner()
      const book=blank(true),now=Date.now()
      const add=(text:string)=>collect(book,fromTurn(turn(text)),now)!
      const scheduled=add('我要核对报价')
      scheduled.remindAt=iso(now+day)
      const saved=collect(book,fromTurn(turn('我叫星舟')),now,true)!
      forget(book,add('我叫青禾'),now)
      for(let i=0;i<98;i++)assert.ok(add('我喜欢用表格查看设备'+i))
      book.entries[0].expiresAt=iso(now+10_000)
      assert.equal(book.entries.length,100)
      await scoped(pool,s,'companion-director',async c=>{
        await c.query('INSERT INTO flows(tenant,scope,body) VALUES ($1,$2,$3)',[s.tenant,'companion-director',book])
      })
      const request=turn('我叫小安')
      assert.equal(await recordCompanionTurn(pool,s,request,now),'full')
      for(const text of ['你好','我叫星舟','我叫青禾','我喜欢用表格查看设备0'])
        assert.equal(await recordCompanionTurn(pool,s,turn(text),now),undefined,text)
      await assert.rejects(scoped(pool,s,'conversation-director',c=>
        scheduleChatReminderTx(c,s,turn('明天上午9点提醒我核对库存'),now)),/收件箱已满，未安排提醒/)
      assert.equal(await recordCompanionTurn(pool,s,request,now+11_000),undefined)
      const v=await command(pool,s)
      assert.equal(v.items.length,100)
      assert.equal(v.items[0].text,request.text)
      assert.equal(v.items.find(i=>i.id===saved.id)?.status,'saved')
      assert.equal(v.items.find(i=>i.id===scheduled.id)?.remindAt,scheduled.remindAt)
      assert.equal(v.items.find(i=>i.text==='我喜欢用表格查看设备0')?.citations.length,2)
      await configure(s,{collect:false})
      assert.equal(await recordCompanionTurn(pool,s,turn('我叫小白')),undefined)
    })
    await t.test('写入故障只对可收录的线索报告状态，普通闲聊不连接记忆库',async()=>{
      const s=await owner()
      const broken={connect:async()=>{throw Error('本地存储错误详情')}} as unknown as typeof pool
      assert.equal(await recordCompanionTurn(broken,s,turn('我叫小安')),'unavailable')
      assert.equal(await recordCompanionTurn(broken,s,turn('你好')),undefined)
    })
    await t.test('直接提醒和对话原子写入，不受自动收集开关影响，重复、改期与取消幂等',async()=>{
      const s=await owner()
      const base=await configure(s,{collect:false,recall:false})
      const request=turn('明天上午9点提醒我核对报价')
      const scope='conversation-'+s.actor
      const schedule=(line:Turn)=>scoped(pool,s,scope,async c=>{
        const result=await scheduleChatReminderTx(c,s,line)
        assert.equal((await c.query("SELECT current_setting('nexus.scope') AS value")).rows[0].value,scope)
        return result
      })
      assert.equal(await schedule({...turn('随便聊聊'),output:request.text}),undefined)
      assert.equal(await schedule({...request,workspace:randomUUID()}),undefined)
      assert.equal(await schedule({...request,kind:'document'}),undefined)
      assert.equal(await schedule({...request,desk:'sales'}),undefined)
      await assert.rejects(scoped(pool,s,scope,async c=>{
        assert.equal(await scheduleChatReminderTx(c,{...s,device:randomUUID()},request),undefined)
        assert.ok(await scheduleChatReminderTx(c,s,request))
        throw Error('模拟会话写入失败')
      }),/模拟会话写入失败/)
      assert.deepEqual((await command(pool,s)).items,[])
      const receipt=await schedule(request)
      assert.ok(receipt&&!receipt.existing)
      assert.deepEqual(await schedule(request),{...receipt,existing:true})
      assert.deepEqual(await schedule(turn(request.text)),{...receipt,existing:true})
      let v=await command(pool,s)
      assert.equal(v.rev,base.rev+1)
      assert.equal(v.items.length,1)
      assert.equal(v.items[0].localOnly,true)
      assert.equal(v.items[0].remindAt,receipt.remindAt)
      assert.equal(v.items[0].status,'pending')
      assert.deepEqual(v.settings,base.settings)
      const later=Date.parse(receipt.remindAt)+3600_000
      v=await command(pool,s,{op:'remind',id:receipt.id,rev:v.rev,remindAt:iso(later),expiresAt:iso(reminderExpiry(v.items[0],later))})
      assert.equal(await schedule(request),undefined)
      assert.equal(v.items[0].remindAt,iso(later))
      v=await command(pool,s,{op:'unschedule',id:receipt.id,rev:v.rev})
      assert.equal(v.items[0].remindAt,undefined)
      assert.equal(await schedule(request),undefined)
      assert.equal((await command(pool,s)).rev,v.rev)
    })
    await t.test('登录和上传仅作为本地提醒正文，不产生执行任务或模型上下文',async()=>{
      const s=await owner()
      await configure(s,{externalRecall:true,planningRecall:true})
      const schedule=(text:string)=>scoped(pool,s,'conversation-'+s.actor,c=>scheduleChatReminderTx(c,s,turn(text)))
      const texts=['明天9:00提醒我登录网页','明天上午九点提醒我上传报价']
      for(const text of texts)assert.ok(await schedule(text),text)
      for(const text of ['明天9:00提醒我登录网页 密码123456','明天上午九点提醒我上传报价到 a@example.org'])
        assert.equal(await schedule(text),undefined)
      const v=await command(pool,s)
      assert.deepEqual(v.items.map(i=>i.text),texts.toReversed())
      assert.ok(v.items.every(i=>i.status==='pending'&&i.localOnly&&i.remindAt&&!i.progress))
      for(const exposure of ['local','external','planning'] as const)
        assert.equal((await companionContext(pool,s,'我有哪些待办？',exposure)).prompt,'')
    })
    await t.test('新普通对话的自述可撤回，网页、引用和模型回答不写入',async()=>{
      const s=await owner()
      const initial=await command(pool,s)
      assert.ok(initial.settings.collect&&initial.settings.recall&&initial.settings.autoSave)
      assert.ok(!initial.settings.externalRecall&&!initial.settings.decisions)
      assert.ok(!blank().settings.collect&&!blank().settings.autoSave)
      await recordCompanionTurn(pool,s,turn('我叫星舟'))
      await recordCompanionTurn(pool,s,turn('我喜欢先看结论再看依据'))
      await recordCompanionTurn(pool,s,turn('同事说我叫云朵'))
      await recordCompanionTurn(pool,s,{...turn('我叫小星'),workspace:randomUUID()})
      await recordCompanionTurn(pool,s,turn('我喜欢早上散步'))
      const v=await command(pool,s)
      assert.deepEqual(v.items.map(i=>i.status),['pending','saved','saved'])
      const name=v.items[2]
      assert.ok(name.automatic)
      assert.equal(Date.parse(name.expiresAt)-Date.parse(name.createdAt),30*day)
      assert.equal((await companionContext(pool,s,'我是谁')).refs[0].quote,'我叫星舟')
      assert.equal((await companionContext(pool,s,'我是谁','external')).refs.length,0)
      assert.equal((await companionContext(pool,s,'我的偏好','planning')).refs.length,0)
      await command(pool,s,{op:'withdraw',id:name.id,rev:v.rev})
      await recordCompanionTurn(pool,s,turn('我叫星舟'))
      assert.equal((await companionContext(pool,s,'我是谁')).refs.length,0)
      await configure(s,{collect:false})
      await recordCompanionTurn(pool,s,turn('请叫我小安'))
      assert.equal((await command(pool,s)).items.length,3)
      await configure(s,{autoSave:false,collect:true})
      await recordCompanionTurn(pool,s,turn('我叫小安'))
      const v2=await command(pool,s)
      assert.equal(v2.items[0].status,'pending')
      await command(pool,s,{op:'clear',rev:v2.rev})
      await recordCompanionTurn(pool,s,turn('我叫小安'))
      assert.deepEqual((await command(pool,s)).items,[])
    })
    await t.test('职责与回答风格可直接参考，混合指令和他人的称呼不自动记住',async()=>{
      const s=await owner()
      for(const line of ['我负责的是 Runtime','我希望以后回答先说结论','我喜欢回答简洁，联系某客户','我叫老板开门'])
        await recordCompanionTurn(pool,s,turn(line))
      assert.deepEqual((await command(pool,s)).items.filter(i=>i.automatic).map(i=>i.text),
        ['我希望以后回答先说结论','我负责的是 Runtime'])
      assert.equal((await companionContext(pool,s,'我负责什么？')).refs[0].quote,'我负责的是 Runtime')
      assert.equal((await companionContext(pool,s,'我是谁')).refs.length,0)
      assert.equal((await companionContext(pool,s,'假期去哪玩？')).refs[0].quote,'我希望以后回答先说结论')
    })
    await t.test('兼容已有配置，旧联网授权只含 4 条手动记忆，扩展授权须配对且可撤回',async()=>{
      const s=await owner()
      const old=blank()
      old.settings.recall=true
      old.settings.externalRecall=true
      await scoped(pool,s,'companion-director',async c=>{
        await c.query('INSERT INTO flows(tenant,scope,body) VALUES ($1,$2,$3)',[s.tenant,'companion-director',old])
      })
      await recordCompanionTurn(pool,s,turn('我叫星舟'))
      assert.equal((await command(pool,s)).items.length,0)
      let v=await configure(s,{autoSave:true,collect:true})
      for(let i=0;i<9;i++){
        const text='我偏好以表格核对第'+i+'类库存'
        v=await command(pool,s,{op:'add',text,rev:v.rev})
        v=await command(pool,s,{op:'save',text,id:v.addedId!,rev:v.rev,expiresAt:iso(Date.now()+day)})
      }
      await recordCompanionTurn(pool,s,turn('我叫星舟'))
      await recordCompanionTurn(pool,s,turn('我喜欢回答先给结论'))
      const refs=async(exposure:'local'|'external'|'planning',text='我的偏好')=>(await companionContext(pool,s,text,exposure)).refs
      assert.equal((await refs('local')).length,8)
      assert.equal((await refs('external')).length,4)
      assert.ok((await refs('external')).every(r=>r.title.includes('本人确认')))
      assert.equal((await refs('external','我是谁')).length,0)
      assert.equal((await refs('planning')).length,0)
      await assert.rejects(configure(s,{planningRecall:true},false),/配对/)
      await configure(s,{planningRecall:true})
      assert.equal((await refs('external')).length,8)
      assert.equal((await refs('external','我是谁'))[0].quote,'我叫星舟')
      assert.equal((await refs('planning','我是谁')).length,0)
      assert.equal((await refs('planning'))[0].quote,'我喜欢回答先给结论')
      const off=await configure(s,{externalRecall:false})
      assert.ok(!off.settings.planningRecall)
      assert.deepEqual(await refs('planning'),[])
      assert.deepEqual(await refs('external'),[])
    })
  }finally{await db.stop()}
})
