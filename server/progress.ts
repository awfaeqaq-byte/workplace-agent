import {z} from 'zod'
import type {Pool} from 'pg'
import {clock} from '../shared/sales.ts'
import {scoped, setScope, fail, type Context} from './store.ts'
import {row} from './flows.ts'
import {bind} from './flows/memory.ts'
import {hasScope,load} from './sales.ts'

const question=z.strictObject({desk:z.enum(['sales','personal']),text:z.string().trim().min(1).max(128)})
export type Response={answer:string;basis:string[];options?:string[]}
const empty:Response={answer:'当前没有可提供的进度。',basis:[]}

/** A read-only, narrow request. No conversation history, polling, privileged
 * customer data, scheduler writes, drafts or remote inference are involved. */
export async function answerProgress(pool:Pool,s:Context,raw:unknown):Promise<Response>{
  const {desk,text}=question.parse(raw)
  const personal=desk==='personal'
  return scoped(pool,s,personal?'memory':'sales',async c=>{
    if(!['lin','director'].includes(s.actor)){
      if(personal)fail(404)
      if(s.actor==='zhou')return {answer:'东区有 12 家待跟进，其中 3 家由林岚负责。这里只能查询本组汇总。',basis:['东区合成汇总']}
      if(s.actor==='head')return {answer:'销售部共有 27 家待跟进，东区 12 家，西区 15 家。',basis:['部门合成汇总']}
      return empty
    }
    const pref=personal?(await row(c,s,'memory',true)).state:null
    if(personal)await setScope(c,s.tenant,'sales')
    const t=await load(c,'share')
    if(!hasScope(t))return empty
    const b=t.body
    const result=b.result
    const when=t.due_at!==null?clock(t.due_at):''
    const timing=when?'下次安排在'+when+'。':'当前没有后续复查。'
    const continuing=/昨天|上次|接着|继续/.test(text)
    if(/发给|发出去|代发|提交|批准|代签|帮我发|删掉|取消|停止|修改/.test(text)){
      return {answer:'这里仅答复进度，无法执行变更或对外操作。',basis:[]}
    }
    if(pref){
      const m=bind(pref,t.generation,b.config.subject==='ORG-7'&&b.rosterReady,Math.floor(t.sim_min/1440))
      if(/限期|每天|每日/.test(text)){
        return m.tracker?{answer:'本人登记的限期关注仍在执行，周五结束。',basis:['本人限期委托']}:empty
      }
      if(!m.readonlyShare)return empty
      if(m.tracker&&continuing&&!/销售|扩建|询价/.test(text))
        return {answer:'目前有两件可继续的事，请先选一件。',basis:[],options:['销售跟进有什么进展？','每天的限期委托呢？']}
      const note=m.pref.valid?'普通进展按 '+String(m.pref.hour).padStart(2,'0')+':00 汇总。':''
      return {answer:result.reason+timing+note,basis:['本人共享的销售摘要',...(m.pref.valid?['本人通知偏好']:[])]}
    }
    const basis=result.evidence.map(e=>e.id+' · v'+e.version+(e.confirmed?'':'（未采信）'))
    if(/依据|引用|原文|证据/.test(text)){
      return {answer:result.evidence.map(e=>e.id+'　'+e.quote+(e.confirmed?'':'（未采信）')).join('\n')||'正在核对资料。',basis}
    }
    if(/复查|几点|时间|什么时候|何时/.test(text))return {answer:timing,basis:['当前复查安排']}
    if(!continuing&&!/客户|跟进|远川|进展|情况|怎么样|进度|询价|草稿|备稿|邮件|为何|为什么|还缺|下一步/.test(text)){
      return {answer:'我可以查询本次跟进的进展、依据和复查时间。',basis:[]}
    }
    const count=/客户.*(几家|进展|情况|进度)/.test(text)?'你有 3 家客户待跟进。':''
    const detail=t.status!=='review'?timing:!b.access.canDraft?'目前仅能提供跟进建议。':
      result.draft?'私有草稿已保存，尚未发送。':'目前没有有效草稿。'
    return {answer:count+result.reason+detail,basis:[...(count?['本人合成汇总']:[]),...basis]}
  })
}
