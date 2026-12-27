import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempDisposable,readFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {once} from 'node:events'
import {randomBytes,randomUUID} from 'node:crypto'
import {openHub} from '../server/peers/hub.ts'

const token=()=>randomBytes(32).toString('hex')
async function start(dir:string){
  const hub=openHub(dir)
  hub.server.listen(0,'127.0.0.1')
  await once(hub.server,'listening')
  const address=hub.server.address()
  assert.ok(address&&typeof address==='object')
  const {port}=address
  async function post(path:string,key:string,body:object={},status=200){
    const res=await fetch('http://127.0.0.1:'+port+'/v1/peers/'+path,{
      method:'POST',headers:{'content-type':'application/json',...key&&{authorization:'Bearer '+key}},
      body:JSON.stringify(body)
    })
    const data=await res.json()
    assert.equal(res.status,status,JSON.stringify(data))
    assert.equal(res.headers.get('cache-control'),'no-store')
    return data
  }
  return {...hub,post,async [Symbol.asyncDispose](){await hub.close()}}
}

test('独立中继 · 每台设备单独入组，邀请码限时且不能换凭据，重启后可离线收件',async()=>{
  await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-hub-'))
  const a=token(),b=token(),c=token()
  const message={id:randomUUID(),to:'bob',question:'A3 的最近检查时间？'}
  {
    await using hub=await start(dir.path)
    assert.throws(()=>hub.invite('../bad'))
    const code=hub.invite('alice')
    const enroll={code,token:a}
    assert.deepEqual(await hub.post('join','',enroll),{name:'alice'})
    await hub.post('join','',enroll)
    await hub.post('join','',{code,token:b},401)
    assert.throws(()=>hub.invite('alice'))
    await hub.post('sync',b,{},401)
    await hub.post('ask',a,message,404)
    await hub.post('join','',{code:hub.invite('bob'),token:b})
    await hub.post('join','',{code:hub.invite('carol'),token:c})
    await hub.post('ask',a,{...message,from:'carol'},400)
    await hub.post('ask',a,{...message,question:'x'.repeat(301)},400)
    await hub.post('ask',a,{...message,question:'x'.repeat(9000)},413)
    await hub.post('ask',a,{...message,to:'alice'},400)
    await Promise.all([hub.post('ask',a,message),hub.post('ask',a,message)])
    await hub.post('ask',a,{...message,question:'不同问题'},409)
    await hub.post('ask',a,{...message,to:'carol'},409)
    const data=await readFile(join(dir.path,'hub.sqlite'))
    assert.ok(!data.includes(a)&&!data.includes(code))
  }
  await using hub=await start(dir.path)
  const sync=await hub.post('sync',b)
  assert.deepEqual(sync.peers,['alice','carol'])
  assert.equal(sync.tickets.length,1)
  const t=sync.tickets[0]
  assert.deepEqual(t,{...message,from:'alice',created:t.created,expires:t.created+86400000,status:'pending'})
  assert.deepEqual((await hub.post('sync',c)).tickets,[])
  const reply={id:t.id,answer:'最近核查时间为 12:30。'}
  await hub.post('reply',c,reply,404)
  await hub.post('reply',a,reply,404)
  await hub.post('cancel',b,{id:t.id},404)
  await hub.post('reply',b,{...reply,answer:'a'.repeat(601)},400)
  await hub.post('reply',b,reply)
  await hub.post('reply',b,reply)
  await hub.post('reply',b,{...reply,answer:'另一条'},409)
  assert.deepEqual((await hub.post('sync',a)).tickets,[{...t,...reply,status:'answered'}])
  await hub.post('cancel',a,{id:t.id})
  await hub.post('cancel',a,{id:t.id})
  await hub.post('reply',b,reply,409)
  await hub.post('ask',a,message,409)
  assert.deepEqual((await hub.post('sync',b)).tickets,[{...t,status:'cancelled',question:''}])
})

test('独立中继 · CLI 在运行期间发邀请或撤销。撤销清除往来内容，旧凭据立即失效',async()=>{
  await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-hub-'))
  await using hub=await start(dir.path)
  const admin=openHub(dir.path)
  try{
    const a=token(),b=token(),code=admin.invite('bob')
    await hub.post('join','',{code:admin.invite('alice'),token:a})
    await hub.post('join','',{code,token:b})
    await hub.post('ask',a,{id:randomUUID(),to:'bob',question:'测量记录'})
    admin.revoke('bob')
    await hub.post('join','',{code,token:b},401)
    await hub.post('sync',b,{},401)
    const result=await hub.post('sync',a)
    assert.ok(Number.isSafeInteger(result.now))
    assert.deepEqual(result,{name:'alice',peers:[],tickets:[],now:result.now})
    assert.throws(()=>admin.invite('bob'))
  }finally{await admin.close()}
})

test('独立中继 · 邀请到期、工单过期、过期后拒答和未授权访问限制',async t=>{
  await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-hub-'))
  await using hub=await start(dir.path)
  let now=Date.now()
  t.mock.method(Date,'now',()=>now)
  const code=hub.invite('alice'),a=token(),b=token()
  now+=15*60000
  await hub.post('join','',{code,token:a},401)
  await hub.post('join','',{code:hub.invite('alice'),token:a})
  await hub.post('join','',{code:hub.invite('bob'),token:b})
  const id=randomUUID()
  await hub.post('ask',a,{id,to:'bob',question:'上次检查是什么时候？'})
  now+=86400000
  await hub.post('reply',b,{id,answer:'过期答案'},404)
  assert.deepEqual((await hub.post('sync',a)).tickets,[])
  for(let i=0;i<30;i++)await hub.post('join','',{code,token:a},401)
  await hub.post('join','',{code,token:a},429)
  await hub.post('sync',a)
})
