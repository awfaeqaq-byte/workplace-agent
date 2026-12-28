import assert from 'node:assert/strict'
import {fork} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {once} from 'node:events'
import {mkdtemp,rm,writeFile} from 'node:fs/promises'
import {createServer} from 'node:http'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import type {TestContext} from 'node:test'
import {setTimeout as delay} from 'node:timers/promises'
import type {BridgeEntry,BridgeState,BusinessAction} from '../../shared/bridge.ts'
import type {LiveJob} from '../../shared/live.ts'
import {workspaceStamp} from '../../shared/workspace-stamp.ts'

type Reply=number|'confirmed'|'pending'|'no-number'|'other-object'|'partial'|'too-large'|'wrong-media'
type Plan={post?:Reply;get?:Reply;holdPost?:Promise<void>;holdGet?:Promise<void>}

// Count requests before parsing their bodies. Even an empty transport replay
// to a write endpoint is an extra request that the vendor has to deal with.
async function enterprise(t:TestContext,token:string){
  const plans=new Map<string,Plan>()
  const calls:{method:string;id:string;target:string;bytes:number}[]=[]
  const actions=new Map<string,BusinessAction>()
  const server=createServer(async(req,res)=>{
    if(req.headers.authorization!=='Bearer '+token){res.writeHead(401).end();return}
    const post=req.method==='POST'
    const path=req.url!.split('/')
    const id=post?String(req.headers['idempotency-key']):path[2]
    const target=post?path[2]:actions.get(id)?.target??''
    const log={method:req.method!,id,target,bytes:0}
    calls.push(log)
    const plan=plans.get(target)??{}
    if(post){
      let text=''
      req.setEncoding('utf8')
      for await(const chunk of req)text+=chunk
      log.bytes=Buffer.byteLength(text)
      if(!text){res.writeHead(400).end();return}
      const body:BusinessAction=JSON.parse(text)
      if(body.id!==id||body.target!==target||req.url!=='/tickets/'+target+'/notes'){res.writeHead(400).end();return}
      actions.set(id,body)
    }
    const row=actions.get(id)
    if(!row||!post&&req.url!=='/actions/'+id){res.writeHead(404).end();return}
    const mode=(post?plan.post:plan.get)??'confirmed'
    await (post?plan.holdPost:plan.holdGet)
    if(typeof mode==='number'){res.writeHead(mode).end();return}
    if(mode==='partial'){res.writeHead(200,{'content-type':'application/json'}).write('{');return}
    if(mode==='too-large'){res.writeHead(200,{'content-type':'application/json'}).end(' '.repeat(8200));return}
    const status=mode==='confirmed'?'confirmed':'pending'
    const media=mode==='wrong-media'?'application/json-seq':'application/json'
    res.writeHead(200,{'content-type':media}).end(JSON.stringify({
      id,kind:row.kind,target:mode==='other-object'?'WRONG':target,digest:row.digest,status,
      receipt:mode==='no-number'?undefined:(status==='confirmed'?'DONE-':'IN-')+target
    }))
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(async()=>{
    server.closeAllConnections()
    await new Promise<void>(done=>server.close(()=>done()))
  })
  const address=server.address()
  assert.ok(address&&typeof address!=='string')
  return {base:'http://127.0.0.1:'+address.port,plans,calls,actions,
    methods:(item:BridgeEntry)=>calls.filter(c=>c.id===item.id).map(c=>c.method)}
}

export async function until(predicate:()=>Promise<boolean>|boolean){
  for(let i=0;i<300;i++){
    if(await predicate())return
    await delay(15)
  }
  assert.fail('等待临时服务超时')
}

export async function setup(t:TestContext){
  for(const key of Object.keys(process.env))if(key.startsWith('NEXUS_'))delete process.env[key]
  const dir=await mkdtemp(join(tmpdir(),'nexus-bridge-recovery-'))
  const secret=randomBytes(32).toString('hex')
  const config=join(dir,'bridge.json')
  Object.assign(process.env,{NEXUS_DATA_DIR:dir,NEXUS_LIVE_MODEL:'0',NEXUS_DISABLE_LOCAL_MODEL:'1',
    NEXUS_BRIDGE_TOKEN:secret,NEXUS_BRIDGE_CONFIG:config})
  const vendor=await enterprise(t,secret)
  await writeFile(config,JSON.stringify({name:'本机测试工单',actors:['director','boss'],base:vendor.base,
    timeoutMs:2500,tokenEnv:'NEXUS_BRIDGE_TOKEN',kinds:['ticket_note']}))
  const {openCluster,localRoot}=await import('../../server/postgres.ts')
  const {initSchema}=await import('../../server/store.ts')
  const {createApi}=await import('../../server/api.ts')
  assert.equal(localRoot,dir)
  const db=await openCluster()
  assert.equal(db.reused,false)
  let app:Awaited<ReturnType<typeof createApi>>
  let origin=''
  t.after(async()=>{await app?.close();await db.stop();await rm(dir,{recursive:true,maxRetries:3})})
  await initSchema(db.pool)
  const restart=async()=>{
    await app?.close()
    app=await createApi(db.pool,0)
    origin=await app.listen({host:'127.0.0.1',port:origin?Number(new URL(origin).port):0})
  }
  await restart()
  // Keep the isolated postmaster in this test process. Interrupt only the
  // disposable API process after the vendor has taken the write.
  const interrupt=async(item:BridgeEntry,submit:()=>Promise<unknown>)=>{
    await app.close()
    const child=fork(new URL('./bridge-crash.mjs',import.meta.url),[new URL(origin).port],{execArgv:[]})
    const exited=once(child,'exit')
    try{
      const [url]=await once(child,'message',{signal:AbortSignal.timeout(10_000)})
      assert.equal(url,origin)
      const disconnected=assert.rejects(submit(),/fetch failed|socket|aborted/i)
      await until(()=>vendor.actions.has(item.id))
      child.kill('SIGKILL')
      await disconnected
    }finally{
      if(!child.killed)child.kill('SIGKILL')
      await exited
      await restart()
    }
  }
  async function login(team?:object){
    const cookies=new Map<string,string>()
    let rev:number|undefined
    async function call(path:string,body?:object,status=200){
      const headers=new Headers({'content-type':'application/json',cookie:[...cookies.values()].join('; ')})
      if(rev&&path!=='session')headers.set('x-session-revision',String(rev))
      if(path.startsWith('chat/notices')||path.startsWith('studio/watch?'))headers.set('x-workspace-scope',workspaceStamp({...session,device:session.team?.device}))
      const r=await fetch(origin+'/v1/'+path,{method:body?'POST':'GET',headers,body:JSON.stringify(body),
        signal:AbortSignal.timeout(6500),redirect:'error'})
      for(const value of r.headers.getSetCookie()){
        const pair=value.split(';')[0]
        cookies.set(pair.split('=')[0],pair)
      }
      const result=await r.json()
      assert.equal(r.status,status,path+' '+(result.message??''))
      return result
    }
    rev=(await call('session')).rev
    if(team)await call('team',team)
    const session=await call('session')
    rev=session.rev
    const switchTo=async(actor:string)=>{rev=(await call('demo/actor',{actor})).rev}
    const state=():Promise<BridgeState>=>call('bridge')
    const read=async(item:BridgeEntry)=>(await state()).outbox.find(a=>a.id===item.id)!
    const live=async():Promise<LiveJob>=>(await call('live')).jobs[0]
    const start=async()=>{
      await call('live',{op:'create',input:{goal:'核对生产记录',notes:'仅供本地复核。',query:'',urls:[],everyMinutes:1440}})
      await until(async()=>(await live()).status==='active')
    }
    const preview=async(target:string):Promise<BridgeEntry>=>{
      const j=await live()
      const response:BridgeState=await call('bridge',{op:'preview',job:j.id,rev:j.rev,kind:'ticket_note',target,message:'核对本次工单进度。'})
      return response.outbox.find(v=>v.target===target)!
    }
    const send=async(op:'approve'|'check',item:BridgeEntry,status=200,extra:object={})=>{
      const response:BridgeState=await call('bridge',{op,id:item.id,rev:item.rev,...op==='approve'?{confirmed:true}:{},...extra},status)
      if(status!==200)return item
      const row=response.outbox.find(a=>a.id===item.id)
      assert.ok(row)
      return row
    }
    const submit=async(target:string,plan:Plan)=>{
      vendor.plans.set(target,plan)
      return send('approve',await preview(target))
    }
    const control=async(op:'pause'|'resume'|'revoke')=>{
      const {id,rev}=await live()
      await call('live',{op,id,rev})
    }
    return {session,call,state,read,start,live,preview,send,submit,switchTo,control}
  }
  return {vendor,restart,login,interrupt,pool:db.pool}
}
