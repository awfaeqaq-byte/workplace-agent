import type {FastifyInstance,FastifyRequest} from 'fastify'
import type {Pool} from 'pg'
import {z} from 'zod'
import {WorkFiles} from '../agent/files.ts'
import {type Context,fail} from '../store.ts'

const address={name:z.string().trim().min(1).max(140),version:z.uuid()}
const body=z.string().min(1).max(100000)
const request=z.discriminatedUnion('op',[
  z.strictObject({op:z.literal('new'),name:address.name,text:body}),
  z.strictObject({op:z.literal('read'),...address}),
  z.strictObject({op:z.literal('edit'),...address,text:body,confirmed:z.literal(true)}),
  z.strictObject({op:z.literal('remove'),...address,confirmed:z.literal(true)})
])
export function registerStudioFiles(app:FastifyInstance,pool:Pool,auth:(req:FastifyRequest)=>Promise<Context>){
  app.post('/v1/studio/files',async req=>{
    const session=await auth(req)
    if(req.headers['x-session-revision']!==String(session.rev))fail(409,'身份有变化，请重新打开文件。')
    const input=request.parse(req.body)
    const store=new WorkFiles(pool,session)
    if(input.op==='read'){
      const text=(await store.get(input.name,input.version)).toString('utf8')
      if(text.length>100000)fail(422,'请到管家电脑下载并精简这份文件，执行中心仅支持编辑十万字以内的文本。')
      return {text}
    }
    if(input.op==='remove'){
      await store.remove(input.name,input.version)
      return {removed:true}
    }
    const bytes=Buffer.from(input.text)
    const saved=input.op==='new'?await store.put(input.name,bytes):await store.update(input.name,input.version,bytes)
    const file=saved.find(f=>f.name.normalize('NFC').toLowerCase()===input.name.normalize('NFC').toLowerCase())
    return {file}
  })
}
