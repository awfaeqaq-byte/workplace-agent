import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempDisposable} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import test from 'node:test'
import type {NoticeItem} from '../shared/notices.ts'
import {workspaceStamp} from '../shared/workspace-stamp.ts'
import {initSchema,type Context} from '../server/store.ts'
import {source} from '../server/notices/messages.ts'
import {blank,collect,derive,iso} from '../server/companion/derive.ts'
import {badge} from '../server/companion/store.ts'
import {today} from '../server/today.ts'

test('真实本机通知 · 旧待办、已读与批量岗位协作',{timeout:60_000},async t=>{
  await using root=await mkdtempDisposable(join(tmpdir(),'nexus-notice-volume-'))
  for(const k of Object.keys(process.env))if(k.startsWith('NEXUS_'))delete process.env[k]
  Object.assign(process.env,{NEXUS_DATA_DIR:root.path,NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LIVE_MODEL:'0'})
  const {openCluster,localRoot}=await import('../server/postgres.ts')
  assert.equal(localRoot,root.path)
  const {createApi}=await import('../server/api.ts')
  const db=await openCluster()
  try{
    const {pool}=db
    await initSchema(pool)
    const app=await createApi(pool,0)
    try{
      const base=await app.listen({host:'127.0.0.1',port:0})
      const first=await fetch(base+'/v1/session')
      const session=await first.json()
      const headers={'x-session-revision':String(session.rev),'x-workspace-scope':workspaceStamp(session),
        'content-type':'application/json','sec-fetch-site':'same-origin',origin:base,
        cookie:first.headers.getSetCookie().map(v=>v.split(';')[0]).join('; ')}
      const call=(query='',id?:string)=>fetch(base+'/v1/chat/notices'+query,{
        method:id?'POST':'GET',headers,body:id?JSON.stringify({op:'read',id}):undefined,redirect:'error'})
      const get=async(page=1)=>{
        const result=await call(page===1?'':'?page='+page)
        assert.equal(result.status,200)
        return result.json()
      }
      const identities=(await pool.query<Context>('SELECT id AS tenant,actor,rev FROM sessions')).rows
      assert.equal(identities.length,1)
      const owner=identities[0]
      assert.equal(owner.actor,'director')
      const job=randomUUID()
      await pool.query("INSERT INTO flows(tenant,scope,body) VALUES($1,'companion-director',$2)",
        [owner.tenant,{entries:[],ignored:[],settings:{quiet:false}}])
      await pool.query("INSERT INTO live_jobs(id,tenant,scope,body) VALUES ($1,$2,'live-lin',$3)",
        [job,owner.tenant,{id:job,rev:1,goal:'不显示在收件人的提醒',status:'active',runs:[]}])
      const send=async(n:number)=>{
        await pool.query(`INSERT INTO live_handoffs(id,tenant,job,source_rev,sender,recipient,question,excerpt,status,expires,updated)
          SELECT gen_random_uuid(),$1,$2,1,'lin','director','具体问题','私有转述','pending',
            now()+interval '1 day',now() FROM generate_series(1,$3::int)`,[owner.tenant,job,n])
      }
      const all=source(pool,async()=>[])
      const ids=(items:NoticeItem[])=>items.map(m=>m.id)
      await send(201)
      await t.test('同一时间的 201 封协作按稳定顺序翻页，不能靠标记前面 60 条已读才能看到最后一封',async()=>{
        const a=await get(),b=await get(2)
        assert.equal(a.unread,201)
        assert.equal(a.items.length,60)
        assert.equal(new Set(ids([...a.items,...b.items])).size,120)
        assert.deepEqual(a.paging,{page:1,pages:4,total:201})
        assert.equal(b.first.id,a.items[0].id)
        const c=await get(3),d=await get(4)
        assert.equal(d.items.length,21)
        const shown=[...a.items,...b.items,...c.items,...d.items]
        assert.equal(new Set(ids(shown)).size,201)
        assert.doesNotMatch(JSON.stringify(shown),/具体问题|私有转述|不显示在收件人/)
        await pool.query('UPDATE live_handoffs SET question=question WHERE id=$1',[shown[0].href.split('=')[1]])
        assert.deepEqual(ids((await get()).items),ids(a.items))
        assert.equal((await get(200)).paging.page,4)
        assert.ok(shown.every(item=>!item.read))
      })
      await t.test('错误页码不能顺带执行标记已读',async()=>{
        const before=await get()
        for(const page of ['0','1.2','-1','NaN','2&page=3']){
          const denied=await call('?page='+page,before.items[0].id)
          assert.equal(denied.status,400)
        }
        assert.equal((await get()).unread,before.unread)
      })
      await t.test('超过 2048 个仍有效的已读条目后，并发阅读与重复确认不会让早先已读的来信重新出现',async()=>{
        await send(1850)
        const mailbox=await all(owner)
        assert.equal(mailbox.items.length,2051)
        const selected=ids(mailbox.items)
        // Start at the previous on-disk capacity using real, active event IDs.
        await pool.query(`INSERT INTO flows(tenant,scope,body) VALUES($1,'notices-director',$2)
          ON CONFLICT(tenant,scope) DO UPDATE SET body=EXCLUDED.body`,[owner.tenant,{read:selected.slice(0,2048)}])
        assert.equal((await get()).unread,3)
        const results=await Promise.all([...selected.slice(2048),selected.at(-1)!].map(id=>call('',id)))
        assert.ok(results.every(r=>r.status===200))
        const current=await get()
        assert.equal(current.unread,0)
        const history=await all(owner)
        assert.ok(history.items.every(m=>m.read))
        assert.doesNotMatch(JSON.stringify((await pool.query("SELECT body FROM flows WHERE scope='notices-director'")).rows),
          /私有转述|具体问题|handoff|live-|http/)
        const old=history.items[0]
        const id=old.href.split('=')[1]
        await pool.query("UPDATE live_handoffs SET status='accepted',updated=clock_timestamp() WHERE id=$1",[id])
        const changed=await get()
        assert.equal(changed.unread,1)
        assert.equal(changed.items[0].href,old.href)
        assert.notEqual(changed.items[0].id,old.id)
        assert.equal((await call('',old.id)).status,409)
        await pool.query("UPDATE live_handoffs SET status='withdrawn',updated=clock_timestamp() WHERE id=$1",[id])
        assert.equal((await get()).unread,0)
        assert.equal((await call('',changed.items[0].id)).status,409)
        await pool.query("UPDATE live_handoffs SET expires=now()-interval '1 second'")
        const empty=await get(34)
        assert.deepEqual(empty.items,[])
        assert.equal(empty.unread,0)
      })
      await t.test('勿扰时段 · 预约到点后排在新协作和普通建议之前，已读后不再弹出',async()=>{
        await send(61)
        const n=Date.now()
        const clock=(minutes:number)=>{
          const d=new Date(n+minutes*60_000)
          return [d.getHours(),d.getMinutes()].map(v=>String(v).padStart(2,'0')).join(':')
        }
        const book=blank()
        book.settings={...book.settings,quiet:true,from:clock(-10),to:clock(10)}
        const add=(quote:string,ms:number)=>collect(book,derive({source:'note',quote,ref:randomUUID(),at:iso(ms)}),ms)!
        const due=add('我会核对库存',n-120_000)
        due.remindAt=iso(n-60_000)
        due.localOnly=true
        add('我会核对报价',n-3_000)
        await pool.query("UPDATE flows SET body=$2 WHERE tenant=$1 AND scope='companion-director'",[owner.tenant,book])
        const a=await get(),b=await get(2)
        assert.equal(a.unread,63)
        assert.equal(a.quietUnread,1)
        assert.equal(a.items[0].title,due.text)
        assert.equal(b.first.id,a.items[0].id)
        assert.ok((await all(owner)).localOnly?.has(a.items[0].id))
        assert.deepEqual(await badge(pool,owner),{count:1})
        const focus=(await today(pool,owner)).focus.find(v=>v.area==='companion')
        assert.match(focus?.title??'',/1 条预约提醒/)
        assert.doesNotMatch(JSON.stringify(focus),/库存|报价/)
        const read=await (await call('',a.items[0].id)).json()
        assert.equal(read.unread,62)
        assert.equal(read.quietUnread,0)
      })
    }finally{await app.close()}
  }finally{await db.stop()}
})
