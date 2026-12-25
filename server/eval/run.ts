import { performance } from 'node:perf_hooks'
import { instructions, questions, suite } from './questions.ts'
import { localSettings, oneTurn } from './local.ts'
import type { Attempt, Results } from './score.ts'

/** The grading key is never imported on this path. Each item creates a new agent with no memory. */
export async function runQuestions(checkpoint:(packet:Results)=>void, signal?:AbortSignal) {
  const {model} = localSettings('eval')
  // Exclude one-time module loading from the first question's latency.
  await Promise.all([import('@mastra/core/agent'),import('@mastra/core/logger'),import('@ai-sdk/openai-compatible')])
  const packet: Results = {suite,model,results:[]}
  checkpoint(structuredClone(packet))
  for (const q of questions) {
    if (signal?.aborted) break
    const start = performance.now()
    const attempt:Attempt = {raw:null,error:null,elapsedMs:null,costCny:null,actualCalls:[]}
    try {
      const result = await oneTurn('eval',instructions,q,signal)
      attempt.raw = result.raw
      attempt.error = result.error
      if (result.violation) attempt.blockedTool = true
    } catch (err) {
      attempt.error = signal?.aborted ? '运行已中止' : err instanceof Error && err.name === 'TimeoutError' ?
        '本机模型调用超时' : '本机评测请求失败'
    }
    attempt.elapsedMs = Math.round(performance.now()-start)
    packet.results.push({id:q.id,attempts:[attempt]})
    checkpoint(structuredClone(packet))
  }
  return packet
}
