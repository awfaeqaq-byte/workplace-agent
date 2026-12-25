import {z} from 'zod'
import {isIP} from 'node:net'
import {sensitive} from '../chat/content.ts'
import {readOnlyAddress} from '../agent/network.ts'

// No query operators, identifiers that look like phone numbers, URLs,
// credentials, control characters, or free-form domain/path templates.
function publicSubject(text:string){
  return !text||/^[\p{L}\p{N}][\p{L}\p{N} -]*$/u.test(text)&&/\p{L}/u.test(text)&&
    !/\d{7}|[a-z0-9]{20}|内部|机密|保密|密码|密钥|指令|身份证|手机号|令牌|(?:token|secret|apikey|password|ignoreinstructions)/i.test(text.replace(/[ -]/g,''))&&!sensitive(text)
}
function publicHost(name:string){
  try{
    return !isIP(name)&&/^(?=.{3,200}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,35}$/.test(name)&&
      readOnlyAddress('https://'+name+'/').hostname===name
  }catch{return false}
}
export const researchSchema=z.strictObject({
  confirmed:z.literal(true),
  topic:z.enum(['equipment','inventory','profit','public']),
  subject:z.string().trim().max(48).refine(publicSubject),
  domains:z.array(z.string().trim().toLowerCase().refine(publicHost)).max(6),
  provider:z.enum(['bing','brave']),
  budget:z.number().int().min(4).max(12)
}).refine(v=>v.topic!=='public'||v.subject.length>=2)
