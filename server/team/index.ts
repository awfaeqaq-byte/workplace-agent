import type {FastifyInstance,FastifyRequest} from 'fastify'
import type {Pool} from 'pg'
import {z} from 'zod'
import {teamRoles,type TeamAction} from '../../shared/team.ts'
import {fail,type Context} from '../store.ts'
import {sensitive} from '../chat/content.ts'
import {cookie,initTeams,readTeamIdentity} from './session.ts'
import {changeTeam,createSpace,redeem,teamView} from './store.ts'

export {readTeamIdentity} from './session.ts'
type Options={key:string;secure:boolean;expire:(s:Context)=>unknown}
const label=z.string().trim().min(1).max(40).refine(t=>!sensitive(t)&&!/(?:\p{Cc}|\p{Cf}|https?:|[<>]|(?:NX|NR)-[0-9A-F-]{10,}|[a-f0-9]{32})/iu.test(t))
const code=z.string().trim().max(60).toUpperCase().regex(/^N[XR](?:-[A-F0-9]{5}){8}$/)
const actor=z.enum(teamRoles)
const schema=z.discriminatedUnion('op',[
  z.strictObject({op:z.literal('create'),name:label,actor,label}),
  z.strictObject({op:z.literal('join'),code,label}),
  z.strictObject({op:z.literal('invite'),actor,restore:z.boolean().optional()}),
  z.strictObject({op:z.enum(['pair','recovery','clear'])}),
  z.strictObject({op:z.enum(['revoke','cancel']),id:z.uuid()}),
  z.strictObject({op:z.literal('logout'),allowLoss:z.boolean().optional()}),
])

export async function registerTeam(app:FastifyInstance,pool:Pool,auth:(req:FastifyRequest)=>Promise<Context>,options:Options){
  await initTeams(pool)
  const attempts=new Map<string,{until:number;n:number}>()
  function budget(ip:string){
    const now=Date.now()
    for(const [key,v] of attempts)if(v.until<=now)attempts.delete(key)
    const bucket=attempts.get(ip)??{until:now+60_000,n:0}
    bucket.n++
    attempts.set(ip,bucket)
    return bucket.n>40?Math.max(1,Math.ceil((bucket.until-now)/1000)):0
  }
  function stamp(req:FastifyRequest,rev:number){
    if(req.headers['x-session-revision']!==String(rev))fail(409,'登录状态已变化，请重新打开本页。')
  }
  app.get('/v1/team',async req=>{
    const s=await auth(req)
    stamp(req,s.rev)
    if(!s.device)fail(403,'请先进入团队工作区。')
    return teamView(pool,s)
  })
  app.post('/v1/team',{bodyLimit:2048},async(req,reply)=>{
    const cmd:TeamAction=schema.parse(req.body)
    const jar=cookie(req,options.key)
    const clear=()=>reply.clearCookie(jar.name,jar.attrs)
    if(cmd.op==='create'||cmd.op==='join'||cmd.op==='clear'){
      const active=await readTeamIdentity(pool,req,options.key)
      if(active)fail(409,'请先退出当前团队，再加入其他工作区。')
      if(cmd.op==='clear'){
        stamp(req,0)
        clear()
        return {reload:true}
      }
      const after=budget(req.ip)
      if(after){
        reply.header('Retry-After',String(after))
        fail(429,'同一来源加入团队的次数较多，请在 '+after+' 秒后用原凭证重试。')
      }
      // A trusted HTTPS reverse proxy exposes code redemption only. Space
      // creation always requires a local, authenticated demo session.
      const remote=options.secure&&jar.secure
      const demo=active===undefined&&!remote?await auth(req):undefined
      stamp(req,demo?.rev??0)
      if(cmd.op==='create'&&(!demo||remote||demo.device))fail(403,'仅支持从本机新建独立工作区。')
      const token=cmd.op==='create'?await createSpace(pool,demo!,cmd,jar):cmd.op==='join'?
        await redeem(pool,cmd.code,cmd.label,jar,options.expire):fail(400)
      reply.setCookie(jar.name,token,{...jar.attrs,maxAge:30*86400})
      return {reload:true}
    }
    const s=await auth(req)
    stamp(req,s.rev)
    if(!s.device)fail(403,'请先进入团队工作区。')
    const result=await changeTeam(pool,s,cmd,options.expire)
    if(cmd.op==='logout')clear()
    return result
  })
}
