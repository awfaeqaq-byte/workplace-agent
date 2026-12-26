// Opt-in, public GET/HEAD only. No account browser, chat database, model,
// file directory or running Nexus service is opened by this smoke test.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {webTask} from '../shared/web-intent.ts'

if(!process.argv.includes('--live')){
  console.log('只读联网验收请使用 node test/local-web-live.mjs --live')
  process.exit(0)
}
if(!['darwin','linux'].includes(process.platform))throw Error('此验收只使用 macOS 或 Linux 上的本机隔离浏览器。')
// Match the paired desktop's public search provider in this process only.
// browseLocal receives no summary callback, so cannot invoke a model.
process.env.NEXUS_CODEX_CHAT='1'
const {Workspace}=await import('../server/agent/workspace.ts')
const {browseLocal}=await import('../server/agent/local-web.ts')
const desk=new Workspace({tenant:randomUUID(),actor:'director',rev:1})
const id=randomUUID()
let previous
async function run(command){
  const task=webTask(command)
  assert.ok(task&&!task.summarize&&!task.file)
  const turn=randomUUID()
  const result=await desk.run(AbortSignal.timeout(60_000),s=>console.log(' ·',s.title.slice(0,88)),
    signal=>browseLocal(desk,task,signal,async()=>{},{id,previous,turn}))
  previous=turn
  console.log(command,'→',result.text.slice(0,190))
  assert.equal(result.question,false,result.text)
  assert.ok(result.refs.length)
  return result
}
try{
  const home=await run('开网页搜bilibili')
  assert.ok(home.refs[0].quote.startsWith('https://www.bilibili.com/'))
  const results=await run('站内搜索机械臂')
  assert.match(results.text,/1\. .+/)
  assert.equal(new URL(results.refs[0].quote.split('\n')[0]).searchParams.get('keyword'),'机械臂')
  const title=results.text.match(/\n1\. (.+)/)[1]
  const clicked=await run('打开第一条并读取标题和正文')
  assert.ok(clicked.text.includes(title.slice(0,55)))
  assert.ok(clicked.refs.at(-1).quote.startsWith('https://www.bilibili.com/video/'))
  const plain=await run('打开 https://example.com，读取网页标题和正文')
  assert.match(plain.text,/Example Domain/)
  console.log('PASS  local public navigation, same-site refinement, verified ranked click, article and public page reading')
}finally{await desk.close()}
