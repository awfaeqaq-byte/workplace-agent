import assert from 'node:assert/strict'
import test from 'node:test'
import {mkdtempDisposable,utimes,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import Fastify from 'fastify'
import cookie from '@fastify/cookie'
import type {Intent} from '../shared/kernel.ts'

// Never resolve a real executable, even if a guard regresses.
test('Codex 本地授权 · 浏览器单次配对、过期和任务范围',async t=>{
  await using tmp=await mkdtempDisposable(join(tmpdir(),'nexus-pairing-'))
  const previous=process.env
  process.env={...previous,NEXUS_DATA_DIR:tmp.path,NEXUS_CODEX_CHAT:'1',NEXUS_CODEX_BIN:join(tmp.path,'not-installed')}
  for(const key of ['NEXUS_PUBLIC_ORIGIN','NEXUS_PUBLIC_PROXY','NEXUS_WORKER_ID'])delete process.env[key]
  t.after(()=>{process.env=previous})
  const {registerCodexAccess}=await import('../server/chat/pairing.ts')
  const {codexEntry,publicModels}=await import('../server/kernel/catalog.ts')
  const {selectModel}=await import('../server/kernel/models.ts')
  const {parseStudio}=await import('../server/kernel/requests.ts')
  const app=Fastify()
  t.after(()=>app.close())
  await app.register(cookie)
  const instance='a'.repeat(32)
  const paired=registerCodexAccess(app,instance)
  app.get('/v1/chat/status',async req=>({paired:paired(req)}))
  const ticket=(id:string,service=instance)=>join(tmp.path,'.codex-pair-'+(service?service+'-':'')+id)
  const address=(id:string)=>'/codex-pair/'+id
  const valid='0'.repeat(48),old='1'.repeat(48)
  // Files left behind by an older launch or a terminated server must not
  // authorize the next process, even before their normal 90-second expiry.
  for(const [id,service] of [['2'.repeat(48),'b'.repeat(32)],['3'.repeat(48),'']]){
    await writeFile(ticket(id,service),'',{mode:0o600})
    assert.equal((await app.inject(address(id))).statusCode,404)
  }
  await writeFile(ticket(old),'',{mode:0o600})
  await utimes(ticket(old),1,1)
  assert.equal((await app.inject(address(old))).statusCode,404)
  assert.equal((await app.inject('/v1/chat/status')).json().paired,false)
  await writeFile(ticket(valid),'',{mode:0o600})
  const results=await Promise.all([app.inject(address(valid)),app.inject(address(valid))])
  assert.deepEqual(results.map(r=>r.statusCode).sort(),[303,404])
  const success=results.find(r=>r.statusCode===303)!
  assert.equal(success.headers.location,'/#/assistant')
  assert.deepEqual(success.cookies.map(c=>c.path).sort(),['/v1/agency','/v1/chat','/v1/companion','/v1/studio'])
  assert(success.cookies.every(c=>c.httpOnly&&c.sameSite==='Strict'))
  process.env.NEXUS_PEER_ORIGIN='https://group.example.org'
  for(const [digit,to,destination] of [['4','peers','/#/handoff?peers=1'],['5','//example.org','/#/assistant']]){
    const other=digit.repeat(48)
    await writeFile(ticket(other),'',{mode:0o600})
    assert.equal((await app.inject(address(other)+'?to='+to)).headers.location,destination)
  }
  delete process.env.NEXUS_PEER_ORIGIN
  const {name,value}=success.cookies[0]
  assert.equal((await app.inject({url:'/v1/chat/status',cookies:{[name]:value}})).json().paired,true)
  const visible=()=>publicModels({models:[],mcp:[]}).some(m=>m.id===codexEntry.id)
  assert.equal(visible(),true)
  const input:Intent={goal:'整理试运转记录',source:{kind:'note',text:'已结束'},mode:'summarize',model:codexEntry.id}
  assert.throws(()=>parseStudio({op:'create',key:crypto.randomUUID(),input}),/明确授权/)
  const check=(i:Intent)=>selectModel('director',i)([{role:'user',content:'测试'}],undefined,60,new AbortController().signal)
  await assert.rejects(check(input),/重新确认/)
  await assert.rejects(check({...input,external:{profile:'0'.repeat(64),confirmed:true}}),/重新确认/)
  process.env.NEXUS_WORKER_ID='A'
  assert.equal(visible(),false)
})
