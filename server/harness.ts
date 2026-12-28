import type { Evidence, Decision } from '../shared/sales.ts'

// The Harness sees a capability object, no SQL client, no session token and no answer key.
export type RoundInput = {
  caseId:string; caseRevision:number; at:number; goal:string; previous:Evidence[]
  missing?:string; scope:string; triggers:string[]
}
export type Tools = {
  readPublic:()=>Promise<Evidence|undefined>
  readOwn:(kind:'customer'|'inquiry')=>Promise<Evidence|undefined>
  saveDraft?:(content:string,refs:Evidence[])=>Promise<string>
  verify?:(plan:{evidence:Array<{id:string,quote:string}>,suggestion:string},signal:AbortSignal)=>Promise<{approved:boolean;reason:string}>
}

export function grounded(record:Evidence,source:Evidence) {
  return record.id===source.id && record.line===source.line && record.version===source.version
    && !!record.quote && record.quote===source.quote
}
export async function investigate(input:RoundInput,tools:Tools,signal:AbortSignal):Promise<Decision>{
  const evidence:Evidence[]=[]
  const wait=(reason:string,missing:string):Decision=>({status:'waiting',reason,missing,evidence})
  signal.throwIfAborted()
  const news=await tools.readPublic()
  signal.throwIfAborted()
  if(!news) return wait('公开来源还没有可核验的扩建计划。','最新扩建公告')
  evidence.push(news)
  if(input.scope==='L2' && news.project!=='L2') return {status:'silent',reason:'公告项目不在二号线委托内，已停止关联。',evidence}
  const customer=await tools.readOwn('customer')
  signal.throwIfAborted()
  if(!customer) return wait('客户名册仍在同步，保留公告，名册齐备后再匹配。','客户名册')
  evidence.push(customer)
  if(!news.subject || !customer.subject) return wait('企业主体编号不全，暂不读取询价。','企业主体编号')
  if(news.subject!==customer.subject){
    customer.confirmed=false
    return {status:'silent',reason:'同名客户的企业主体不同，已停止关联，未读取询价。',evidence}
  }
  const inquiry=await tools.readOwn('inquiry')
  signal.throwIfAborted()
  const line=news.project==='L4'?'四号线':'二号线'
  if(!inquiry) return wait(`已核实扩建公告与客户归属，还缺${line}的历史询价。`,line+'历史询价')
  evidence.push(inquiry)
  const catalog={conveyor:'输送机'} as Record<string,string>
  const consistent=inquiry.project===news.project && inquiry.subject===customer.subject && inquiry.material==='conveyor'
    && catalog[inquiry.material]===inquiry.product && inquiry.quote.includes(line+inquiry.product)
  if(!consistent) {
    inquiry.confirmed=false
    return wait(`询价与${line}项目或物料目录不符，暂缓备稿。`,line+'输送机的匹配询价')
  }
  const suggestion=`建议向客户确认${line}输送机的规格是否有调整。历史询价只能证明曾经询过价，尚无新订单依据。`
  const plan:Decision={status:'review',reason:'企业主体、产线和物料均已核实。',evidence,suggestion,verification:'rules'}
  if(tools.verify){
    const verdict=await tools.verify({evidence:evidence.map(({id,quote})=>({id,quote})),suggestion},signal)
    signal.throwIfAborted()
    if(!verdict.approved)return {status:'manual',reason:'本机模型未通过复核，已转人工核对。',evidence,verification:'model'}
    plan.verification='model'
  }
  if(tools.saveDraft){
    const body=`您好！\n\n想再确认一下，上次询价的${line}输送机规格是否有调整？如果有新的参数或交付要求，欢迎随时告诉我，方便我们提前核对。\n\n祝好，\n林岚`
    plan.draft=await tools.saveDraft(body,evidence)
    signal.throwIfAborted()
  }
  return plan
}
