import {test} from 'node:test'
import assert from 'node:assert/strict'
import {writeFile} from 'node:fs/promises'
import {launchPeer} from './studio-servers.mjs'
import {hash,validateCatalog,publicModels,publicServices,requireService,cleanResponse,catalog} from '../server/kernel/catalog.ts'
import {listRemote,invokeRemote,validateArguments} from '../server/kernel/mcp.ts'
import {selectModel} from '../server/kernel/models.ts'
import type {Intent} from '../shared/kernel.ts'
const signal=()=>AbortSignal.timeout(10000)

test('集成目录 · 管理员端点、真实 MCP 协议分页和白名单、参数、执行前复核、回执及失联不重发',async t=>{
  const peer=await launchPeer()
  t.after(()=>peer.close())
  const config=validateCatalog(peer.services,'lin')
  const other=validateCatalog(peer.services,'legal')
  assert.equal(publicServices(other).length,0)
  assert.throws(()=>requireService(other,'warehouse'))
  const svc=requireService(config,'warehouse')
  assert.equal(hash({a:2,b:3}),hash({b:3,a:2}))
  for(const endpoint of ['http://example.org','http://localhost','https://user:pass@sample.org','https://example.org?foo=t'])
    assert.throws(()=>validateCatalog({mcp:[{...svc,endpoint}]},'lin'))
  const tools=await listRemote(svc,signal())
  assert.deepEqual(tools.map(i=>i.name),['inventory'])
  const spec=tools[0]
  for(const invalid of ['{}','[]','!','{"sku":"a"}','{"sku":"ok","qty":0}','{"sku":"ok","extra":1}','{"sku":"ok","flags":[1]}','{"sku":"ok","warehouse":"no"}'])
    assert.throws(()=>validateArguments(spec,invalid))
  const payload={sku:'G-10',qty:1,warehouse:'A',flags:[true]}
  const r={service:svc.id,tool:spec.name,schema:spec.fingerprint,arguments:JSON.stringify(payload)}
  assert.equal(peer.calls.length,0)
  let attempted=0
  const fence=async()=>{attempted++}
  await assert.rejects(invokeRemote(svc,r,signal(),async()=>{throw Error('changed')}))
  const out=await invokeRemote(svc,r,signal(),fence)
  assert.deepEqual(peer.calls[0].arguments,payload)
  assert.equal(JSON.parse(out.output).data.available,37)
  assert.equal(attempted,1)
  peer.setMode('error')
  assert.equal((await invokeRemote(svc,r,signal(),fence)).error,true)
  peer.setMode('lost')
  await assert.rejects(invokeRemote(svc,r,signal(),fence))
  peer.change()
  await assert.rejects(invokeRemote(svc,r,signal(),fence),/发生变化/)
  assert.equal(attempted,3)
  assert.equal(peer.calls.length,3)
})
test('私有模型 · 仅发送已同意的内容，不执行上游工具指令，不在授权变化时静默替换',async t=>{
  const peer=await launchPeer()
  const prior=process.env.NEXUS_INTEGRATIONS
  process.env.NEXUS_INTEGRATIONS=peer.path
  t.after(async()=>{if(prior)process.env.NEXUS_INTEGRATIONS=prior;else delete process.env.NEXUS_INTEGRATIONS;await peer.close()})
  const conf=await catalog('lin')
  const profile=publicModels(conf).find(x=>x.id==='lab')!.profile
  const input:Intent={goal:'归纳',mode:'agent',model:'lab',source:{kind:'note',text:'本批记录'}}
  const invoke=(i:Intent)=>selectModel('lin',i)([{role:'user',content:'本批记录'}],{type:'object'},200,signal())
  await assert.rejects(invoke(input))
  await assert.rejects(invoke({...input,external:{confirmed:true,profile:'changed'}}))
  assert.equal(peer.prompts.length,0)
  input.external={confirmed:true,profile}
  assert.deepEqual(JSON.parse(await invoke(input)),{action:'inspect'})
  assert.equal(peer.prompts[0].model,'lab-test')
  assert.equal('thinking' in peer.prompts[0],false)
  const next={...peer.services.models[0],thinking:'disabled'}
  assert.throws(()=>validateCatalog({models:[{...next,thinking:'other'}]},'lin'))
  await writeFile(peer.path,JSON.stringify({models:[next]}))
  await assert.rejects(invoke(input),/重新确认/)
  assert.equal(peer.prompts.length,1)
  input.external={confirmed:true,profile:hash((await catalog('lin')).models[0])}
  assert.deepEqual(JSON.parse(await invoke(input)),{action:'inspect'})
  assert.deepEqual(peer.prompts[1].thinking,{type:'disabled'})
  peer.setMode('length')
  await assert.rejects(invoke(input),/长度上限/)
  for(const m of ['tool','broken']){peer.setMode(m);await assert.rejects(invoke(input))}
  assert.throws(()=>cleanResponse('token=restricted'))
  process.env.NEXUS_INTEGRATIONS+='.missing'
  assert.ok((await catalog('lin')).issue)
})
