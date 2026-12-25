#!/usr/bin/env node
import { readFileSync, writeFileSync, renameSync, statSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { ready, relaunch } from './scripts/runtime.mjs'

const [command, file, ...extra] = process.argv.slice(2)
const json = value => JSON.stringify(value,null,2)+'\n'
const fresh = (name,value) => writeFileSync(name,json(value),{flag:'wx',mode:0o600})
const usage = [
  'node model-eval.mjs export [questions.json]',
  'node model-eval.mjs demo',
  'node model-eval.mjs run results.json',
  'node model-eval.mjs score results.json',
].join('\n')

async function main() {
  if(!ready(process.versions.node))return relaunch(process.argv[1],process.argv.slice(2))
  const {publicSuite}=await import('./server/eval/questions.ts')
  const {parseRecord}=await import('./server/eval/json.ts')
  if (extra.length || (['score','run'].includes(command) && !file) || (command==='demo' && file)) throw new Error(usage)
  if (command === 'export') {
    const packet = publicSuite()
    if (file) fresh(file,packet)
    else process.stdout.write(json(packet))
    return
  }
  if (command === 'run') {
    const { runQuestions } = await import('./server/eval/run.ts')
    const ctrl = new AbortController()
    const cancel = () => ctrl.abort()
    process.once('SIGINT',cancel)
    try {
      const result = await runQuestions(packet => {
        if (!packet.results.length) return fresh(file,packet)
        const tmp = file+'.'+randomUUID()+'.tmp'
        fresh(tmp,packet)
        renameSync(tmp,file)
        const last = packet.results.at(-1)
        const attempt = last.attempts[0]
        console.error(`${last.id}   ${attempt.elapsedMs} ms   ${attempt.error ?? '已记录答复'}`)
      },ctrl.signal)
      console.log(`已记录 ${result.results.length} 题，原答卷见 ${file}`)
      if (ctrl.signal.aborted) process.exitCode = 130
      else if (result.results.some(r=>r.attempts[0].error)) process.exitCode = 2
    } finally { process.off('SIGINT',cancel) }
    return
  }
  const { score, synthetic, resultsSchema } = await import('./server/eval/score.ts')
  if (command === 'demo') {
    const good = score(synthetic())
    const bad = score(synthetic(true))
    console.log(`合成答卷自检，未调用模型\n标准答卷 ${good.passed}/${good.total}\n故意改错五题 ${bad.passed}/${bad.total}\n延迟与成本均未测量`)
    if (good.passed !== 8 || bad.passed !== 3) process.exitCode = 1
    return
  }
  if (command === 'score') {
    if (statSync(file).size > 1_048_576) throw new Error('答卷超过 1 MiB，请缩减重试记录后再评测')
    const packet = resultsSchema.safeParse(parseRecord(readFileSync(file,'utf8').replace(/^\uFEFF/,'')))
    if (!packet.success) {
      const first = packet.error.issues[0]
      throw new Error(`答卷格式错误，检查 ${first.path.join('.') || '根对象'}（${first.message}）`)
    }
    process.stdout.write(json(score(packet.data)))
    return
  }
  throw new Error(usage)
}

main().catch(err=>{
  console.error(err.code==='EEXIST' ? '目标文件已存在，请使用新文件名。' : err instanceof SyntaxError ? '无法读取答卷 JSON。' : err.message)
  process.exitCode = 1
})
