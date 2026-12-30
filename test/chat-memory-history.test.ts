import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempDisposable} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {initSchema,scoped,type Context} from '../server/store.ts'
import {initLiveStore} from '../server/live/store.ts'
import {readThread,storeThread,checkPins} from '../server/chat/history.ts'
import {companionContext} from '../server/companion/chat.ts'
import {command} from '../server/companion/store.ts'
import {day,iso} from '../server/companion/derive.ts'
import type {Ref,Turn} from '../shared/chat.ts'

function turn(text:string,...refs:Ref[]):Turn{
  return {key:randomUUID(),created:iso(Date.now()),text,desk:'general',kind:'answer',refs,
    title:'',output:refs.map(r=>r.quote).join(' '),model:'fixture',elapsed:1,steps:[]}
}

test('记忆变动只隐藏使用失效引用的问答，保留独立话题和其他有效记忆',async t=>{
  await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-chat-history-'))
  process.env.NEXUS_DATA_DIR=dir.path
  const {openCluster,localRoot}=await import('../server/postgres.ts')
  assert.equal(localRoot,dir.path)
  const db=await openCluster()
  const {pool}=db
  try{
    assert.equal(db.reused,false)
    await initSchema(pool)
    await initLiveStore(pool)
    const a='我喜欢按提单日期复核海运费',b='我偏好用表格查看库存'
    const setup=async()=>{
      const s:Context={tenant:randomUUID(),actor:'director',rev:1}
      await pool.query('INSERT INTO sessions(id) VALUES($1)',[s.tenant])
      const add=async(text:string,days=1)=>{
        const v=await command(pool,s,{op:'add',text,rev:(await command(pool,s)).rev})
        const id=v.addedId!,expiresAt=iso(Date.now()+day*days)
        await command(pool,s,{op:'save',text,rev:v.rev,id,expiresAt})
        return {id,text,expiresAt}
      }
      const first=await add(a),second=await add(b,3)
      const view=await command(pool,s)
      await command(pool,s,{op:'configure',settings:{...view.settings,recall:true},rev:view.rev})
      const mem=await companionContext(pool,s,'我的偏好有哪些？')
      const refA=mem.refs.find(r=>r.quote===a)!,refB=mem.refs.find(r=>r.quote===b)!
      assert.ok(refA&&refB)
      const x=turn('明天天气？'),y=turn('库存呢？',refB),z=turn('一加一？')
      const turns=[x,turn('运费呢？',refA),turn('继续',refA),y,turn('汇总',refA,refB),z]
      const original=await readThread(pool,s)
      const thread=await storeThread(pool,s,original,{id:original.id,pins:{companion:mem.pin},turns})
      return {s,add,first,second,turns,thread,independent:[x,y,z],ordinary:[x,z]}
    }
    await t.test('撤回与同文重新保存都不会恢复旧回答，可继续对话，旧写入失效',async()=>{
      const {s,first,thread,independent}=await setup()
      const v=await command(pool,s,{op:'withdraw',rev:(await command(pool,s)).rev,id:first.id})
      await assert.rejects(checkPins(pool,s,thread.pins),/变动/)
      await assert.rejects(storeThread(pool,s,thread,thread),/授权/)
      const current=await readThread(pool,s)
      assert.deepEqual(current.turns,independent)
      assert.ok(!current.expired&&current.pins.companion)
      await checkPins(pool,s,current.pins)
      assert.ok(!JSON.stringify(current).includes(a))
      await command(pool,s,{op:'save',rev:v.rev,...first})
      const fresh=await readThread(pool,s)
      assert.deepEqual(fresh.turns,independent)
      const next=[...fresh.turns,turn('再来一个问题')]
      await storeThread(pool,s,fresh,{...fresh,turns:next})
      assert.deepEqual((await readThread(pool,s)).turns,next)
    })
    await t.test('新增无关记忆不打断历史，改写仅失效关联轮，关闭后重开不能复活旧授权',async()=>{
      const {s,first,turns,independent,ordinary,add}=await setup()
      await add('我喜欢看数据透视表')
      assert.deepEqual((await readThread(pool,s)).turns,turns)
      const v=await command(pool,s,{op:'edit',rev:(await command(pool,s)).rev,...first,text:'我喜欢按发票日期复核海运费'})
      assert.deepEqual((await readThread(pool,s)).turns,independent)
      const off=await command(pool,s,{op:'configure',rev:v.rev,settings:{...v.settings,recall:false}})
      const plain=await readThread(pool,s)
      assert.deepEqual(plain.turns,ordinary)
      assert.ok(!plain.pins.companion)
      await command(pool,s,{op:'configure',rev:off.rev,settings:v.settings})
      assert.deepEqual((await readThread(pool,s)).turns,ordinary)
    })
    await t.test('已到期的条目在定时清理前也被隐藏',async part=>{
      const {s,independent}=await setup()
      const at=Date.now()+2*day
      part.mock.method(Date,'now',()=>at)
      assert.deepEqual((await readThread(pool,s)).turns,independent)
    })
    await t.test('显式删除按引用整轮删除，同时移除相应的版本记录',async()=>{
      const {s,first,second,independent,ordinary}=await setup()
      const erase=async(id:string)=>{
        const {rev,historyRev}=await command(pool,s)
        return command(pool,s,{op:'forget',id,rev,history:{confirmed:true,rev:historyRev}})
      }
      const scope='conversation-'+s.actor
      const stored=()=>scoped(pool,s,scope,async c=>(await c.query('SELECT body FROM flows WHERE scope=$1',[scope])).rows[0].body)
      assert.equal((await erase(first.id)).removedTurns,3)
      assert.deepEqual((await readThread(pool,s)).turns,independent)
      assert.deepEqual(Object.keys((await stored()).memoryPins),['personal-'+second.id])
      assert.equal((await erase(second.id)).removedTurns,1)
      assert.deepEqual((await readThread(pool,s)).turns,ordinary)
      assert.ok(!Object.hasOwn(await stored(),'memoryPins'))
    })
    await t.test('旧版无逐条授权版本的会话仅在整本授权一致时显示引用',async()=>{
      const {s,turns,thread,ordinary,add}=await setup()
      const scope='conversation-'+s.actor
      await scoped(pool,s,scope,async c=>{
        await c.query('UPDATE flows SET body=$1 WHERE scope=$2',[{id:thread.id,pins:thread.pins,turns},scope])
      })
      assert.deepEqual((await readThread(pool,s)).turns,turns)
      await add('我喜欢用时间线复盘')
      assert.deepEqual((await readThread(pool,s)).turns,ordinary)
    })
  }finally{await db.stop()}
})
