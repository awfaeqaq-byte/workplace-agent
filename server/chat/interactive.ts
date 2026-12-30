// Explicitly scoped to the foreground chat and its approved computer actions.
// Background investigation and review import engine.ts directly.
import * as local from './engine.ts'
import {codexEnabled,codexGenerate,codexStatus,codexWarm} from './codex.ts'
import type {Engine} from '../../shared/chat.ts'
import type {AgencyModel} from '../../shared/agency.ts'
import type {Generation,Message} from './engine-wire.ts'

export const engineStatus=():Engine=>codexEnabled()?codexStatus():local.engineStatus()
export const warm=()=>codexEnabled()?codexWarm():local.warm()
export const generate:typeof local.generate=(messages,options)=>
  codexEnabled()?codexGenerate(messages,options):local.generate(messages,options)
export const closeEngine=local.closeEngine

type Inference=(messages:Message[],options:Generation&{strictOutput?:boolean})=>Promise<string>

// Bind the transport once per turn. Desk selection uses the same model port
// as the agency harness, without inheriting any background spending grant.
export function chatModel(beforeSend:()=>Promise<void>){
  const external=codexEnabled()
  const infer:Inference=external?codexGenerate:local.generate
  const engine=external?codexStatus():local.engineStatus()
  const propose:AgencyModel=(messages,signal,jsonSchema)=>
    infer(messages,{signal,jsonSchema,strictOutput:true,maxTokens:96,temperature:0,beforeSend})
  return {
    engine,propose,exposure:external?'external' as const:'local' as const,
    answer:(messages:Message[],options:Generation)=>infer(messages,{...options,beforeSend}),
  }
}
