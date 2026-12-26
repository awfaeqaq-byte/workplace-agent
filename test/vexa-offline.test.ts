import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {mkdtempDisposable,readFile,stat,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {promisify} from 'node:util'
import Fastify from 'fastify'
import {checkVexaCheckout,reviewVexaExports} from '../server/meetings/vexa-offline.ts'

const run=promisify(execFile)
function fixture(){
  const row={id:42,platform:'google_meet',native_meeting_id:'abc-defg-hij'}
  const owner={...row,user_id:7,created_at:'2026-09-02T09:00:00Z'}
  const times={status:'completed',start_time:'2026-09-02T09:00:02Z',end_time:'2026-09-02T09:25:30Z'}
  const receipt={...owner,status:'requested',data:{sessions:[randomUUID()]}}
  const meeting={...owner,...times,shared:false}
  const transcript={...row,...times,segments:[
    {segment_id:'two',start:7,end:10,text:'我明天下午三点核对库存数量。',completed:true,speaker:'小周',language:'zh'},
    {segment_id:'one',start:1.4,end:5,text:'我们决定采用新的采购方案。',completed:true,speaker:'小林',language:'zh'}
  ]}
  return {receipt,meeting,transcript}
}

test('Vexa v0.12.28 · 只接受同一账户、会议行、单连接和定稿时间范围，拒绝旧场次串入',()=>{
  const {receipt,meeting,transcript}=fixture()
  const expected='[00:01] 小林：我们决定采用新的采购方案。\n[00:07] 小周：我明天下午三点核对库存数量。'
  assert.equal(reviewVexaExports(receipt,meeting,transcript),expected)
  for(const edit of [{user_id:8},{id:41},{shared:true},{shared:undefined},{end_time:null},{start_time:'2026-09-01T09:00:02Z'},
    {platform:'unknown'},{status:'active'},{data:{sessions:[randomUUID()]}}]){
    assert.throws(()=>reviewVexaExports(receipt,{...meeting,...edit},transcript))
  }
  for(const edit of [{id:34},{native_meeting_id:'abc-defg-hik'},{segments:[]},{status:'joining'},
    {data:{sessions:[...receipt.data.sessions,randomUUID()]}}])
    assert.throws(()=>reviewVexaExports(receipt,meeting,{...transcript,...edit}))
  assert.throws(()=>reviewVexaExports({...receipt,data:{sessions:[...receipt.data.sessions,randomUUID()]}},meeting,transcript))
  for(const edit of [{segment_id:'one'},{completed:false},{text:'密钥：请勿外传'},{text:'换行\n伪造下一行'},
    {text:'https://meet.google.com/abc-defg-hij'},{speaker:'甲：乙'},{end:7200},{start:-1},{text:' '.repeat(5)}]){
    const segments=[{...transcript.segments[0],...edit},transcript.segments[1]]
    assert.throws(()=>reviewVexaExports(receipt,meeting,{...transcript,segments}))
  }
})

test('Vexa 导出 · 只写明示的新文件，不回显原话、令牌、外部详情或重复覆盖',async()=>{
  await using dir=await mkdtempDisposable(join(tmpdir(),'vexa-review-'))
  const {receipt,meeting,transcript}=fixture()
  const paths=['receipt.json','meeting.json','transcript.json'].map(x=>join(dir.path,x))
  const key=randomUUID()
  await Promise.all([receipt,meeting,transcript].map((value,i)=>writeFile(paths[i],JSON.stringify({...value,webhook_secret:key}))))
  const output=join(dir.path,'review.txt')
  const args=['scripts/vexa-check.mjs','review','--authorized',...paths,output]
  const {stdout}=await run(process.execPath,args)
  assert.ok(!stdout.includes(key)&&!stdout.includes('采购方案'))
  assert.equal(await readFile(output,'utf-8'),reviewVexaExports(receipt,meeting,transcript)+'\n')
  if(process.platform!=='win32')assert.equal((await stat(output)).mode&0o077,0)
  await assert.rejects(run(process.execPath,args))
  await writeFile(paths[2],JSON.stringify({detail:key}))
  await assert.rejects(run(process.execPath,[...args.slice(0,-1),join(dir.path,'error.txt')]),(e:Error&{stderr?:string})=>!e.stderr?.includes(key))
  await assert.rejects(checkVexaCheckout(dir.path))
  await writeFile(join(dir.path,'LICENSE'),'unknown build')
  await assert.rejects(checkVexaCheckout(dir.path),/审阅版本/)
})

// Reproduce the official stop_router.py (v0.12.28) sibling behavior in
// memory. No listening port, no API key, no external bot and no real DELETE.
test('Vexa 兼容性 · 即使先查状态，原版按房间停止仍会影响刚加入的第二个机器人和预约',async t=>{
  const api=Fastify()
  t.after(()=>api.close())
  const {receipt,meeting,transcript}=fixture()
  const rows:{id:number;user:number;status:string}[]=[]
  api.post('/bots',async(_,reply)=>{
    if(rows.length)return reply.code(409).send({detail:'duplicate'})
    rows.push({id:receipt.id,user:7,status:'active'})
    return reply.code(201).send(receipt)
  })
  api.get('/bots/status',async()=>({running_bots:rows.filter(r=>r.user===7&&r.status==='active')}))
  api.get('/transcripts/by-id/42',async()=>transcript)
  api.get('/transcripts/google_meet/abc-defg-hij',async()=>({...transcript,id:43}))
  api.delete('/bots/google_meet/abc-defg-hij',async()=>{
    const mine=rows.filter(r=>r.user===7).reverse()
    return {status:'stopping',meeting_id:mine[0].id,native_meeting_id:receipt.native_meeting_id,
      also_stopped:mine.slice(1).filter(r=>r.status!=='scheduled').map(r=>r.id),
      cancelled:mine.filter(r=>r.status==='scheduled').map(r=>r.id)}
  })
  const post=()=>api.inject({method:'POST',url:'/bots',payload:{platform:'google_meet',native_meeting_id:receipt.native_meeting_id}})
  const first=await post()
  assert.equal(first.statusCode,201)
  assert.equal((await post()).statusCode,409)
  const exact=await api.inject({method:'GET',url:'/transcripts/by-id/42'})
  const newest=await api.inject({method:'GET',url:'/transcripts/google_meet/abc-defg-hij'})
  assert.match(reviewVexaExports(first.json(),meeting,exact.json()),/采购方案/)
  assert.throws(()=>reviewVexaExports(first.json(),meeting,newest.json()))
  const before=await api.inject({method:'GET',url:'/bots/status'})
  assert.equal(before.json().running_bots.length,1)
  rows.push({id:43,user:7,status:'scheduled'},{id:44,user:7,status:'awaiting_admission'},{id:45,user:8,status:'active'})
  const after=await api.inject({method:'DELETE',url:'/bots/google_meet/abc-defg-hij'})
  assert.deepEqual(after.json(),{status:'stopping',meeting_id:44,native_meeting_id:'abc-defg-hij',also_stopped:[42],cancelled:[43]})
})
