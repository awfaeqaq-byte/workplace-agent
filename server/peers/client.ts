import {randomBytes,createHash} from 'node:crypto'
import {lstat,readFile,rename,unlink,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {z} from 'zod'
import {label,asMember,workActions,workFields,workRuntime,type Investigate} from './work.ts'
import {sensitive} from '../chat/content.ts'
import {fail,type Context} from '../store.ts'
import {inviteCode,peerAdmin,peerInvite} from './admin.ts'
import {publicPeerFetch,publicPeerOrigin} from './transport.ts'

// A local deployment can pin the group endpoint, including a loopback test hub.
export function peerOrigin(input:string){
  const url=new URL(input)
  if(input!==url.origin||url.username||url.password||
    !(url.protocol==='https:'||url.protocol==='http:'&&url.hostname==='127.0.0.1'&&url.port))
    throw Error('小组中继需要 HTTPS 来源，不能附带路径或登录信息。')
  return url.origin
}
const text=(limit:number)=>z.string().trim().min(1).max(limit).refine(x=>x.isWellFormed()&&!sensitive(x))
const question=text(300),answer=text(600)
export const peerAction=z.discriminatedUnion('op',[
  ...workActions,
  z.strictObject({op:z.literal('join'),code:inviteCode,origin:z.string().max(266).optional()}),
  z.strictObject({...asMember,op:z.literal('ask'),to:label,id:z.uuid(),question}),
  z.strictObject({...asMember,op:z.literal('reply'),id:z.uuid(),answer}),
  z.strictObject({...asMember,op:z.literal('cancel'),id:z.uuid()}),
  z.strictObject({...asMember,op:z.literal('permit'),from:label,question,answer}),
  z.strictObject({...asMember,op:z.literal('revoke')}),
  z.strictObject({...asMember,op:z.literal('leave')}),
])
type Action=z.infer<typeof peerAction>
const time=z.number().int().nonnegative()
const ticket=z.strictObject({
  id:z.uuid(),from:label,to:label,question:z.string().max(300),answer:z.string().max(600).optional(),
  status:z.enum(['pending','answered','cancelled']),created:time,expires:time,
})
const mailbox=z.strictObject({name:label,peers:z.array(label),tickets:z.array(ticket).max(200),now:time})
type Ticket=z.infer<typeof ticket>
type Contact={
  name:string
  pending:number
  lastAt?:number
  last?:'sent'|'received'|'answered'|'replied'|'cancelled'
}

// The relay supplies creation time only. A response changes the direction
// label but does not invent a newer timestamp or extend the retention window.
function contactList({name,now,peers,tickets}:z.infer<typeof mailbox>){
  const contacts=new Map<string,Contact>()
  for(const peer of peers)if(peer!==name)contacts.set(peer,{name:peer,pending:0})
  for(const t of tickets){
    const received=t.to===name
    const contact=contacts.get(received?t.from:t.to)
    if(!contact||t.expires<=now)continue
    if(received&&t.status==='pending')contact.pending++
    if(contact.lastAt!==undefined&&contact.lastAt>t.created)continue
    contact.lastAt=t.created
    contact.last=t.status==='cancelled'?'cancelled':t.status==='answered'?
      (received?'replied':'answered'):(received?'received':'sent')
  }
  return [...contacts.values()].sort((a,b)=>
    (b.lastAt??-1)-(a.lastAt??-1)||a.name.localeCompare(b.name))
}
const permission=z.strictObject({
  from:label,question,answer,after:time,until:time,expires:time,revision:time,id:z.uuid().optional(),
})
const binding=z.strictObject({
  origin:z.string(),tenant:z.string(),actor:z.enum(['lin','director']),token:z.string().regex(/^[a-f0-9]{64}$/),
  pending:z.string().optional(),name:label.optional(),permit:permission.optional(),...workFields,
})
type Binding=z.infer<typeof binding>
type Rule=Pick<z.infer<typeof permission>,'id'|'from'|'question'|'after'|'until'>
export function matchPermit(rule:Rule,name:string,tickets:Ticket[],now:number){
  if(now>=rule.until)return
  return tickets.filter(t=>t.to===name&&t.from===rule.from&&t.status==='pending'&&
    (!rule.id||t.id===rule.id)&&t.question===rule.question&&t.created>rule.after&&t.expires>now)
    .sort((a,b)=>a.created-b.created||a.id.localeCompare(b.id))[0]
}

const unavailable='暂时无法核对中继状态，请先刷新确认送达结果。'
class Offline extends Error{}
async function request(transport:typeof publicPeerFetch,origin:string,op:string,payload:object,token:string|undefined,stop:AbortSignal){
  try{
    const response=await transport(origin+'/v1/peers/'+op,{
      method:'POST',headers:{'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{})},
      body:JSON.stringify(payload),signal:AbortSignal.any([stop,AbortSignal.timeout(5500)]),redirect:'error',
    })
    if(!response.ok){await response.body?.cancel();return {status:response.status}}
    if(!response.body)throw Error()
    const reader=response.body.getReader()
    const chunks:Buffer[]=[]
    let size=0
    while(true){
      const part=await reader.read()
      if(part.done)break
      size+=part.value.length
      if(size>1_500_000){await reader.cancel();throw Error()}
      chunks.push(Buffer.from(part.value))
    }
    return {status:200,value:JSON.parse(Buffer.concat(chunks).toString()) as unknown}
  }catch{throw new Offline(unavailable)}
}
function confirmed(status:number,joining=false){
  if(status===200)return
  if(status===401)fail(422,joining?'邀请码已使用、无效或过期。':'小组身份已失效，请解除本机绑定并联系管理员。')
  if(status===404)fail(422,'该管家或工单已不可用。')
  if(status===409)fail(409,'此工单已变更，或操作编号与原内容不一致。请刷新。')
  if(status===429)fail(429,'中继请求频繁或信箱已满，请稍后再试。')
  if(status>=500)throw new Offline(unavailable)
  fail(422,'中继拒绝了这次请求，请核对内容。')
}
const digest=(value:string)=>createHash('sha256').update(value).digest('hex')
const duration=8*60*60_000

// One connector per private desktop profile. Keep the credential outside the
// browser, the team database, prompts and exports. Serialize UI and timer work.
export function peerClient(root:string,endpoint:string|undefined,
  authorized:(tenant:string,actor:string,revision:number)=>Promise<boolean>,investigate?:Investigate,
  options:{transport?:typeof publicPeerFetch;admin?:ReturnType<typeof peerAdmin>}={}){
  const fixed=endpoint?peerOrigin(endpoint):''
  const transport:typeof publicPeerFetch=options.transport??(fixed?((url,init)=>fetch(url,init)):publicPeerFetch)
  const admin=options.admin??peerAdmin(root)
  const file=join(root,'peer-device.json')
  const stop=new AbortController()
  let tail=Promise.resolve()
  let waiting=0
  function serial<T>(work:()=>Promise<T>,internal=false){
    if(!internal&&waiting>6)fail(429,'小组管家正在更新，请稍后重试。')
    waiting++
    const action=tail.then(()=>{stop.signal.throwIfAborted();return work()})
    tail=action.then(()=>{waiting--},()=>{waiting--})
    return action
  }
  async function read(){
    const f=await lstat(file).catch(e=>{if(e.code!=='ENOENT')throw e})
    if(!f)return
    if(!f.isFile()||f.size>320_000||f.nlink!==1||
       process.platform!=='win32'&&(f.uid!==process.getuid?.()||f.mode&0o077))fail(403,'请核对本机小组配置权限。')
    const safe=binding.safeParse(JSON.parse(await readFile(file,'utf8')))
    if(!safe.success)fail(409,'本机小组配置已损坏。')
    if(safe.data.origin!==(fixed||publicPeerOrigin(safe.data.origin)))fail(409,'小组地址已变化。请在原地址解除绑定后重试。')
    return safe.data
  }
  async function save(b:Binding){
    const tmp=file+'.'+randomBytes(8).toString('hex')
    try{
      await writeFile(tmp,JSON.stringify(b),{mode:0o600,flag:'wx'})
      await rename(tmp,file)
    }finally{await unlink(tmp).catch(()=>{})}
  }
  const send=(op:string,body:object,b:Binding)=>request(transport,b.origin,op,body,op==='join'?undefined:b.token,stop.signal)
  function parseMailbox(b:Binding,value:unknown){
    const parsed=mailbox.safeParse(value)
    if(!parsed.success||parsed.data.name!==b.name||
       parsed.data.tickets.some(t=>t.to!==b.name&&t.from!==b.name))return
    return parsed.data
  }
  async function sync(b:Binding){
    const data=await send('sync',{},b)
    confirmed(data.status)
    const box=parseMailbox(b,data.value)
    if(!box)throw new Offline(unavailable)
    return box
  }
  const runtime=workRuntime<Binding>({read,save,sync,authorized,signal:stop.signal,
    exclusive:fn=>serial(fn,true),
    reply:async(b,id,answer)=>{confirmed((await send('reply',{id,answer},b)).status)}
  },investigate)
  const empty={enabled:true,origin:fixed,tickets:[],peers:[]}
  const summary=(b:Binding)=>b.permit&&{question:b.permit.question,from:b.permit.from,expires:b.permit.expires}
  async function view(b:Binding){
    try{
      const box=await sync(b)
      if(runtime.reconcile(b,box))await save(b)
      const {name,peers,tickets}=box
      return {...empty,origin:b.origin,name,peers,tickets,canInvite:await admin.allowed(b),permit:summary(b),...runtime.snapshot(b)}
    }catch(e){
      if((e as {statusCode?:number}).statusCode===422){
        runtime.stop()
        delete b.work
        delete b.delegate
        delete b.permit
        await save(b)
        return {...empty,origin:b.origin,name:b.name,revoked:true,offline:true}
      }
      if(e instanceof Offline)return {...empty,origin:b.origin,name:b.name,offline:true,...runtime.snapshot(b,true),
        permit:b.permit&&{from:b.permit.from,expires:b.permit.expires,question:''}}
      throw e
    }
  }
  async function owned(s:Context){
    const b=await read()
    if(s.device||s.actor!=='lin'&&s.actor!=='director'||b&&(s.tenant!==b.tenant||s.actor!==b.actor))
      fail(403,'请回到已配对的原个人工作区。')
    return {device:b,actor:s.actor}
  }
  async function operate(s:Context,cmd?:Action){
    const owner=await owned(s)
    let b=owner.device
    if(cmd&&cmd.op!=='join'&&cmd.as&&b?.name!==cmd.as)fail(409,'本机管家已更换，请重新确认。')
    if(cmd?.op==='leave'){
      runtime.stop()
      if(b)await unlink(file)
      return empty
    }
    if(cmd?.op==='join'){
      if(b?.name)fail(409,'本机已绑定小组。')
      const origin=fixed||b?.origin||publicPeerOrigin(cmd.origin??'')
      if(cmd.origin!==undefined&&publicPeerOrigin(cmd.origin)!==origin)
        fail(409,'邀请中的中继与本机当前地址不同，未发送邀请码。')
      // Preserve the same token across a lost join response; never save the code.
      if(!b||b.pending!==digest(cmd.code)){
        b={origin,tenant:s.tenant,actor:owner.actor,token:randomBytes(32).toString('hex'),pending:digest(cmd.code)}
        await save(b)
      }
      const result=await send('join',{code:cmd.code,token:b.token},b)
      if(result.status===401)await unlink(file)
      confirmed(result.status,true)
      const joined=z.strictObject({name:label}).safeParse(result.value)
      if(!joined.success)throw new Offline(unavailable)
      b.name=joined.data.name
      delete b.pending
      await save(b)
      return view(b)
    }
    if(!b?.name){
      if(cmd)fail(409,'请先加入小组。')
      return b?.pending?{...empty,origin:b.origin,pending:true}:empty
    }
    if(runtime.expire(b,s.rev))await save(b)
    if(!cmd)return view(b)
    if(cmd.op==='investigate'||cmd.op==='discard'||cmd.op==='delegate'||cmd.op==='undelegate'){
      if(cmd.op==='delegate'&&b.permit&&b.permit.expires>Date.now())fail(409,'请先撤销固定答复授权。')
      await runtime.manage(b,s.rev,cmd)
    }else if(cmd.op==='revoke'){
      delete b.permit
      await save(b)
    }else if(cmd.op==='permit'){
      if(b.delegate)fail(409,'请先撤销后台调查授权。')
      const current=await sync(b)
      if(!current.peers.includes(cmd.from))fail(422,'请选择小组中的其他管家。')
      if(b.permit&&b.permit.expires>Date.now())fail(409,'请先撤销原有的自动答复授权。')
      b.permit={from:cmd.from,question:cmd.question,answer:cmd.answer,after:current.now,
        until:current.now+duration,expires:Date.now()+duration,revision:s.rev}
      await save(b)
    }else{
      const {op,as:_member,...fields}=cmd
      const result=await send(op,fields,b)
      confirmed(result.status)
      if(op==='reply'||op==='cancel'){
        runtime.drop(b,cmd.id)
        await save(b)
      }
    }
    return view(b)
  }
  async function automatic(){
    const b=await read()
    const p=b?.permit
    if(!p||!b?.name)return
    const active=async()=>p.expires>Date.now()&&p.expires-duration<=Date.now()&&
      await authorized(b.tenant,b.actor,p.revision)
    const clear=async()=>{delete b.permit;await save(b)}
    if(!await active())return clear()
    try{
      const box=await sync(b)
      if(box.now>=p.until||!box.peers.includes(p.from))return clear()
      const match=matchPermit(p,b.name,box.tickets,box.now)
      if(!match){if(p.id)await clear();return}
      // Bind before dispatch. A lost receipt may only retry this exact ticket.
      if(!p.id){p.id=match.id;await save(b)}
      if(!await active())return clear()
      const result=await send('reply',{id:match.id,answer:p.answer},b)
      confirmed(result.status)
      await clear()
    }catch(e){
      if([409,422].includes((e as {statusCode?:number}).statusCode??0))await clear()
      else throw e
    }
  }
  return {
    // Sidebar polling must not run view()/operate(): those paths can reconcile
    // work, expire permissions or clear local state on an authorization error.
    contacts:(s:Context)=>serial(async()=>{
      const current=()=>authorized(s.tenant,s.actor,s.rev)
      if(!await current())fail(409,'身份已更新，请刷新后重试。')
      const {device:b}=await owned(s)
      if(!b?.name)return {enabled:true,contacts:[]}
      const data=await send('sync',{},b).catch(error=>{
        if(!(error instanceof Offline))throw error
      })
      if(!await current())fail(409,'身份已更新，请刷新后重试。')
      const box=data?.status===200?parseMailbox(b,data.value):undefined
      if(!box)return {enabled:true,name:b.name,offline:true,revoked:data?.status===401,contacts:[]}
      return {enabled:true,name:b.name,contacts:contactList(box)}
    }),
    invite:(s:Context,input:unknown)=>serial(async()=>{
      const cmd=peerInvite.parse(input)
      const {device:b}=await owned(s)
      if(!b?.name||b.name!==cmd.as||!await admin.allowed(b))fail(403,'仅已授权的本机管理员可以邀请队友。')
      const current=()=>authorized(s.tenant,s.actor,s.rev)
      if(!await current())fail(409,'身份已更新，请刷新后重试。')
      const box=await sync(b).catch(()=>fail(422,'请先确认本机管家仍连接到小组。'))
      if(box.name===cmd.member||box.peers.includes(cmd.member))fail(409,'这个代号已加入小组。')
      if(!await current())fail(409,'身份已更新，未生成邀请。')
      const invitation=await admin.issue(b,cmd.member,stop.signal)
      if(!await current())fail(409,'身份已更新，已隐藏邀请。请等 15 分钟后再试。')
      return invitation
    }),
    invoke:(s:Context,cmd?:Action)=>serial(async()=>{
      if(!await authorized(s.tenant,s.actor,s.rev))fail(409,'身份已更新，请刷新后重试。')
      try{return await operate(s,cmd)}catch(e){if(e instanceof Offline)fail(422,unavailable);throw e}
    }),
    tick:()=>waiting?Promise.resolve():serial(async()=>{
      await automatic()
      if(!investigate)return
      const b=await read()
      if(!b?.name)return
      try{await runtime.pump(b)}
      catch(e){
        if((e as {statusCode?:number}).statusCode!==422)throw e
        runtime.stop()
        delete b.delegate
        delete b.work
        await save(b)
      }
    }),
    close:async()=>{stop.abort();await tail;await runtime.wait()},
  }
}
