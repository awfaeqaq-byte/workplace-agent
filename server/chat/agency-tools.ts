import type {Bag,Capability} from '../../shared/agency.ts'
import {tableCapabilities} from '../agency/table.ts'

export const stringArg=(maxLength:number)=>({type:'string',minLength:1,maxLength})
export function tool(name:string,effect:Capability['effect'],description:string,properties:Bag={},evidencePaths?:string[]):Capability{
  return {name,effect,description,inputSchema:{type:'object',additionalProperties:false,properties,required:Object.keys(properties)},
    ...(evidencePaths&&{evidencePaths})}
}

// Same bounded grammar as the independent chat lab. No script evaluator,
// network, shell, variables or file access. The host computes each result.
export function calculate(raw:string):Bag{
  const expr=raw.normalize('NFKC').replaceAll('×','*').replaceAll('÷','/').replaceAll('−','-')
  const t=expr.match(/\d+(?:\.\d+)?|\.\d+|[^\s]/g)??[]
  let p=0
  function bad():never{throw Error('invalid arithmetic')}
  function check(v:number){
    if(!Number.isFinite(v)||Math.abs(v)>Number.MAX_SAFE_INTEGER)bad()
    return v
  }
  function atom():number{
    const a=t[p++]
    if(a==='-'||a==='+')return (a==='-'?-1:1)*atom()
    let v:number
    if(a==='('){v=add();if(t[p++]!==')')bad()}
    else if(a&&/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(a))v=Number(a)
    else bad()
    check(v)
    if(t[p]==='%'){p++;v/=100}
    return v
  }
  function mul(){
    let v=atom()
    while(['*','/'].includes(t[p]))v=check(t[p++]==='*'?v*atom():v/atom())
    return v
  }
  function add():number{
    let v=mul()
    while(['+','-'].includes(t[p]))v=check(t[p++]==='+'?v+mul():v-mul())
    return v
  }
  try{
    if(expr.length>240)bad()
    const n=add()
    if(p!==t.length)bad()
    return {ok:true,expression:raw,result:String(Number.isSafeInteger(n)?n:Number(n.toPrecision(14)))}
  }catch{return {ok:false,error:'请检查算式、数值范围或除数。'}}
}

// A single pasted CSV / TSV / record list can be treated as one table.
// Never silently treat a prefix of an ambiguous block as the entire file.
export function pastedTable(text:string){
  const blocks=[...text.matchAll(/^\s*\x60\x60\x60(?:csv|tsv|json)?\s*\n([\s\S]*?)\n\x60\x60\x60\s*$/gim)]
  if(blocks.length>1)return
  const raw=blocks[0]?.[1]??text.slice(text.search(/^(?:[^\n,，\t]+(?:[,\t][^\n]+)+\r?$|\s*\[\s*\{)/m))
  if(!raw.includes('\n')&&!raw.trim().startsWith('['))return
  const caps=tableCapabilities(raw)
  if(caps.length&&JSON.stringify(caps).length<46000)return {raw,caps}
}
