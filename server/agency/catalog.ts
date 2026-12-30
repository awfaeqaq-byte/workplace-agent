import {Ajv,type ValidateFunction} from 'ajv'
import type {AgencyAction,Capability} from '../../shared/agency.ts'
import {encode,forbidden,hash,object} from './json.ts'

type Command={cap:Capability;validate:ValidateFunction}
const cache=new Map<string,ValidateFunction>()
const effects=['read','schedule','wait','private','deliver','collaborate','write']
function validator(schema:Record<string,unknown>){
  const key=hash(schema)
  const have=cache.get(key)
  if(have)return have
  // Only host-supplied, local JSON schemas. Do not follow references or mutate inputs.
  const ajv=new Ajv({strict:true,strictRequired:false,allowUnionTypes:true,ownProperties:true,
    addUsedSchema:false,logger:false,validateFormats:false})
  if(/"\$(?:ref|id|async|dynamicRef)"\s*:/.test(encode(schema)))throw Error('能力定义必须独立。')
  let valid:ValidateFunction
  try{valid=ajv.compile(schema)}catch{throw Error('能力定义无法验证。')}
  if(cache.size>=64)cache.delete(cache.keys().next().value!)
  cache.set(key,valid)
  return valid
}
export function catalogFor(catalog:Capability[]){
  if(!Array.isArray(catalog)||!catalog.length||catalog.length>80||encode(catalog).length>60000)
    throw Error('缺少有效能力目录。')
  const commands=new Map<string,Command>()
  for(const cap of catalog){
    if(!object(cap)||typeof cap.name!=='string'||!/^[\p{L}\p{N}_.:-]{1,96}$/u.test(cap.name)||
      forbidden(cap.name)||commands.has(cap.name)||!effects.includes(cap.effect)||
      typeof cap.description!=='string'||!cap.description.trim()||!object(cap.inputSchema)||
      cap.inputSchema.type!=='object'||!object(cap.inputSchema.properties)||Object.hasOwn(cap.inputSchema.properties,'op'))
      throw Error('能力目录含重复或无效声明。')
    if((cap.effect==='write'||cap.effect==='collaborate')&&cap.reviewed!==true)continue
    for(const paths of [cap.evidencePaths,cap.exactEvidencePaths]){
      if(paths!==undefined&&(!Array.isArray(paths)||cap.effect!=='read'||!paths.length||
          paths.some(k=>typeof k!=='string'||!k||k.split('.').some(path=>!path||forbidden(path)))))
        throw Error('能力的证据字段无效。')
    }
    if(cap.exactEvidencePaths&&(!cap.evidencePaths||cap.exactEvidencePaths.some(p=>cap.evidencePaths!.includes(p))))
      throw Error('整行依据与普通字段必须分别声明。')
    if(cap.checkedText!==undefined&&(typeof cap.checkedText!=='string'||!cap.checkedText.trim()||!Object.hasOwn(cap.inputSchema.properties,cap.checkedText)))
      throw Error('没有声明待核验字段。')
    if(cap.completeWhen!==undefined){
      const rule=cap.completeWhen
      if(cap.effect!=='deliver'||!object(rule)||typeof rule.field!=='string'||typeof rule.equals!=='string'||
        !rule.field.trim()||!rule.equals.trim()||!Object.hasOwn(cap.inputSchema.properties,rule.field))throw Error('缺少有效的完成条件字段。')
    }
    if(cap.equivalence!==undefined){
      const rule=cap.equivalence
      const fields=cap.inputSchema.properties
      if(!object(rule)||!['private','collaborate','write','deliver'].includes(cap.effect)||
         Object.keys(rule).some(k=>!['trim','requestId'].includes(k))||
         (rule.trim!==undefined&&(!Array.isArray(rule.trim)||!rule.trim.length))||
         (rule.requestId!==undefined&&typeof rule.requestId!=='string'))
        throw Error('动作等价约束无效。')
      const keys=[...(rule.trim??[]),...(rule.requestId===undefined?[]:[rule.requestId])]
      if(!keys.length||new Set(keys).size!==keys.length||keys.some(k=>typeof k!=='string'||!k.trim()||forbidden(k)||
        !Object.hasOwn(fields,k)||!object(fields[k])||fields[k].type!=='string')||
        (rule.requestId!==undefined&&rule.requestId===cap.checkedText))throw Error('动作等价约束缺少有效字段。')
    }
    const schema={...cap.inputSchema,additionalProperties:false}
    commands.set(cap.name,{cap:{...cap,inputSchema:schema},validate:validator(schema)})
  }
  if(!commands.size)throw Error('本次没有获准能力。')
  return commands
}
export function issueFor(action:AgencyAction,commands:Map<string,Command>){
  const {op,...args}=action
  const command=commands.get(op)
  if(!command)return '该能力不存在或未经宿主授权。'
  if(Buffer.byteLength(encode(action))>32768)return '动作过长。'
  if(!command.validate(args)){
    const issue=command.validate.errors?.[0]
    const props=Object.keys(command.cap.inputSchema.properties as Record<string,unknown>)
    if(!props.length)return '此工具无参数，action 只能是 '+encode({op})+'。'
    return '参数未通过工具定义。允许字段 '+props.join('、')+'。'+(issue?.instancePath??'')+' '+(issue?.message??'')+
      (issue?.keyword==='additionalProperties'?'。移除未声明的字段 '+String(issue.params.additionalProperty):'')
  }
}
export type Catalog=ReturnType<typeof catalogFor>

/** Constrain decoding when the provider supports it. The server still validates the reply. */
export function proposalSchema(commands:Catalog){
  const text={type:'string',minLength:1,maxLength:500}
  const list={type:'array',maxItems:12,items:text}
  const basis={type:'array',maxItems:20,items:{type:'object',additionalProperties:false,
    properties:{event:{type:'integer',minimum:1},quote:text},required:['event','quote']}}
  const anyOf=[...commands.values()].map(({cap})=>{
    const {properties,required}=cap.inputSchema
    return {...cap.inputSchema,properties:{op:{type:'string',enum:[cap.name]},...(properties as object)},
      required:['op',...(Array.isArray(required)?required:[])]}
  })
  const pending={...list,description:'只有在当前已见回执之后仍缺的业务条件。已有材料满足要求时为 []。本次动作、等待本次动作的回执、前一次格式纠错均不算未决条件。'}
  return {type:'object',additionalProperties:false,properties:{criteria:list,facts:list,basis,expected:text,action:{anyOf},pending},
    required:['criteria','pending','facts','basis','expected','action']}
}
