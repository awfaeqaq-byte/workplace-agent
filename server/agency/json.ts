import {createHash} from 'node:crypto'
import type {Bag} from '../../shared/agency.ts'

export function object(v:unknown):v is Bag{
  return typeof v==='object'&&v!==null&&!Array.isArray(v)
}
export const forbidden=(k:string)=>k==='__proto__'||k==='constructor'||k==='prototype'
// Canonical object order survives a PostgreSQL jsonb round-trip. Array order is meaningful.
export function encode(value:unknown):string{
  return JSON.stringify(value,(_k,v:unknown)=>{
    if(typeof v==='number'&&!Number.isFinite(v))throw Error('字段含无效数字。')
    if(typeof v==='string'&&(!v.isWellFormed()||v.includes('\0')))throw Error('字段含无效字符。')
    if(!object(v))return v
    if(Object.getPrototypeOf(v)!==Object.prototype&&Object.getPrototypeOf(v)!==null)
      throw Error('字段必须是普通对象。')
    return Object.fromEntries(Object.keys(v).sort().map(key=>{
      if(!key.isWellFormed()||forbidden(key)||key.includes('\0'))throw Error('无效字段名。')
      return [key,v[key]]
    }))
  })
}
export function hash(value:unknown){
  return createHash('sha256').update(encode(value)).digest('hex')
}
export function detached<T>(value:T):T{
  return JSON.parse(encode(value)) as T
}
