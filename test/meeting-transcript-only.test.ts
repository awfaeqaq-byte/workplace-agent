import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {test} from 'node:test'
import Fastify from 'fastify'
import type {Pool} from 'pg'
import {registerMeetings} from '../server/meetings/http.ts'

const meetings='/v1/meetings'
const secretLine='今天决定调整模拟产线的包装。'

test('实时转写 · 可看临时原文，结束或撤销后不交付原文，仅字幕和生成纪要保持原行为',async t=>{
  const app=Fastify()
  t.after(()=>app.close())
  const query=async(sql:string)=>{
    if(sql.startsWith('SELECT actor,rev'))return {rowCount:1,rows:[{actor:'lin',rev:1}]}
    assert.match(sql,/^(BEGIN|COMMIT|ROLLBACK|SET LOCAL ROLE|SELECT set_config)/)
    return {rows:[]}
  }
  const pool={connect:async()=>({query,release:()=>{}})} as unknown as Pool
  await registerMeetings(app,pool,async()=>({actor:'lin',tenant:'test',rev:1}),()=>true,undefined,undefined,{
    list:async()=>[{bundle:'com.tencent.meeting',name:'腾讯会议',pid:7351,launch:1700333300000}],
    start:()=>assert.fail('不得启动真实音源'),
    transcribe:async()=>secretLine,tickMs:1000,leaseMs:6000
  })
  const api=async(url:string,payload?:object,status=200)=>{
    const result=await app.inject({method:payload?'POST':'GET',url,payload,
      headers:{host:'localhost:1234',origin:'http://localhost:1234','x-session-revision':'1'}})
    assert.equal(result.statusCode,status,result.body)
    return result.json()
  }
  const invite=(flags:object,status?:number)=>api(meetings,{op:'invite',grant:{auto:false,consent:true,...flags}},status)
  const speak=(id:string,status?:number)=>api(meetings+'/speech',{id,eventId:randomUUID(),consent:true,
    source:'mic',at:1000,pcm:Buffer.alloc(8000,11).toString('base64')},status)
  await invite({transcript:true,minutes:true},422)
  const captions=(await invite({})).room
  await speak(captions.id,409)
  await api(meetings+'/transcript/'+captions.id,undefined,403)
  await api(meetings,{op:'end',id:captions.id,rev:captions.rev})
  for(const op of ['end','revoke']){
    const {room}=await invite({transcript:true})
    const id=room.id
    assert.equal(room.minutes,undefined)
    assert.equal(room.transcript,true)
    assert.equal((await api('/v1/chat/meeting-mac-audio',{op:'list',id})).apps[0].name,'腾讯会议')
    await speak(id)
    const {rev,lines}=await api(meetings+'/transcript/'+id)
    assert.equal(lines[0].text,secretLine)
    const closed=await api(meetings,{op,id,rev})
    assert.equal(closed.room.state,op==='end'?'ended':'revoked')
    assert.equal(closed.transcript,undefined)
    assert.deepEqual(closed.room.notes,[])
    assert.ok(!JSON.stringify(await api(meetings)).includes(secretLine))
    await api(meetings+'/transcript/'+id,undefined,409)
  }
  const {room:{id}}=await invite({minutes:true})
  const {rev}=await speak(id)
  assert.equal((await api(meetings,{op:'end',id,rev})).transcript[0].text,secretLine)
})
