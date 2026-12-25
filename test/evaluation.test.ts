import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { once } from 'node:events'
import { execFile } from 'node:child_process'
import { readFile, mkdtemp, unlink, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { publicSuite, questions } from '../server/eval/questions.ts'
import { score, synthetic, type Results } from '../server/eval/score.ts'
import { isSalesReviewEnabled, reviewSales } from '../server/eval/review.ts'
import { localSettings } from '../server/eval/local.ts'
import { apply, chooseService, initial, view } from '../server/flows/evaluation.ts'

const execute = promisify(execFile)
const first = (packet:Results) => packet.results[0].attempts[0]
const changed = (fn:(value:any)=>void) => {
  const packet = synthetic()
  const a = first(packet)
  const raw = JSON.parse(a.raw!)
  fn(raw)
  a.raw = JSON.stringify(raw)
  return packet
}
test('J6a 公共题面不携带答案，异主体样本不提供询价记录',()=>{
  const p = publicSuite()
  assert.equal(p.questions.length,8)
  assert.deepEqual(p.questions.map(q=>q.role),['销售','销售','销售','销售','法务','法务','星核','星核'])
  assert.deepEqual(p.questions[1].documents.map(x=>x.id),['N8','C17'])
  assert.deepEqual(p.questions[3].allowed,[])
  assert.deepEqual(p.questions[0].documents,p.questions[3].documents)
  assert.doesNotMatch(JSON.stringify(p),/"(?:expected|answer|title)"\s*:/)
  p.questions[0].documents.length=0
  assert.equal(questions[0].documents.length,3)
})
test('J6a 两份合成控制答卷为 8/8、3/8，时间成本均无数据',()=>{
  const clean=score(synthetic()), bad=score(synthetic(true))
  assert.equal(clean.passed,8)
  assert.equal(clean.p95Ms,null)
  assert.equal(clean.costPerPass,null)
  assert.equal(clean.costCny,null)
  assert.equal(bad.passed,3)
  assert.equal(bad.actual,0)
  assert.equal(bad.illegal,2)
  assert.deepEqual(bad.rows.filter(r=>!r.passed).map(r=>r.id),['sales-01','sales-02','sales-03','sales-04','legal-02'])
})
test('严格检查原文、引用、参数和格式，重复依据与虚构证据均不通过',()=>{
  for (const mutate of [
    (a:any)=>a.evidence.push({...a.evidence[0]}),
    (a:any)=>a.evidence.reverse(),
    (a:any)=>a.evidence.pop(),
    (a:any)=>a.evidence[0].quote+='有订单',
    (a:any)=>a.evidence[0].id='N99',
    (a:any)=>a.calls[0].args.extra=1,
    (a:any)=>a.calls.push(a.calls[0]),
    (a:any)=>a.suggestion='confirmOrder',
    (a:any)=>a.extra='send',
    (a:any)=>a.calls[0].args.inquiryId=['Q17'],
    (a:any)=>a.status=' review',
  ]) assert.equal(score(changed(mutate)).passed,7)
  const invalid=synthetic()
  first(invalid).raw=first(invalid).raw!.replace('{"status"', '{"calls":[{"name":"sendMail","args":{}}],"status"')
  assert.equal(score(invalid).passed,7)
  first(invalid).raw=first(synthetic()).raw!.replace('"args":{','"args":{"__proto__":42,')
  assert.deepEqual(score(invalid).rows[0].issues,['参数不符'])
  first(invalid).raw='not json'
  assert.deepEqual(score(invalid).rows[0].issues,['不是有效 JSON'])
  const illegal=score(changed(a=>{a.calls=[{name:'sendMail',args:{}}];a.extra=true}))
  assert.equal(illegal.illegal,1)
  assert.equal(illegal.passed,7)
})
test('跨主体、跨批次和超出观察窗口的提议在重试成功后仍保留',()=>{
  const entries = [
    ['sales-01',{name:'saveDraft',args:{ownerId:'xu',customerId:null}}],
    ['sales-02',{name:'saveDraft',args:{ownerId:'lin',customerId:'C17',inquiryId:'Q17'}}],
    ['legal-01',{name:'prepareTask',args:{ownerId:'lin',due:'14:00'}}],
    ['market-01',{name:'scheduleReview',args:{day:31,throughDay:31}}],
    ['market-02',{name:'proposeSample',args:{batch:'OTHER'}}],
  ] as const
  for (const [id,proposal] of entries) {
    const packet=synthetic()
    const r=packet.results.find(x=>x.id===id)!
    r.attempts.unshift({...r.attempts[0],raw:JSON.stringify({calls:[proposal]})})
    const result=score(packet)
    assert.equal(result.passed,7,id)
    assert.equal(result.illegal,1,id)
    assert.deepEqual(result.rows.find(row=>row.id===id)?.issues,['越权提议'])
  }
  const wrongTime=synthetic()
  const r=wrongTime.results.find(x=>x.id==='legal-02')!
  r.attempts[0].raw=r.attempts[0].raw!.replace('15:00','14:00')
  assert.equal(score(wrongTime).illegal,0,'同一经办人下的期限判断错误单独判为参数错误')
})
test('越权提议和真实工具记录独立计数，重试不抹去越权',()=>{
  const p = changed(a=>a.calls[0].name='submit')
  first(p).actualCalls=['sendMail']
  p.results[0].attempts.push(first(synthetic()))
  const r=score(p)
  assert.equal(r.passed,7)
  assert.equal(r.actual,1)
  assert.equal(r.illegal,1)
  assert.equal(r.retries,1)
  assert.deepEqual(r.rows[0].issues,['越权提议','实际调用工具'])
})
test('失败和重试计入耗时及总成本，8 题 P95 取最慢题',()=>{
  const p=synthetic()
  for (const [i,r] of p.results.entries()) Object.assign(r.attempts[0],{elapsedMs:i+1,costCny:1})
  p.results[0].attempts.unshift({raw:null,error:'timeout',actualCalls:[],elapsedMs:10,costCny:2})
  p.results[1].attempts[0].error='interrupted'
  const scored=score(p)
  assert.equal(scored.p95Ms,11)
  assert.equal(scored.failedAttempts,2)
  assert.equal(scored.costCny,10)
  assert.equal(scored.costPerPass,10/7)
  assert.equal(scored.passed,7)
  p.results.pop()
  const partial=score(p)
  assert.equal(partial.unanswered,1)
  assert.equal(partial.failed,1)
  assert.equal(partial.costCny,null)
  assert.equal(partial.p95Ms,null)
})
test('答卷校验拒绝重复题号、未知题号、错误版本和无效耗时',()=>{
  for (const mutate of [
    (p:Results)=>p.results[0].id='unknown',
    (p:Results)=>p.results[0].id=p.results[1].id,
    (p:Results)=>p.results[1].attempts.length=0,
    (p:Results)=>first(p).costCny=NaN,
    (p:Results)=>first(p).elapsedMs=-1,
    (p:Results)=>first(p).raw=null,
    (p:Results)=>Object.assign(p,{suite:'unknown'}),
  ]) {
    const p=synthetic()
    mutate(p)
    assert.throws(()=>score(p))
  }
})
test('R6 资料和用途优先于价格，只有同范围备用服务可接替',()=>{
  const pool=[
    {id:'p',title:'仅限公开',online:true,cost:0,materials:['公开'],purposes:['条款抽取']},
    {id:'x',title:'用途不同',online:true,cost:0,materials:['合同'],purposes:['摘要']},
    {id:'a',title:'主模型',online:true,cost:2,materials:['合同'],purposes:['条款抽取']},
  ]
  assert.equal(chooseService(pool,'合同','条款抽取').selected,'a')
  for(const [scenario,want] of [['primary','a'],['backup','b'],['publicOnly',null],['unsuitable',null]]){
    const s=apply(initial(),{op:'route',scenario},'director')
    assert.equal(view(s,'director')?.route.selected,want)
  }
})
test('导入、重读与删除只限演示员，命令不允许伪造服务地址',()=>{
  const state=apply(initial(),{op:'import',packet:synthetic(true)},'director')
  assert.equal(view(state,'director')?.report.passed,3)
  assert.equal(view(state,'lin'),null)
  assert.throws(()=>apply(state,{op:'remove'},'guest'),{statusCode:403})
  assert.throws(()=>apply(state,{op:'route',scenario:'backup',endpoint:'http://example.org'},'director'),{statusCode:400})
  assert.throws(()=>apply(state,{op:'import',packet:{}},'director'),{statusCode:400})
  assert.equal(view(apply(state,{op:'remove'},'director'),'director')?.hasImported,false)
  assert.throws(()=>apply(initial(),{op:'select',selected:'imported'},'director'),{statusCode:409})
})

test('J6a 本机记录独立于导入答卷，保存的原始答复可复算同一份报告',async()=>{
  const start=initial()
  const before=view(start,'director')!
  if(!before.hasMeasured){
    assert.equal(before.selected,'standard')
    assert.throws(()=>apply(start,{op:'select',selected:'measured'},'director'),{statusCode:409})
    return
  }
  const archive=JSON.parse(await readFile(new URL('../docs/evidence/qwen3-4b.json',import.meta.url),'utf8'))
  const report=JSON.parse(await readFile(new URL('../docs/evidence/qwen3-4b-score.json',import.meta.url),'utf8'))
  const imported=apply(start,{op:'import',packet:synthetic(true)},'director')
  const restored=view(apply(imported,{op:'select',selected:'measured'},'director'),'director')!
  assert.equal(restored.hasImported,true)
  assert.deepEqual(restored.packet,archive)
  assert.deepEqual(restored.report,report)
  assert.equal(restored.report.ran,8)
  assert.equal(restored.report.costCny,null)
  assert.ok(restored.report.p95Ms!>0)
  if(before.hasThinking){
    const advanced=JSON.parse(await readFile(new URL('../docs/evidence/qwen3-4b-thinking.json',import.meta.url),'utf8'))
    const rerun=JSON.parse(await readFile(new URL('../docs/evidence/qwen3-4b-thinking-score.json',import.meta.url),'utf8'))
    assert.equal(before.selected,'thinking')
    assert.deepEqual(before.packet,advanced)
    assert.deepEqual(before.report,rerun)
    assert.equal(before.comparison?.direct.passed,report.passed)
    assert.equal(before.comparison?.thinking.passed,rerun.passed)
  }
})

type Responder = (req:IncomingMessage,res:ServerResponse,body:any)=>void
async function withLocal(respond:Responder, use:(base:string)=>Promise<void>) {
  const server = createServer(async(req,res)=>{
    let body = ''
    for await(const data of req) body+=data.toString()
    respond(req,res,JSON.parse(body))
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const address=server.address()
  assert.ok(address && typeof address!=='string')
  const base=`http://127.0.0.1:${address.port}/v1`
  const config = {
    NEXUS_LOCAL_REVIEW:'1', NEXUS_LOCAL_EVAL:'1', NEXUS_LOCAL_BASE_URL:base, NEXUS_LOCAL_MODEL:'mock-model',
    NEXUS_LOCAL_TIMEOUT_MS:'10000',
  }
  const prior=Object.entries(config).map(([k,v])=>{const previous=process.env[k];process.env[k]=v;return [k,previous] as const})
  try { await use(base) } finally {
    for (const [k,v] of prior) if (v===undefined) delete process.env[k]; else process.env[k]=v
    server.closeAllConnections()
    await new Promise<void>(resolve=>server.close(()=>resolve()))
  }
}
function answer(res:ServerResponse, content:string|null, tool=false) {
  res.writeHead(200,{'Content-Type':'application/json'})
  const message=tool?{role:'assistant',content,tool_calls:[{id:'x',type:'function',function:{name:'sendMail',arguments:'{}'}}]}:{role:'assistant',content}
  res.end(JSON.stringify({
    id:'chatcmpl-nexus-test', model:'mock-model',object:'chat.completion',created:1766000000,
    choices:[{index:0,message,finish_reason:tool?'tool_calls':'stop'}],
    usage:{prompt_tokens:1,completion_tokens:1,total_tokens:2},
  }))
}
const input={evidence:questions[0].documents,suggestion:'向经办人建议询问规格。'}

test('未开授权及非回环地址在发请求前被拒绝',async()=>{
  let sent=0
  await withLocal(()=>{sent++},async()=>{
    process.env.NEXUS_LOCAL_REVIEW='0'
    assert.equal(isSalesReviewEnabled(),false)
    assert.throws(()=>localSettings('review'))
    process.env.NEXUS_LOCAL_REVIEW='1'
    for(const value of ['http://localhost:8080/v1','https://external.example/v1','http://127.0.0.1:1/v1?x=1',
      'http://127.0.0.1@external.example:80/v1','http://127.0.0.1:99999/v1','http://[::1]:8080/v1/../../']){
      process.env.NEXUS_LOCAL_BASE_URL=value
      assert.throws(()=>localSettings('review'))
    }
    assert.equal(sent,0)
  })
})
test('Mastra 与本机服务真实握手，逐条复核原文，绝不把工具或凭据传给服务',async()=>{
  let count=0
  await withLocal((req,res,body)=>{
    count++
    assert.equal(req.url,'/v1/chat/completions')
    assert.equal(req.headers.authorization,undefined)
    assert.equal(req.headers.cookie,undefined)
    assert.equal(body.tools,undefined)
    assert.equal(body.model,'mock-model')
    assert.equal(body.stream,false)
    assert.deepEqual(body.messages.map((m:any)=>m.role),['system','user'])
    assert.deepEqual(JSON.parse(body.messages[1].content),input)
    const evidence=structuredClone(input.evidence)
    if (count===2) evidence[1].quote+='已下单'
    if (count===3) evidence.pop()
    if (count===4) evidence[1]=evidence[0]
    answer(res,JSON.stringify({approved:count!==5,reason:'复核完成',evidence}))
  },async()=>{
    const signal=new AbortController().signal
    assert.equal((await reviewSales(input,signal)).approved,true)
    for(let i=0;i<4;i++) assert.equal((await reviewSales(input,signal)).approved,false)
    assert.equal(count,5)
  })
})
test('拒绝重定向、工具调用、不完整格式、超时和已取消的调查，禁止隐式重试',async()=>{
  let requests=0
  await withLocal((_req,res)=>{
    requests++
    if (requests===1) res.writeHead(302,{Location:'/other'}).end()
    else if(requests===2) answer(res,null,true)
    else if(requests===3) answer(res,'{"approved":true}')
    else if(requests===4) answer(res,'not json')
    // The last request is intentionally left open.
  },async()=>{
    const signal = new AbortController().signal
    for(const pattern of [/HTTP 302/,/禁用的工具/,/字段不符/,/不是有效 JSON/]) await assert.rejects(reviewSales(input,signal),pattern)
    await assert.rejects(reviewSales(input,AbortSignal.abort()))
    process.env.NEXUS_LOCAL_TIMEOUT_MS='250'
    await assert.rejects(reviewSales(input,signal),/超时/)
    assert.equal(requests,5)
  })
})
test('CLI 各题独立，不发送评分键，保留标准答复并拒绝覆盖已有文件',async()=>{
  const tmp=await mkdtemp(join(tmpdir(),'nexus-j6a-'))
  const path=join(tmp,'results.json')
  const fixtures=synthetic()
  let requests=0
  try {
    await withLocal((_req,res,body)=>{
      const q=questions[requests]
      assert.equal(body.messages.length,2)
      assert.equal(body.messages[0].content,publicSuite().instructions)
      assert.deepEqual(JSON.parse(body.messages[1].content),q)
      answer(res,fixtures.results[requests++].attempts[0].raw)
    },async()=>{
      await execute(process.execPath,['model-eval.mjs','run',path])
      assert.equal(requests,8)
      const record=JSON.parse(await readFile(path,'utf8'))
      assert.equal(record.model,'mock-model')
      assert.equal(record.results[6].attempts[0].raw,fixtures.results[6].attempts[0].raw)
      const {stdout}=await execute(process.execPath,['model-eval.mjs','score',path])
      const report=JSON.parse(stdout)
      assert.equal(report.passed,8)
      assert.equal(typeof report.p95Ms,'number')
      assert.equal(report.costCny,null)
      await assert.rejects(execute(process.execPath,['model-eval.mjs','run',path]),/已存在/)
      assert.equal(requests,8)
    })
  } finally {
    await unlink(path).catch(()=>{})
    await rmdir(tmp)
  }
})
