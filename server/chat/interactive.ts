// Explicitly scoped to the foreground chat and its approved computer actions.
// Background investigation and review import engine.ts directly.
import * as local from './engine.ts'
import {codexEnabled,codexGenerate,codexStatus,codexWarm} from './codex.ts'
import type {Engine} from '../../shared/chat.ts'

export const engineStatus=():Engine=>codexEnabled()?codexStatus():local.engineStatus()
export const warm=()=>codexEnabled()?codexWarm():local.warm()
export const generate:typeof local.generate=(messages,options)=>
  codexEnabled()?codexGenerate(messages,options):local.generate(messages,options)
export const closeEngine=local.closeEngine
