import {z} from 'zod'
import {fail} from '../store.ts'
import {sensitive} from '../chat/content.ts'
import {recheckLocalSource} from './investigate.ts'
import type {Inspection} from '../../shared/inspection.ts'

const text=(min:number,max:number)=>z.string().trim().min(min).max(max).refine(s=>s.isWellFormed()&&!s.includes('\0')&&!sensitive(s))
const sample=z.strictObject({goal:text(2,300),notes:text(1,30000)})

// Deliberately no connection pool, file reference, lookup grant or operation
// id. This is the same first-pass rule analysis used by local rechecks.
export async function previewInspection(raw:unknown,signal:AbortSignal):Promise<Inspection>{
  signal.throwIfAborted()
  const checked=sample.safeParse(raw)
  if(!checked.success)fail(422,'请检查目标和本次资料。仅支持 30,000 字以内的文字或表格，请勿填写口令等敏感信息。')
  const {goal,notes}=checked.data
  const run=await recheckLocalSource({
    id:'local-inspection',goal,notes,urls:[],query:'',everyMinutes:60,
    status:'active',createdAt:new Date().toISOString(),nextAt:null,rev:1,runs:[]
  },signal)
  signal.throwIfAborted()
  const {at,summary,findings,discovery,metrics,warnings}=run
  return {at,summary,findings,discovery,metrics,warnings,kind:run.tool?.kind==='table'?'table':'text'}
}
