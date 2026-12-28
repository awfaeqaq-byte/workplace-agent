import {codexEnabled,codexLaunchProfile,codexModel,codexPropose} from '../../chat/codex.ts'
import type {AgencyModel} from '../../../shared/agency.ts'
import {hash} from '../json.ts'
import type {Model} from './types.ts'

// A sustained mandate and a one-shot Studio run cannot share an approval.
// Looking up this identity does not invoke the CLI or probe the user's login.
const permission=()=>hash({engine:codexLaunchProfile(),scope:'agency-live'})
export class CodexProposalError extends Error{}

const propose:AgencyModel=async(messages,signal,schema)=>{
  try{
    return await codexPropose(messages,signal,schema??{type:'object'})
  }catch(error){
    signal.throwIfAborted()
    // Never surface CLI output or repeat a failed request on a different service.
    const detail=error instanceof Error?error.message:''
    if(detail.includes('内容过长'))throw new CodexProposalError('材料超过本机 Codex 的输入上限。请缩小核查范围后重新委托。')
    if(/凭据|受限内容/.test(detail))throw new CodexProposalError('委托材料或答复包含受限内容，已停止。请脱敏后重新委托。')
    throw new CodexProposalError('本机 Codex 未完成请求。请检查登录、网络和可用额度后重新委托。')
  }
}

export function codexAgencyModel():Model|undefined{
  if(!codexEnabled())return
  const profile=permission()
  const ask:AgencyModel=async(messages,signal,schema)=>{
    if(profile!==permission())throw new CodexProposalError('Codex 配置已变更，请重新确认授权。')
    return propose(messages,signal,schema)
  }
  return Object.assign(ask,{title:'Codex · '+codexModel+' · OpenAI',profile})
}
