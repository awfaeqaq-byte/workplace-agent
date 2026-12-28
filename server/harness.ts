import type {Evidence,Decision} from '../shared/sales.ts'
import {assessSales,privateDraft,type InquiryKey,type SalesCatalog} from './sales-evidence.ts'
export {grounded} from './sales-evidence.ts'

// The Harness sees a capability object, no SQL client, session token or answer key.
export type RoundInput = {
  caseId:string; caseRevision:number; at:number; goal:string; previous:Evidence[]
  missing?:string; scope:string; triggers:string[]
  catalog?:SalesCatalog; signer?:string; evidenceOnly?:boolean
}
export type Tools = {
  readPublic:()=>Promise<Evidence|undefined>
  readOwn:(kind:'customer'|'inquiry',target?:InquiryKey)=>Promise<Evidence|undefined>
  saveDraft?:(content:string,refs:Evidence[])=>Promise<string>
  verify?:(plan:{evidence:Array<{id:string,quote:string}>,suggestion:string},signal:AbortSignal)=>Promise<{approved:boolean;reason:string}>
}

export function rejectedReview(evidence:Evidence[]):Decision{
  return {status:'manual',reason:'本机模型未通过复核，已转人工核对。',evidence,verification:'model'}
}

export async function investigate(input:RoundInput,tools:Tools,signal:AbortSignal):Promise<Decision>{
  signal.throwIfAborted()
  // An adapter awaiting a connector must not see its mandate widen in place.
  // Revocation is checked independently by the live worker at every boundary.
  input=structuredClone(input)
  const reads:(Evidence|undefined)[]=[]
  const observe=(item:Evidence|undefined)=>{
    signal.throwIfAborted()
    reads.push(item&&structuredClone(item))
  }
  observe(await tools.readPublic())
  // Each read consumes a single stage. Missing information is returned to the
  // scheduler, never resolved by widening a query or replaying old evidence.
  for(let stage=0;stage<3;stage++){
    const step=assessSales(input,reads)
    if('read' in step){
      observe(step.read==='customer'?await tools.readOwn('customer'):await tools.readOwn('inquiry',step.key))
      continue
    }
    const {decision,opportunity}=step
    if(!opportunity)return decision
    if(tools.verify){
      const verdict=await tools.verify({
        evidence:decision.evidence.map(({id,quote})=>({id,quote})),suggestion:decision.suggestion!
      },signal)
      signal.throwIfAborted()
      if(verdict.approved!==true)return rejectedReview(decision.evidence)
      decision.verification='model'
    }
    if(!input.evidenceOnly&&tools.saveDraft){
      const id=await tools.saveDraft(privateDraft(opportunity,input.signer),structuredClone(decision.evidence))
      signal.throwIfAborted()
      if(typeof id!=='string'||!id.trim())throw Error('私稿未取得有效回执')
      decision.draft=id
    }
    return decision
  }
  throw Error('核查步骤超出当前委托')
}
