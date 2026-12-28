import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {mkdir,mkdtempDisposable,readFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {setTimeout as wait} from 'node:timers/promises'
import {peerAction,peerClient} from '../../server/peers/client.ts'
import {openHub} from '../../server/peers/hub.ts'
import type {Investigate} from '../../server/peers/work.ts'
import type {PeerDelegate,PeerWork} from '../../shared/peer-work.ts'

const owner={tenant:'bob-desktop',actor:'lin',rev:1} as const
const sender={tenant:'alice-desktop',actor:'director',rev:3} as const
const result={draft:'留在本机的草稿',findings:'本机分析',refs:['本地依据'],receipt:'本岗执行中心任务2项，主动调查3项。'}
const question='【委托】请核对联调进度。'
const request=()=>({op:'ask',to:'bob',question,id:randomUUID()} as const)
const grant={op:'delegate',from:'alice',source:'runtime',mode:'receipt'} as const
type State={
  tickets:{id:string;status:string;answer?:string}[]
  work?:PeerWork[];delegate?:PeerDelegate;offline?:boolean;revoked?:boolean;permit?:unknown;replayed?:boolean
}

// Two separate profiles and a real SQLite hub on an ephemeral loopback port.
// Faults only affect Bob. Stopping the hub closes the socket and the database.
async function pair(){
  const dir=await mkdtempDisposable(join(tmpdir(),'nexus-peer-recovery-'))
  const hubPath=join(dir.path,'relay'),bobPath=join(dir.path,'bob'),alicePath=join(dir.path,'alice')
  await Promise.all([bobPath,alicePath].map(d=>mkdir(d,{mode:0o700})))
  async function start(port:number){
    const hub=openHub(hubPath)
    hub.server.listen(port,'127.0.0.1')
    await once(hub.server,'listening')
    return hub
  }
  let hub=await start(0)
  const address=hub.server.address()
  assert(address&&typeof address==='object')
  const port=address.port,origin='http://127.0.0.1:'+port
  const calls:Parameters<Investigate>[1][]=[],replies:object[]=[]
  const release=Promise.withResolvers<void>()
  const run:Investigate=async(_s,input,signal)=>{
    calls.push(input)
    await release.promise
    signal.throwIfAborted()
    return result
  }
  const faults={
    revision:owner.rev as number,
    reply:'' as ''|'lost'|'not-received'|'invalid'|'accepted',
    sync:undefined as undefined|((res:Response)=>Promise<Response>|Response),
  }
  function connect(){
    return peerClient(bobPath,origin,
      async(tenant,actor,rev)=>tenant===owner.tenant&&actor===owner.actor&&rev===faults.revision,run,
      {transport:async(url,init)=>{
        assert.equal(new URL(url).origin,origin)
        if(url.endsWith('/reply')){
          replies.push(JSON.parse(String(init.body)))
          const fault=faults.reply
          faults.reply=''
          if(fault==='not-received')throw Error('请求未到达')
          if(fault==='invalid')return Response.json({ok:false})
          if(fault==='accepted')return Response.json({ok:true},{status:202})
          if(fault==='lost'){
            const res=await fetch(url,init)
            await res.text()
            throw Error('中继已入库，随后连接中断')
          }
        }
        const res=await fetch(url,init)
        return url.endsWith('/sync')&&faults.sync?faults.sync(res):res
      }})
  }
  const alice=peerClient(alicePath,origin,async()=>true)
  let bob=connect()
  const a=async(cmd?:unknown)=>await alice.invoke(sender,cmd===undefined?undefined:peerAction.parse(cmd)) as State
  const b=async(cmd?:unknown)=>await bob.invoke(owner,cmd===undefined?undefined:peerAction.parse(cmd)) as State
  await a({op:'join',code:hub.invite('alice')})
  await b({op:'join',code:hub.invite('bob')})
  const read=async()=>{
    const {token:_token,...state}=JSON.parse(await readFile(join(bobPath,'peer-device.json'),'utf8'))
    return JSON.stringify(state)
  }
  async function begin(mode:'review'|'receipt'='receipt'){
    const settings=await b({...grant,mode})
    assert(settings.delegate)
    await wait(3)
    const t=request()
    await a(t)
    await bob.tick()
    assert.equal(calls.length,1)
    return {id:t.id,grant:settings.delegate.id}
  }
  async function finish(){
    release.resolve()
    for(let i=0;i<150;i++){
      const work=JSON.parse(await read()).work as PeerWork[]|undefined
      if(!work?.some(w=>w.status==='running'))return b()
      await wait(5)
    }
    assert.fail('后台调查未退出运行状态')
  }
  async function interrupt(point:string){
    await bob.close()
    const fixture=fileURLToPath(new URL('./peer-interruption.mjs',import.meta.url))
    const child=spawn(process.execPath,[fixture,bobPath,origin,point],{stdio:['ignore','ignore','pipe'],timeout:10000})
    let errors=''
    child.stderr.on('data',chunk=>{errors+=chunk})
    const [exit]=await once(child,'close')
    assert.equal(exit,86,point+' '+errors)
    bob=connect()
  }
  return {a,b,begin,finish,faults,calls,replies,read,interrupt,
    tick:()=>bob.tick(),tasks:()=>bob.tasks(owner),
    current:async(cmd?:unknown)=>await bob.invoke({...owner,rev:faults.revision},cmd===undefined?undefined:peerAction.parse(cmd)) as State,
    disconnect:()=>hub.close(),reconnect:async()=>{hub=await start(port)},
    restart:async()=>{await bob.close();bob=connect()},
    revoke:()=>hub.revoke('bob'),
    async [Symbol.asyncDispose](){
      release.resolve()
      await Promise.all([alice.close(),bob.close()])
      await hub.close()
      await dir[Symbol.asyncDispose]()
    }}
}

export {pair,request,question,result,grant}
