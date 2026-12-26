import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {spawn} from 'node:child_process'
import {setTimeout as wait} from 'node:timers/promises'
import Fastify from 'fastify'
import {registerMacAudio} from '../server/meetings/mac-audio.ts'
import {MacFrames, parseTargets} from '../server/meetings/mac-audio-stream.ts'
import type {RoomView} from '../shared/meeting-room.ts'
import type {TranscriptLine} from '../shared/meeting-minutes.ts'

const target = {bundle:'us.zoom.xos',pid:7351,launch:1700333300000}
test('Mac 听会 · 只允许明确会议应用和有效进程号', () => {
  const rows = parseTargets(JSON.stringify([target]))
  assert.equal(rows[0].name,'Zoom')
  for (const t of [{...target,pid:0},{...target,pid:-3},{...target,bundle:'com.apple.Safari'},{...target,launch:0}]) {
    assert.throws(()=>parseTargets(JSON.stringify([t])))
  }
  assert.throws(()=>parseTargets('invalid'))
})

test('Mac 听会 · 不完整 PCM 帧保留到下个包，结束补尾，撤销不补尾', () => {
  const chunks:Buffer[] = []
  const audio = Buffer.alloc(14400,11)
  const f = new MacFrames(b=>chunks.push(b))
  f.write(audio.subarray(0,17)); f.write(audio.subarray(17))
  assert.equal(chunks.length,0)
  f.finish(); f.finish()
  assert.equal(chunks.length,1)
  assert.ok(chunks[0].subarray(0,14400).equals(audio))
  const g = new MacFrames(b=>chunks.push(b))
  g.write(audio);g.cancel();g.finish();g.write(audio)
  assert.equal(chunks.length,1)
  const h = new MacFrames(b=>chunks.push(b))
  h.write(Buffer.alloc(32000))
  h.write(Buffer.alloc(16000, 12))
  h.write(Buffer.alloc(32000))
  assert.equal(chunks.length,2)
  assert.equal(chunks[1].length,3*3200+16000+6*3200)
})

async function serve(mode:string){
  const app = Fastify({logger:false, forceCloseConnections:true})
  const id=randomUUID(), lease=randomUUID()
  const room:RoomView={id,rev:1,state:'listening',started:new Date().toISOString(),
    expires:new Date(Date.now()+60000).toISOString(),auto:false,minutes:true,characters:0,batches:0,created:0,notes:[]}
  const lines:TranscriptLine[]=[]
  let launched=0,ended=0,allowed=true,listedTimes=0
  const stop=registerMacAudio(app,async(req,key)=>{
    if(!allowed||req.headers['x-session-revision']!=='1'||key!==id)throw Object.assign(Error('forbidden'),{statusCode:403})
    return room
  },async(_req,_id,_event,line)=>{
    if(mode==='write-revoked')throw Object.assign(Error('forbidden'),{statusCode:403})
    if(mode==='write-failed')throw Error('storage unavailable')
    lines.push(line)
  }, {
    list:async()=>parseTargets(JSON.stringify([mode==='changed'&&listedTimes++>0 ? {...target,launch:target.launch+30} : target])),
    start:app=>{
      assert.equal(app.pid,7351)
      launched++
      const child=spawn(process.execPath,['test/meeting-mac-helper.mjs',mode],{stdio:'pipe'})
      child.once('close',()=>ended++)
      return child
    },
    transcribe:async pcm=>{
      assert.ok(pcm.length>=8000)
      if(mode==='restricted')return '密码：仅限测试的虚构内容'
      if(mode==='empty')return ''
      if(mode==='asr-revoked')allowed=false
      if(mode==='delayed')await wait(300)
      return '周五核对交付日期。'
    },
    tickMs:65, leaseMs:1200
  })
  const base=await app.listen({port:0,host:'127.0.0.1'})
  const post=(data:object,origin=base)=>fetch(base+'/v1/chat/meeting-mac-audio',{method:'POST',
    headers:{origin,'content-type':'application/json','x-session-revision':'1'},body:JSON.stringify({id,...data})})
  const listed=await (await post({op:'list'})).json()
  assert.equal(listed.apps[0].name,'Zoom')
  const start={op:'start',lease,choice:listed.apps[0].choice,consent:true}
  return {app,room,lines,post,start,id,lease,stop,revoke:()=>{allowed=false},stats:()=>({launched,ended})}
}

for(const mode of ['asr-revoked','write-revoked','write-failed'])test('Mac 听会 · '+mode+' 区分撤权与音频故障，清空在途片段并释放采集',async t=>{
  const h=await serve(mode)
  t.after(async()=>{await h.stop(h.id);await h.app.close()})
  const report=await (await h.post(h.start)).text()
  assert.equal(h.lines.length,0)
  assert.doesNotMatch(report,/周五核对|forbidden|storage unavailable/)
  assert.match(report,mode==='write-failed'?/应用音频中断/:/页面或本场授权已失效/)
  assert.equal(h.stop.active(h.id),false)
  for(let i=0;i<80&&h.stats().ended!==1;i++)await wait(25)
  assert.deepEqual(h.stats(),{launched:1,ended:1})
})

test('Mac 听会 · 同源、当次授权、单次选择和会中不重复启动',async t=>{
  const h=await serve('tail')
  t.after(async()=>{await h.stop(h.id);await h.app.close()})
  assert.equal((await h.post(h.start,'https://example.org')).status,403)
  assert.equal((await h.post({...h.start,consent:false})).status,422)
  assert.equal((await h.post({...h.start,pid:0})).status,422)
  assert.deepEqual(h.stats(),{launched:0,ended:0})
  const stream=await h.post(h.start)
  assert.equal(stream.status,200)
  assert.equal((await h.post(h.start)).status,409)
  assert.equal((await h.post({op:'pulse',lease:randomUUID()})).status,409)
  assert.equal((await h.post({op:'pulse',lease:h.lease})).status,200)
  assert.equal((await h.post({op:'list'})).status,409)
  await wait(160)
  assert.equal((await h.post({op:'finish',lease:h.lease})).status,200)
  const report=await stream.text()
  assert.match(report,/listening/)
  assert.doesNotMatch(report,/周五核对/)
  assert.equal(h.lines.length,1)
  assert.equal(h.lines[0].source,'mac')
  assert.equal((await h.post(h.start)).status,409)
  assert.deepEqual(h.stats(),{launched:1,ended:1})
})
test('Mac 听会 · 相同 PID 的应用重启后原来的授权失效',async t=>{
  const h=await serve('changed')
  t.after(async()=>{await h.stop(h.id);await h.app.close()})
  assert.equal((await h.post(h.start)).status,409)
  h.room.state='revoked'
  assert.equal((await h.post({op:'list'})).status,409)
  assert.deepEqual(h.stats(),{launched:0,ended:0})
})
for(const mode of ['delayed','restricted','empty'])test('Mac 听会 · '+mode+' 不会写入已撤销或受限的文本',async t=>{
  const h=await serve(mode)
  t.after(async()=>{await h.stop(h.id);await h.app.close()})
  const stream=await h.post(h.start)
  if(mode==='delayed'){await wait(130);await h.stop(h.id);await wait(340)}
  if(mode==='empty'){await wait(150);await h.post({op:'finish',lease:h.lease})}
  const report=await stream.text()
  assert.equal(h.lines.length,0)
  assert.doesNotMatch(report,/仅限测试|周五核对/)
  if(mode==='restricted')assert.match(report,/受限/)
})
for (const mode of ['cancel','revoke','disconnect','denied','lease','finishPending']) test('Mac 听会 · '+mode+' 会停止释放且不补写尾句',async t=>{
  const h=await serve(mode==='denied'?'denied':mode==='finishPending'?'idle':'tail')
  t.after(async()=>{await h.stop(h.id);await h.app.close()})
  const stream=await h.post(h.start)
  if(mode==='cancel')await h.post({op:'cancel',lease:h.lease})
  if(mode==='finishPending')await h.post({op:'finish',lease:h.lease})
  if(mode==='revoke')h.revoke()
  if(mode==='disconnect')await stream.body?.cancel()
  if(mode!=='disconnect')await stream.text()
  for(let i=0;i<80&&h.stats().ended!==1;i++)await wait(25)
  assert.deepEqual(h.stats(),{launched:1,ended:1})
  assert.equal(h.lines.length,0)
})
