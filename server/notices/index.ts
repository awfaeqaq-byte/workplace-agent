import type {FastifyInstance,FastifyRequest} from 'fastify'
import type {Pool} from 'pg'
import {z} from 'zod'
import type {NoticeView} from '../../shared/notices.ts'
import type {ReceiptProgress} from '../bridge/progress.ts'
import {canRun} from '../kernel/catalog.ts'
import {codexEnabled} from '../chat/codex.ts'
import {fail,type Context} from '../store.ts'
import {deliver,wecomAddress} from './channels.ts'
import {markRead,reservations,source,type PendingInvites} from './messages.ts'
import {noticeRuntime} from './runtime.ts'

const version=z.union([z.literal('off'),z.uuid()])
const channel=z.enum(['mac','wecom'])
const command=z.union([
  z.strictObject({op:z.literal('read'),id:z.string().regex(/^[a-f0-9]{64}$/)}),
  z.strictObject({op:z.literal('enable'),channel:z.literal('mac'),version,confirmed:z.literal(true)}),
  z.strictObject({op:z.literal('enable'),channel:z.literal('wecom'),version,confirmed:z.literal(true),
    webhook:z.string().max(240).refine(wecomAddress)}),
  z.strictObject({op:z.literal('disable'),channel,version})
])
const path='/v1/chat/notices'
const query=z.strictObject({page:z.string().regex(/^[1-9]\d{0,8}$/).transform(Number).optional()})
const pageSize=60
export function registerNotices(app:FastifyInstance,pool:Pool,auth:(req:FastifyRequest)=>Promise<Context>,
  paired:(req:FastifyRequest)=>boolean,pending:PendingInvites,report?:(ok:boolean)=>void,receipts?:ReceiptProgress){
  const read=source(pool,pending,receipts)
  const runtime=noticeRuntime(s=>{
    if(!codexEnabled()||s.device||!['director','lin'].includes(s.actor))fail(403)
    return read(s)
  },deliver,Date.now,report,reservations(pool))
  let timer:NodeJS.Timeout|undefined
  app.addHook('onReady',async()=>{
    await runtime.tick()
    timer=setInterval(()=>void runtime.tick(),8000).unref()
  })
  app.addHook('preClose',async()=>{clearInterval(timer);await runtime.close()})

  function local(req:FastifyRequest,s:Context){
    const address=app.server.address(),h=req.headers
    return !!address&&typeof address!=='string'&&address.address==='127.0.0.1'&&req.socket.remoteAddress==='127.0.0.1'&&
      (h.host==='127.0.0.1:'+address.port||h.host==='localhost:'+address.port)&&h['sec-fetch-site']==='same-origin'&&
      !Object.keys(h).some(k=>/^(?:forwarded$|via$|x-forwarded-|x-real-ip$)/.test(k))&&
      !s.device&&['director','lin'].includes(s.actor)&&codexEnabled()&&paired(req)
  }
  async function owner(req:FastifyRequest){
    const s=await auth(req)
    if(!canRun(s.actor)||!req.headers['x-workspace-scope']||req.headers['x-session-revision']!==String(s.rev))
      fail(403,'请从当前岗位查看提醒。')
    return s
  }
  async function view(req:FastifyRequest,s:Context,requested=1):Promise<NoticeView>{
    const {items,quiet,quietUnread}=await read(s)
    await owner(req)
    const total=items.length,pages=Math.max(1,Math.ceil(total/pageSize))
    const page=Math.min(requested,pages),start=(page-1)*pageSize
    return {items:items.slice(start,start+pageSize),unread:items.filter(m=>!m.read).length,quiet,quietUnread,
      paging:{page,pages,total},...page>1&&!items[0]?.read&&{first:items[0]},...runtime.state(s,local(req,s))}
  }
  app.get(path,async req=>view(req,await owner(req),query.parse(req.query).page))
  app.post(path,{bodyLimit:2048},async req=>{
    const s=await owner(req)
    const {page}=query.parse(req.query)
    const cmd=command.parse(req.body)
    if(cmd.op==='read'){
      const messages=await read(s)
      const visible=new Set(messages.items.map(m=>m.id))
      if(!visible.has(cmd.id))fail(409,'这条提醒已更新。')
      await markRead(pool,s,cmd.id,visible)
    }else{
      if(!local(req,s)||req.headers.origin!=='http://'+req.headers.host)fail(403,'请在本机已配对的浏览器里管理通知。')
      if(cmd.channel==='mac'&&process.platform!=='darwin')fail(422,'此设备不支持 macOS 通知。')
      // Stop immediately after checking the owner and settings version.
      // Building a current inbox for the response must not delay cancellation.
      if(cmd.op==='disable')runtime.change(s,cmd,{items:[],quiet:false})
      else{
        const messages=await read(s)
        await owner(req)
        runtime.change(s,cmd,messages)
      }
    }
    return view(req,s,page)
  })
}
