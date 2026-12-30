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
import {formatTranscript,localMinutes,minutesMarkdown} from '../shared/meeting-minutes.ts'
import {fragments} from '../shared/meeting-desk.ts'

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

async function serve(mode:string,appTarget=target){
  const app = Fastify({logger:false, forceCloseConnections:true})
  const id=randomUUID(), lease=randomUUID()
  const room:RoomView={id,rev:1,state:'listening',started:new Date().toISOString(),
    expires:new Date(Date.now()+60000).toISOString(),auto:false,minutes:true,characters:0,batches:0,created:0,notes:[]}
  const lines:TranscriptLine[]=[]
  const captured=Promise.withResolvers<void>(),decoding=Promise.withResolvers<void>()
  const reached=(step:Promise<void>)=>Promise.race([step,wait(2400,undefined,{ref:false}).then(()=>assert.fail('未收到预期的合成音频'))])
  let launched=0,ended=0,allowed=true,listedTimes=0
  const stop=registerMacAudio(app,async(req,key)=>{
    if(!allowed||req.headers['x-session-revision']!=='1'||key!==id)throw Object.assign(Error('forbidden'),{statusCode:403})
    return room
  },async(_req,_id,_event,line)=>{
    if(mode==='write-revoked')throw Object.assign(Error('forbidden'),{statusCode:403})
    if(mode==='write-failed')throw Error('storage unavailable')
    lines.push(line)
  }, {
    list:async()=>parseTargets(JSON.stringify([mode==='changed'&&listedTimes++>0 ? {...appTarget,launch:appTarget.launch+30} : appTarget])),
    start:(app,hints)=>{
      assert.equal(app.pid,7351)
      assert.equal(hints,mode==='tencent'||mode==='ax-denied')
      launched++
      const child=spawn(process.execPath,['test/meeting-mac-helper.mjs',mode],{stdio:'pipe'})
      // Observe only the byte count. The server owns and erases the buffer.
      let bytes=0
      child.stdout.on('data',(part:Buffer)=>{
        bytes+=part.length
        if(bytes>=32000)captured.resolve()
      })
      child.once('close',()=>ended++)
      return child
    },
    transcribe:async pcm=>{
      assert.ok(pcm.length>=8000)
      decoding.resolve()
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
  const tencent=appTarget.bundle==='com.tencent.meeting'
  assert.equal(listed.apps[0].name,tencent?'腾讯会议':'Zoom')
  const start={op:'start',lease,choice:listed.apps[0].choice,consent:true}
  return {app,room,lines,post,start,id,lease,stop,
    captured:()=>reached(captured.promise),decoding:()=>reached(decoding.promise),option:listed.apps[0],revoke:()=>{allowed=false},stats:()=>({launched,ended})}
}

test('腾讯会议 · 候选姓名只进入待核对纪要，已校对的原句不被重新标记',()=>{
  const raw=formatTranscript([{source:'mac',at:1000,speaker:'林岚',text:'我明天核对设备报价。'},
    {source:'mac',at:2000,text:'好的。'},{source:'caption',reviewed:true,at:3000,text:'林岚：已核对。'}])
  assert.equal(raw,'[00:01] 发言人待核（林岚）：我明天核对设备报价。\n[00:02] 好的。\n[00:03] 林岚：已核对。')
  assert.deepEqual([...fragments(raw)].map(f=>f.speaker),['发言人待核（林岚）','','林岚'])
})

test('腾讯会议 · 双路按发言时间整理，标记音源但不以音源认领任务',()=>{
  const lines:TranscriptLine[]=[
    {source:'mic',at:3700,text:'我明天下午三点核对设备报价。'},
    {source:'mac',at:1000,speaker:'林岚',text:'我们决定先试运行一周。'},
    {source:'mac',at:4200,text:'我明天下午三点核对库存。'}
  ]
  const raw=formatTranscript(lines)
  assert.equal(lines[0].source,'mic','不修改会中校对使用的输入顺序')
  assert.match(raw,/^\[00:01\] 【会议应用】发言人待核（林岚）：我们决定先试运行一周。\n\[00:03\] 【麦克风】我/)
  assert.deepEqual([...fragments(raw)].map(f=>f.speaker),['发言人待核（林岚）','',''])
  const day='2026-12-27',brief=localMinutes(raw,day)
  assert.equal(brief.items.some(i=>i.owner),false)
  const md=minutesMarkdown(brief,raw,day)
  assert.doesNotMatch(md,/发言人 发言人待核/)
  assert.match(md,/【麦克风】我明天下午三点核对设备报价/)
})

test('腾讯会议 · 同一条承诺仅在人工确认姓名后才能作为具名跟进事项',()=>{
  const text='我明天下午三点核对设备报价。'
  const minutes=(line:TranscriptLine)=>localMinutes(formatTranscript([line]),'2026-12-27').items[0]
  const pending=minutes({source:'mac',at:1000,speaker:'林岚',text})
  assert.equal(pending.kind,'open')
  assert.equal(pending.owner,undefined)
  const corrected=minutes({source:'caption',at:1000,reviewed:true,text:'周然：'+text})
  assert.equal(corrected.kind,'action')
  assert.equal(corrected.owner,'周然')
})

test('腾讯会议 · 禁止其他应用启用和网页注入发言人',async t=>{
  const h=await serve('tail')
  t.after(async()=>{await h.stop(h.id);await h.app.close()})
  assert.ok(!h.option.speakerHints)
  assert.equal((await h.post({...h.start,speakerHints:true})).status,422)
  assert.equal((await h.post({...h.start,speaker:'林岚'})).status,422)
  assert.equal(h.stats().launched,0)
})

for(const mode of ['tencent','ax-denied','hints-off'])test('腾讯会议 · '+mode+' 默认匹配发言人，尊重仅收音请求和系统权限',async t=>{
  const h=await serve(mode,{...target,bundle:'com.tencent.meeting'})
  t.after(async()=>{await h.stop(h.id);await h.app.close()})
  assert.equal(h.option.speakerHints,true)
  const stream=await h.post(mode==='hints-off'?{...h.start,speakerHints:false}:h.start)
  assert.equal(stream.status,200)
  for(let n=0;n<45&&!h.lines.length;n++)await wait(15)
  await h.post({op:'finish',lease:h.lease})
  const report=await stream.text()
  assert.equal(h.lines.length,1)
  assert.equal(h.lines[0].speaker,mode==='tencent'?'林岚':undefined)
  const events=report.trim().split('\n').map(row=>JSON.parse(row))
  assert.deepEqual(events.filter(e=>['heard','finished'].includes(e.state)).map(e=>e.labeled),
    mode==='tencent'?[1,1]:mode==='ax-denied'?[0,0]:[undefined,undefined])
  assert.doesNotMatch(report,/林岚|周五核对|张明/)
  if(mode==='ax-denied')assert.match(report,/辅助功能/)
  if(mode==='hints-off')assert.doesNotMatch(report,/辅助功能|发言人/)
})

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
  const h=await serve('slow-tail')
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
  await h.captured()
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
for(const mode of ['tail','changed'])test('Mac 听会 · '+mode+' 暂停重选替换一次性凭据，只为同一进程保留识别标记',async t=>{
  const h=await serve(mode)
  t.after(async()=>{await h.stop(h.id);await h.app.close()})
  const [next]=(await (await h.post({op:'list'})).json()).apps
  assert.ok(next.instance)
  assert.notEqual(next.choice,h.option.choice)
  assert.equal(next.instance===h.option.instance,mode==='tail')
  assert.equal((await h.post({...h.start,choice:next.instance})).status,422)
  assert.equal((await h.post(h.start)).status,409)
  assert.equal(h.stats().launched,0)
})
for(const mode of ['delayed','restricted','empty'])test('Mac 听会 · '+mode+' 不会写入已撤销或受限的文本',async t=>{
  const h=await serve(mode)
  t.after(async()=>{await h.stop(h.id);await h.app.close()})
  const stream=await h.post(h.start)
  if(mode==='delayed'){await h.decoding();await h.stop(h.id);await wait(340)}
  if(mode==='empty'){await h.decoding();await h.post({op:'finish',lease:h.lease})}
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
