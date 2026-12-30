import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {test,type TestContext} from 'node:test'
import {setImmediate as nextTurn} from 'node:timers/promises'
import Fastify from 'fastify'
import type {Pool} from 'pg'
import {registerMeetings} from '../server/meetings/http.ts'
import type {MacAudioDriver} from '../server/meetings/mac-audio.ts'
import {formatTranscript,localMinutes,type TranscriptLine} from '../shared/meeting-minutes.ts'

const meetings='/v1/meetings', mac='/v1/chat/meeting-mac-audio'
const remote='我明天下午三点核对设备报价。', local='我明天上午十点核对库存。'

// Both paths use real HTTP handlers. Only the child, speech decoder and database
// are synthetic. Hold a short transaction so the second write cannot race past it.
async function dual(t:TestContext,micError=false){
  const app=Fastify()
  const macReady=Promise.withResolvers<void>(),micReady=Promise.withResolvers<void>()
  const macDone=Promise.withResolvers<void>(),micDone=Promise.withResolvers<void>()
  const writing=Promise.withResolvers<void>(),release=Promise.withResolvers<void>()
  const buffers:Buffer[]=[],signals:AbortSignal[]=[]
  let hold=false
  t.after(async()=>{
    release.resolve();macDone.resolve();micDone.resolve()
    await app.close()
  })
  const query=async(sql:string)=>{
    if(hold&&sql==='COMMIT'){hold=false;writing.resolve();await release.promise}
    if(sql.startsWith('SELECT actor,rev')){
      return {rowCount:1,rows:[{actor:'lin',rev:1}]}
    }
    assert.match(sql,/^(BEGIN|COMMIT|ROLLBACK|SET LOCAL ROLE|SELECT set_config)/)
    return {rows:[]}
  }
  const pool={connect:async()=>({query,release:()=>{}})} as unknown as Pool
  const driver:MacAudioDriver={
    status:()=>({ready:true,model:'测试',detail:'模拟本机识别'}),
    list:async()=>[{bundle:'com.tencent.meeting',name:'腾讯会议',pid:7351,launch:1700333300000}],
    start:(_target,hints)=>{
      assert.equal(hints,true)
      return spawn(process.execPath,['test/meeting-mac-helper.mjs','tencent'],{stdio:'pipe'})
    },
    transcribe:async(pcm,signal)=>{
      assert.ok(signal)
      signals.push(signal);buffers.push(pcm)
      const mic=pcm.length===8000
      if(mic)assert.ok(pcm.equals(Buffer.alloc(8000,11)))
      const [ready,done]=mic?[micReady,micDone]:[macReady,macDone]
      ready.resolve()
      await done.promise
      if(mic&&micError)throw Error('synthetic microphone failure')
      return mic?local:remote
    },
    tickMs:1000,leaseMs:6000
  }
  await registerMeetings(app,pool,async req=>({actor:'lin',tenant:String(req.headers.workspace??'mine'),rev:1}),
    req=>req.headers.paired==='1',undefined,undefined,driver)
  const post=async(url:string,payload?:object,extra:Record<string,string>={})=>app.inject({
    method:payload?'POST':'GET',url,payload,headers:{host:'localhost:1234',origin:'http://localhost:1234',
      'x-session-revision':'1',paired:'1',...extra}
  })
  const {id}=(await post(meetings,{op:'invite',grant:{consent:true,minutes:true,auto:true}})).json().room
  assert.equal((await post(meetings+'/speech')).json().model,'测试')
  const lease=randomUUID(),list={op:'list',id}
  assert.equal((await post(mac,list,{paired:'0'})).statusCode,403)
  const {choice}=(await post(mac,list)).json().apps[0]
  const stream=post(mac,{op:'start',id,choice,lease,consent:true,speakerHints:true})
  await macReady.promise
  const mic={id,eventId:randomUUID(),source:'mic',at:75,consent:true,pcm:Buffer.alloc(8000,11).toString('base64')}
  const speech=meetings+'/speech'
  assert.equal((await post(speech,{...mic,consent:false})).statusCode,422)
  assert.equal((await post(speech,{...mic,speaker:'林岚'})).statusCode,422)
  assert.equal((await post(speech,{...mic,source:'mac'})).statusCode,422)
  assert.equal((await post(speech,mic,{workspace:'other'})).statusCode,404)
  assert.equal((await post(speech,mic,{'x-session-revision':'2'})).statusCode,409)
  assert.equal(buffers.length,1)
  const response=post(speech,mic)
  await micReady.promise
  assert.equal((await post(meetings,{op:'end',id,rev:1})).statusCode,409)
  async function overlap(first:string){
    hold=true
    const [a,b]=first==='mic'?[micDone,macDone]:[macDone,micDone]
    a.resolve()
    await writing.promise
    b.resolve()
    await nextTurn()
  }
  return {id,post,stream,response,signals,buffers,macDone,micDone,overlap,release,
    stop:(op:string)=>post(mac,{op,id,lease})}
}

for(const first of ['mic','mac'])test('腾讯会议双轨 · '+first+' 先写时保留两路原话且不互认身份',{timeout:7000},async t=>{
  const h=await dual(t)
  await h.overlap(first)
  h.release.resolve()
  const mic=await h.response
  assert.equal(mic.statusCode,200,mic.body)
  const finish=await h.stop('finish')
  assert.equal(finish.json().finished,true,finish.body)
  const report=(await h.stream).body
  assert.match(report,/"state":"heard"/)
  assert.doesNotMatch(report,/林岚|库存|报价/)
  const {rev,lines}=(await h.post(meetings+'/transcript/'+h.id)).json() as {rev:number,lines:TranscriptLine[]}
  assert.equal(lines.length,2)
  assert.equal(lines[0].source,first)
  assert.deepEqual(lines.find(l=>l.source==='mic'),{source:'mic',at:75,text:local})
  const macLine=lines.find(l=>l.source==='mac')
  assert.equal(macLine?.speaker,'林岚')
  assert.equal(macLine.text,remote)
  const state=(await h.post(meetings)).json().room
  assert.equal(state.created,0)
  const candidate=state.notes.find((n:{quote:string})=>n.quote===local)
  assert.equal(candidate.state,'suggested')
  assert.equal(candidate.owner,'')
  assert.ok(candidate.due)
  assert.equal((await h.post(meetings,{op:'remind',id:h.id,rev,note:candidate.id,owner:'林岚：改期'})).statusCode,422)
  assert.equal(localMinutes(formatTranscript(lines),'2026-12-27').items.some(item=>item.owner==='林岚'),false)
  const end=(await h.post(meetings,{op:'end',id:h.id,rev})).json()
  assert.deepEqual(end.transcript,lines)
  assert.equal(end.room.created,0)
  assert.deepEqual(end.room.notes,[])
  assert.ok(h.buffers.every(pcm=>pcm.every(n=>n===0)))
})

for(const first of ['mic','mac'])test('腾讯会议双轨 · '+first+' 写入期间取消 Mac 不会迟写或丢失麦克风段',{timeout:7000},async t=>{
  const h=await dual(t)
  await h.overlap(first)
  assert.equal((await h.stop('cancel')).statusCode,200)
  h.release.resolve()
  assert.equal((await h.response).statusCode,200)
  assert.doesNotMatch((await h.stream).body,/"state":"heard"/)
  await nextTurn()
  const {lines}=(await h.post(meetings+'/transcript/'+h.id)).json()
  assert.deepEqual(lines,[{source:'mic',at:75,text:local}])
})

for(const stage of ['识别','提交'])test('腾讯会议双轨 · '+stage+'期间撤权立即中断两路，晚到结果不入会',{timeout:7000},async t=>{
  const h=await dual(t)
  if(stage==='提交')await h.overlap('mic')
  const stopped=Promise.all(h.signals.map(signal=>new Promise<void>(resolve=>{
    signal.addEventListener('abort',()=>resolve(),{once:true})
  })))
  const revoking=h.post(meetings,{op:'revoke',id:h.id,rev:1})
  await stopped
  assert.ok(h.signals.every(s=>s.aborted))
  h.release.resolve()
  assert.equal((await revoking).json().room.state,'revoked')
  h.micDone.resolve();h.macDone.resolve()
  assert.equal((await h.response).statusCode,409)
  assert.doesNotMatch((await h.stream).body,/"state":"heard"/)
  assert.equal((await h.post(meetings+'/transcript/'+h.id)).statusCode,409)
  assert.equal((await h.post(meetings)).json().room.batches,0)
  assert.ok(h.buffers.every(pcm=>pcm.every(n=>n===0)))
})

test('腾讯会议双轨 · 麦克风解码失败不影响应用音轨，错误不泄露识别器信息',{timeout:7000},async t=>{
  const h=await dual(t,true)
  h.micDone.resolve()
  const mic=await h.response
  assert.equal(mic.statusCode,424)
  assert.doesNotMatch(mic.body,/synthetic/)
  h.macDone.resolve()
  assert.equal((await h.stop('finish')).json().finished,true)
  assert.match((await h.stream).body,/"state":"heard"/)
  const {lines}=(await h.post(meetings+'/transcript/'+h.id)).json()
  assert.equal(lines.length,1)
  assert.equal(lines[0].source,'mac')
  assert.equal(lines[0].text,remote)
  assert.ok(h.buffers.every(pcm=>pcm.every(n=>n===0)))
})
