import assert from 'node:assert/strict'
import {chmod,mkdtempDisposable,readFile,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {deviceHash,peerAdmin} from '../server/peers/admin.ts'
import {peerClient} from '../server/peers/client.ts'

const session={tenant:'alice-local',actor:'director',rev:1} as const
const origin='https://group.example.org'
const joinGroup={op:'join',origin,code:'a'.repeat(32)} as const
const invite={op:'invite',as:'alice',member:'bob',confirmed:true}
const box={name:'alice',peers:['carol'],tickets:[],now:30}
const send=async(url:string)=>Response.json(url.endsWith('/join')?{name:'alice'}:box)

test('空工作区只在主动加入时联系中继，地址和设备在丢回执或重启时保持一致',async()=>{
  await using tmp=await mkdtempDisposable(join(tmpdir(),'nexus-join-'))
  const tokens:string[]=[],codes:string[]=[]
  const transport=async(url:string,init:RequestInit)=>{
    assert(url.startsWith(origin+'/v1/peers/'))
    if(url.endsWith('/join')){
      assert(!new Headers(init.headers).has('authorization'))
      const {code,token}=JSON.parse(String(init.body))
      codes.push(code)
      assert.equal(code,joinGroup.code)
      tokens.push(token)
      if(tokens.length===1)throw Error('lost response')
    }
    return send(url)
  }
  const open=()=>peerClient(tmp.path,undefined,async()=>true,undefined,{transport})
  const first=open()
  assert.equal((await first.invoke(session)).origin,'')
  for(const address of [undefined,'http://127.0.0.1:4588','https://localhost','https://group.example.org/admin'])
    await assert.rejects(first.invoke(session,{...joinGroup,origin:address}))
  assert.equal(tokens.length,0)
  await assert.rejects(first.invoke(session,joinGroup),/暂时无法/)
  await first.close()
  const client=open()
  const pending=await client.invoke(session)
  assert('peerBinding' in pending)
  assert.match(pending.peerBinding,/^[a-f0-9]{64}$/)
  assert.deepEqual(pending,{enabled:true,pending:true,origin,tickets:[],peers:[],peerBinding:pending.peerBinding})
  await assert.rejects(client.invoke(session,{...joinGroup,origin:'https://another.example.org'}),/地址不同/)
  await assert.rejects(client.invoke({...session,tenant:'other'},joinGroup),/原个人工作区/)
  // An older tab can omit the relay for a pending enrollment. It must never
  // send its different invitation to the relay selected by a newer tab.
  await assert.rejects(client.invoke(session,{op:'join',code:'b'.repeat(32)}),/刷新/)
  assert.deepEqual(codes,[joinGroup.code])
  assert.equal(tokens.length,1)
  assert.deepEqual(await client.invoke(session),pending)
  const joined=await client.invoke(session,{op:'join',code:joinGroup.code})
  assert('name' in joined&&joined.name==='alice'&&'canInvite' in joined&&!joined.canInvite)
  assert.notEqual(joined.peerBinding,pending.peerBinding)
  await assert.rejects(client.invoke(session,{op:'leave'},pending.peerBinding),/小组绑定/)
  assert.equal(tokens.length,2)
  assert.equal(tokens[0],tokens[1])
  assert(!(await readFile(join(tmp.path,'peer-device.json'),'utf8')).includes(joinGroup.code))
  assert(!JSON.stringify(joined).includes(tokens[0]))
  await assert.rejects(client.invoke(session,joinGroup),/已绑定/)
  assert.equal((await client.invoke(session,{op:'leave'})).origin,'')
  await client.close()
  const locked=peerClient(tmp.path,'https://different.example.org',async()=>true,undefined,{transport})
  await assert.rejects(locked.invoke(session,joinGroup),/地址不同/)
  await locked.close()
})

test('核对待加入的设备后可更换邀请码，同时到达的旧页面确认不会再送出',async()=>{
  await using tmp=await mkdtempDisposable(join(tmpdir(),'nexus-join-retry-'))
  const sent:string[]=[]
  const client=peerClient(tmp.path,undefined,async()=>true,undefined,{transport:async(url,init)=>{
    assert.equal(url,origin+'/v1/peers/join')
    sent.push(JSON.parse(String(init.body)).code)
    throw Error('no reply')
  }})
  try{
    await assert.rejects(client.invoke(session,joinGroup),/暂时无法/)
    const before=await client.invoke(session)
    assert('peerBinding' in before)
    const change={op:'join',code:'c'.repeat(32)} as const
    await Promise.all([
      assert.rejects(client.invoke(session,change,before.peerBinding),/暂时无法/),
      assert.rejects(client.invoke(session,joinGroup,before.peerBinding),/小组绑定/),
    ])
    const after=await client.invoke(session)
    assert('peerBinding' in after&&before.peerBinding!==after.peerBinding)
    assert.deepEqual(sent,[joinGroup.code,change.code])
  }finally{await client.close()}
})

test('邀请只允许原设备和已核对的本人，浏览器无法替换命令、目标或冒领管理员权限',async()=>{
  await using tmp=await mkdtempDisposable(join(tmpdir(),'nexus-admin-'))
  const path=join(tmp.path,'peer-admin.json')
  const calls:string[][]=[]
  let valid=true,revoked=false,fail=false
  const code='z'.repeat(32)
  const admin=peerAdmin(tmp.path,async args=>{
    calls.push(args)
    if(fail)throw Object.assign(Error(code),{stderr:'secret '+code,stdout:code})
    return code+'\n'
  })
  const client=peerClient(tmp.path,undefined,async()=>valid,undefined,{admin,
    transport:async url=>revoked?new Response(null,{status:401}):send(url)})
  await client.invoke(session,joinGroup)
  const issue=(changes:object={})=>client.invite(session,{...invite,...changes})
  await assert.rejects(issue(),/仅已授权/)
  const b=JSON.parse(await readFile(join(tmp.path,'peer-device.json'),'utf8'))
  const config={member:'alice',host:'192.0.2.10',origin,deviceHash:deviceHash(b)}
  const configure=(extra:object={})=>writeFile(path,JSON.stringify({...config,...extra}),{mode:0o600})
  for(const bad of [{host:'-p 1234'},{host:'127.0.0.1;ls'},{member:'bob'},{origin:'https://example.org'},{deviceHash:'f'.repeat(64)}]){
    await configure(bad)
    await assert.rejects(issue(),/仅已授权/)
  }
  await configure()
  if(process.platform==='win32'){await client.close();return}
  await chmod(path,0o644)
  await assert.rejects(issue(),/仅已授权/)
  await chmod(path,0o600)
  const view=await client.invoke(session)
  assert('canInvite' in view&&view.canInvite)
  assert.notEqual(view.peerBinding,deviceHash(b))
  await assert.rejects(client.invite(session,invite,'0'.repeat(64)),/小组绑定/)
  assert.equal(calls.length,0)
  for(const extra of [{as:'bob'},{member:'alice'},{member:'carol'},{member:'x\n'},{member:'bob -x'},
    {member:'a;rm'},{host:'other'},{confirmed:false},{origin},{as:undefined}])await assert.rejects(issue(extra))
  await assert.rejects(client.invite({...session,tenant:'other'},invite),/原个人工作区/)
  await assert.rejects(client.invite({...session,device:'team'},invite),/原个人工作区/)
  valid=false
  await assert.rejects(issue(),/身份已更新/)
  valid=true
  revoked=true
  await assert.rejects(issue(),/仍连接/)
  revoked=false
  assert.equal(calls.length,0)
  const result=await issue()
  assert.equal(calls.length,1)
  assert.equal(calls[0].at(-2),'ubuntu@192.0.2.10')
  assert.match(calls[0].at(-1)!,/hub-cli\.ts invite bob$/)
  assert.deepEqual(result,{origin,member:'bob',expires:result.expires,code})
  assert(result.expires>Date.now()+14*60_000&&result.expires<=Date.now()+15*60_000)
  assert(!(await readFile(join(tmp.path,'peer-device.json'),'utf8')).includes(code))
  const state=JSON.stringify(await client.invoke(session))
  for(const secret of [code,b.token,config.host,config.deviceHash])assert(!state.includes(secret))
  fail=true
  await assert.rejects(issue(),e=>e instanceof Error&&!e.message.includes(code)&&e.message.includes('未能确认'))
  await client.close()
})
