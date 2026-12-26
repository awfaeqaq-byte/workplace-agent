// Offline only. No credentials, network client, external join or room-wide DELETE.
// Review the upstream's implementation, not just the OpenAPI file (see docs/vexa.md).
import {createHash} from 'node:crypto'
import {lstat,readFile,realpath} from 'node:fs/promises'
import {isAbsolute,join,relative} from 'node:path'
import {z} from 'zod'
import {sensitive} from '../chat/content.ts'
import {transcriptLimit} from '../../shared/meeting-desk.ts'
import {offsetLabel} from '../../shared/meeting-minutes.ts'

const tag='v0.12.28',commit='f1a62fbbdfd2c98cb162582d82c31fe8102acc89'
const service='core/meetings/services/meeting-api/'
const api=service+'src/meeting_api/'
const manifest='core/meetings/routes.v1.json',contract='core/gateway/contracts/api.v1/api.schema.json'
const reviewed:Record<string,string>={
  LICENSE:'e58134de0f8ed66fe200dc1fe87af18e0a0650044d31bc0288e68a32ccf78c67',
  [manifest]:'73c8ea61e07a414eafec13fe3169a0a5923d0313a4390cd298b63068dd10427b',
  [contract]:'9c797dd570e6c0565794c3c98000849ffb2edfbb87c1af4318fdc0bd1c290ae7',
  [api+'bot_spawn/router.py']:'e0d73d60ce01497a189f2dd289aaa5fbaa2dba40ab782cbd070ab4662f68bc16',
  [api+'bot_spawn/service.py']:'af68705fd9f4a385adbeb13210faee2ac69d440129dde038a01d8d79d835c628',
  [api+'collector/app.py']:'885a9a8b35208f962c91a2c622a32f0aa8e2d4056a6829a88201af08945aaeec',
  [api+'collector/adapters.py']:'7d61b8c9c2935cfce1b9ca9c129fc870d6efdefb2b2c612595f53640f319c8c2',
  [api+'lifecycle/stop_router.py']:'e4fe20d99a438ac1c03cca3c9c73bb073880bf377e43c21b6d507201c4c837d7',
  [service+'tests/test_stop_route.py']:'636b145ea553fb9a9dc90a36e514ab7decc028d2094beec1d3abf164eb2ef41f',
  [service+'tests/test_continue_meeting.py']:'c55d8d631f6c75e7e9417be2d4ff53cd9c29b8bf489a1d2c55f27ced5bec6fdd'
}

export async function readLocalData(file:string){
  const info=await lstat(file)
  if(!info.isFile()||info.size>8*1024*1024)throw Error('文件缺失或超过限制。')
  return readFile(file)
}
export async function checkVexaCheckout(dir:string){
  const root=await realpath(dir)
  const checked=new Map<string,Buffer>()
  for(const [path,sum] of Object.entries(reviewed)){
    const file=join(root,path)
    const actual=relative(root,await realpath(file))
    if(isAbsolute(actual)||actual!==relative(root,file))throw Error('源码路径不一致。')
    const bytes=await readLocalData(file)
    if(createHash('sha256').update(bytes).digest('hex')!==sum)throw Error('关键文件与审阅版本不符。')
    checked.set(path,bytes)
  }
  const routes=JSON.parse(checked.get(manifest)!.toString()).routes as {method:string;path:string}[]
  const schema=JSON.parse(checked.get(contract)!.toString())
  const mounted=(method:string,path:string)=>routes.some(r=>r.method===method&&r.path===path)
  const stop='/bots/{platform}/{native_meeting_id}'
  if(!mounted('POST','/bots')||!mounted('GET','/transcripts/by-id/{meeting_id}')||
    !mounted('DELETE',stop)||!schema.paths[stop].delete||schema.info.version!=='1.5.0')throw Error('接口约定不匹配。')
  return {tag,commit,files:checked.size,api:schema.info.version,license:schema.info.license.name,
    exactMeetingRead:true,instanceStop:false,onlineEnabled:false,
    reason:'同一账户的同房间机器人及预约可能被一并停止。仅支持离线核对已授权的导出文件。'}
}

const timestamp=z.iso.datetime({offset:true})
const positive=z.number().int().positive().max(Number.MAX_SAFE_INTEGER)
const base={id:positive,platform:z.literal('google_meet'),native_meeting_id:z.string().regex(/^[a-z]{3}-[a-z]{4}-[a-z]{3}$/)}
const session=z.array(z.uuid()).length(1)
const receipt=z.object({...base,user_id:positive,created_at:timestamp,data:z.object({sessions:session})})
const times={status:z.literal('completed'),start_time:timestamp,end_time:timestamp}
const finished=z.object({...base,...times,user_id:positive,created_at:timestamp,shared:z.literal(false),
  data:z.object({sessions:session.optional()}).nullish()})
const phrase=z.object({
  segment_id:z.string().trim().min(1).max(256),completed:z.literal(true),
  start:z.number().min(0).max(14400),end:z.number().positive().max(14400),
  text:z.string().trim().min(1).max(1600),speaker:z.string().trim().max(48).nullish()
})
const transcript=z.object({...base,...times,segments:z.array(phrase).min(1).max(3000),data:z.object({sessions:session.optional()}).nullish()})
const restricted=(text:string)=>sensitive(text)||/https?:\/\/|meet\.google\.com|口令|密码|密钥|验证码|入会码|\b(?:bearer|passcode|password|token|secret|api[_-]?key)\b|[\r\n\u2028\u2029]/i.test(text)

// Inputs are the user's own files, not proof of authorization. A completed
// transcript lacks a mandatory session identifier, so the output is only a
// draft for human review. Never attach it to a live meeting or create tasks.
export function reviewVexaExports(started:unknown,meeting:unknown,document:unknown){
  const a=receipt.safeParse(started),b=finished.safeParse(meeting),c=transcript.safeParse(document)
  if(!a.success||!b.success||!c.success)throw Error('缺少单次入会回执、自有会议信息或定稿转写。')
  const spawn=a.data,final=b.data,doc=c.data
  const start=Date.parse(doc.start_time),end=Date.parse(doc.end_time)
  if(final.user_id!==spawn.user_id||Date.parse(spawn.created_at)!==Date.parse(final.created_at)||
    start!==Date.parse(final.start_time)||end!==Date.parse(final.end_time)||end<=start||end-start>14400000||
    [final,doc].some(x=>x.id!==spawn.id||x.native_meeting_id!==spawn.native_meeting_id||
      x.data?.sessions&&x.data.sessions[0]!==spawn.data.sessions[0]))
    throw Error('账户、会议编号、连接或时间范围不一致。')
  const seen=new Set<string>()
  const lines=doc.segments.sort((x,y)=>x.start-y.start).map(s=>{
    if(s.end<=s.start||s.end*1000>end-start+1000||seen.has(s.segment_id))throw Error('存在重复或越界的发言片段。')
    seen.add(s.segment_id)
    const who=s.speaker||'未标注'
    if(!/^[\p{L}\p{N} _·.（）()-]+$/u.test(who)||restricted(who)||restricted(s.text))
      throw Error('检测到凭据、链接或无法安全分行的发言，请先人工核查。')
    return '['+offsetLabel(Math.round(1000*s.start))+'] '+who+'：'+s.text
  })
  const text=lines.join('\n')
  if(text.length>transcriptLimit)throw Error('内容超出本机单次核对上限，请分段导出。')
  return text
}
