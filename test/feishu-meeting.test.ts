import {test} from 'node:test'
import assert from 'node:assert/strict'
import {setTimeout as wait} from 'node:timers/promises'
import Fastify from 'fastify'
import type {Pool} from 'pg'
import type {LarkChannel,MeetingEventMap,MeetingSession,MeetingTranscriptEvent} from '@larksuite/channel'
import {registerMeetings} from '../server/meetings/http.ts'
import {feishuMeetings,openChannel,type FeishuFactory} from '../server/meetings/feishu.ts'
import {feishuNumber} from '../shared/feishu-meeting.ts'
import {formatTranscript} from '../shared/meeting-minutes.ts'
import {hasMeetingAccess} from '../shared/meeting-links.ts'
import {chatMeeting} from '../src/meeting-intent.ts'
import {openRoom} from '../server/meetings/room.ts'
import type {Client} from '../server/store.ts'

const credentials={appId:'cli_dummyapp',appSecret:'synthetic-demo-secret'}
const number='123456789'
const payload={grant:{auto:true,minutes:true,consent:true},connection:{mode:'bot' as const,meetingNo:number,app:credentials,password:'private-demo'}}
const path='/v1/chat/meeting-feishu'
const transcript:MeetingTranscriptEvent={meetingId:'external',selfEcho:false,actor:{id:'person-1',name:'林岚'},
  text:'我明天下午三点核对合同。',sentenceId:'a',endMs:900}
function fake(){
  const handlers:Partial<MeetingEventMap>={}
  const calls:string[]=[]
  const session={meetingId:'external',meetingNo:number,
    on:(kind:string,handler:unknown)=>{Object.assign(handlers,{[kind]:handler});return ()=>{}},
    leave:async()=>{calls.push('leave')}} as unknown as MeetingSession
  const factory:FeishuFactory=async config=>{
    assert.deepEqual(config,credentials)
    return {on:()=>()=>{},connect:async()=>{calls.push('connect')},disconnect:async()=>{calls.push('disconnect')},
      joinMeeting:async(no,opts)=>{
        assert.equal(no,number)
        assert.equal(opts?.password,'private-demo')
        calls.push('join')
        return session
      },
      followMyMeeting:async opts=>{
        assert.equal(opts.meetingNo,number)
        assert.equal(opts.userAccessToken,'synthetic-user-token')
        calls.push('follow')
        return session
      }}
  }
  return {factory,session,calls,handlers}
}
async function until(ready:()=>boolean){
  for(let n=0;n<150;n++){if(ready())return;await wait(20)}
  assert.fail('等待会议事件超时')
}

test('飞书会议 · 只提取九位号码，识别聊天入口并拦截伪造域名',()=>{
  assert.equal(feishuNumber('123 456 789'),number)
  const url='https://vc.feishu.cn/j/'+number+'?pwd=private'
  assert.equal(feishuNumber(url),number)
  assert.equal(chatMeeting(url,'auto',false)?.platform,'飞书')
  assert.equal(chatMeeting('帮我参加飞书会议','auto',false)?.platform,'飞书')
  assert.equal(hasMeetingAccess(url),true)
  assert.equal(chatMeeting('不要参加飞书会议','auto',false),null)
  for(const bad of ['12345678','https://vc.feishu.cn.evil.test/j/'+number,'https://foo@vc.feishu.cn/j/'+number,'http://vc.feishu.cn/j/'+number])assert.equal(feishuNumber(bad),'')
})

for(const auto of [false,true])test('飞书参会 HTTP · '+(auto?'开启自动提醒':'仅建议')+'下的授权、按句修订、同名区分、校对、单项提醒及撤销',async t=>{
  const {factory,handlers,calls}=fake()
  const app=Fastify()
  t.after(()=>app.close())
  const query=async(sql:string)=>sql.startsWith('SELECT actor,rev')?{rowCount:1,rows:[{actor:'lin',rev:1}]}:{rows:[]}
  const pool={connect:async()=>({query,release:()=>{}})} as unknown as Pool
  await registerMeetings(app,pool,async req=>({actor:'lin',tenant:String(req.headers.workspace??'mine'),rev:1}),req=>req.headers.paired==='1',factory)
  const request=async(url:string,body?:object,status=200,extra:Record<string,string>={})=>{
    const res=await app.inject({url,method:body?'POST':'GET',headers:{'x-session-revision':'1',paired:'1',...extra},payload:body})
    assert.equal(res.statusCode,status,res.body)
    assert.doesNotMatch(res.body,/synthetic|private-demo|dummyapp|person-1|123456789/)
    return res.json()
  }
  await request(path,payload,403,{paired:'0'})
  await request(path,payload,409,{'x-session-revision':'2'})
  await request(path,{...payload,grant:{consent:false,minutes:true,auto:false}},422)
  await request(path,{...payload,connection:{...payload.connection,meetingNo:'invalid'}},422)
  assert.equal(calls.length,0)
  const {room}=await request(path,{...payload,grant:{...payload.grant,auto}})
  assert.equal(room.auto,auto)
  assert.equal(room.feishu.state,'connecting')
  await until(()=>!!handlers.transcript)
  await request(path,payload,409,{workspace:'another'})
  assert.deepEqual([...calls],['connect','join'])
  const meetings='/v1/meetings',lines=meetings+'/transcript/'+room.id
  const view=async()=>(await request(meetings)).room
  assert.equal((await view()).feishu.state,'joined')
  await request(lines,undefined,404,{workspace:'another'})
  for(const patch of [{selfEcho:true},{meetingId:'other'},{text:'入会密码：demo'}])await handlers.transcript!({...transcript,...patch})
  assert.equal((await view()).batches,0)
  assert.equal((await view()).feishu.skipped,1)
  await handlers.transcript!({...transcript,text:'我明天',endMs:300})
  assert.equal((await view()).notes.length,0)
  await handlers.transcript!(transcript)
  await handlers.transcript!({...transcript,text:'旧版本',endMs:400})
  await handlers.transcript!(transcript)
  await handlers.transcript!({...transcript,actor:{id:'person-2',name:'林岚'},sentenceId:'b',text:'收到。'})
  const current=await view()
  assert.equal(current.created,0)
  assert.equal(current.notes.length,1)
  assert.equal(current.notes[0].state,'suggested')
  assert.equal(current.notes[0].speechIndex,0)
  assert.equal(current.batches,2)
  assert.equal(current.characters,transcript.text.length+3)
  const snapshot=await request(lines)
  assert.match(formatTranscript(snapshot.lines),/林岚：我明天下午三点核对合同。\n.*林岚 2：收到。/)
  await request(meetings,{op:'verify',id:room.id,rev:current.rev,index:0,eventId:crypto.randomUUID(),process:false,confirmed:true,text:'林岚：已人工校对。'})
  assert.equal((await view()).notes.length,0)
  await handlers.transcript!({...transcript,text:'覆盖已核对的原文',endMs:990})
  await handlers.transcript!({...transcript,sentenceId:'c',text:'我明天下午四点核对库存。'})
  await handlers.transcript!({...transcript,sentenceId:'d',text:'好。'})
  const next=await view()
  const action={op:'remind',id:room.id,rev:next.rev,note:next.notes[0].id,owner:'林岚'}
  await request(meetings,{...action,note:current.notes[0].id},409)
  const accepted=await request(meetings,action)
  assert.equal(accepted.room.created,1)
  assert.equal(accepted.room.auto,auto)
  assert.equal(accepted.room.notes[0].state,'created')
  await request(meetings,{...action,rev:accepted.room.rev},409)
  const result=await request(meetings,{op:'end',id:room.id,rev:(await view()).rev})
  assert.equal(result.transcript[0].text,'林岚：已人工校对。')
  await until(()=>calls.includes('disconnect'))
  assert.deepEqual([...calls],['connect','join','leave','disconnect'])
  await handlers.transcript!(transcript)
  await request(lines,undefined,409)
  const follow=await request(path,{grant:payload.grant,connection:{mode:'follow',app:credentials,meetingNo:number,userAccessToken:'synthetic-user-token'}})
  await until(()=>calls.includes('follow'))
  assert.equal((await view()).feishu.state,'following')
  await request(meetings,{op:'revoke',id:follow.room.id,rev:follow.room.rev})
  await until(()=>calls.length===7)
  assert.deepEqual(calls.slice(-3),['follow','leave','disconnect'])
  await handlers.transcript!(transcript)
  assert.equal((await view()).state,'revoked')
})

const room=async()=>(await openRoom({} as Client,{auto:false,minutes:true,consent:true},Date.now())).view
const hooks={check:async()=>{},append:async()=>{}}
test('飞书权限拒绝和异常只返回本地提示，晚到的入会回执仍需离会',async()=>{
  const f=fake()
  const failed=feishuMeetings(async config=>{
    const sdk=await f.factory(config)
    sdk.joinMeeting=async()=>{throw {code:'permission_denied',context:{consoleUrl:'https://invalid.example/signed'}}}
    return sdk
  })
  const view=await room()
  failed.reserve(payload.connection).start(view,hooks)
  await until(()=>f.calls.includes('disconnect'))
  assert.equal(failed.present(view).feishu?.state,'failed')
  assert.doesNotMatch(JSON.stringify(failed.present(view)),/signed|example|private-demo/)
  await failed.close()
  const gate=Promise.withResolvers<MeetingSession>()
  const delayed=feishuMeetings(async config=>{
    const sdk=await f.factory(config)
    sdk.joinMeeting=()=>{f.calls.push('pending');return gate.promise}
    return sdk
  })
  delayed.reserve(payload.connection).start(view,hooks)
  await until(()=>f.calls.includes('pending'))
  const stop=delayed.stop(view.id)
  gate.resolve(f.session)
  await stop
  assert.deepEqual(f.calls.slice(-2),['leave','disconnect'])
  assert.equal(f.handlers.transcript,undefined)
})

test('官方 Channel SDK 跟随模式 · 本地代替两个飞书 HTTP 响应，验证真实转写解析',async()=>{
  const received:string[]=[]
  const factory:FeishuFactory=async config=>{
    const channel=await openChannel(config) as LarkChannel
    const api=channel.rawClient.vc.v1.bot
    Object.assign(api,{
      userActiveMeeting:async()=>({data:{meetings:[{meeting_no:'987654321',meeting_id:'other'},{meeting_no:number,meeting_id:'external'}]}}),
      events:async({params}:{params:{meeting_id:string}})=>{
        assert.equal(params.meeting_id,'external')
        return {data:{events:[{event_id:'1',payload:{meeting:{id:'external'},activity_event_type:'transcript_received',
          transcript_received_items:[{speaker:{id:'test-user',user_name:'许宁'},text:'确认收到',sentence_id:'s1'}]}}]}}
      }
    })
    return channel
  }
  const client=feishuMeetings(factory)
  try{
    client.reserve({mode:'follow',app:credentials,userAccessToken:'test-only-token',meetingNo:number})
      .start(await room(),{...hooks,append:async data=>{received.push(formatTranscript([data.line]))}})
    await until(()=>received.length>0)
    assert.match(received[0],/许宁：确认收到/)
  }finally{await client.close()}
})

test('官方 Channel SDK 机器人模式 · 入会参数、事件分发、同号回放和离会提醒',async()=>{
  const {LarkChannel:SDK}=await import('@larksuite/channel')
  // Inject the payload after transport decoding. No socket or Feishu API is opened.
  const channel=new SDK({...credentials,transport:'webhook',logger:{trace(){},debug(){},info(){},warn(){},error(){}}})
  const calls:unknown[]=[]
  Object.assign(channel.rawClient,{request:async()=>({bot:{open_id:'assistant'}})})
  Object.assign(channel.rawClient.vc.v1.bot,{
    join:async(input:unknown)=>{calls.push(input);return {data:{meeting:{id:'m1',meeting_no:number}}}},
    leave:async(input:unknown)=>{calls.push(input);throw Error('simulated network failure')}
  })
  const client=feishuMeetings(async()=>channel)
  const view=await room()
  const lines:string[]=[]
  try{
    client.reserve(payload.connection).start(view,{...hooks,append:async row=>{lines.push(row.line.speaker+'：'+row.line.text)}})
    await until(()=>client.present(view).feishu?.state==='joined')
    assert.deepEqual((calls[0] as {data:{join_identify:unknown}}).data.join_identify,{meeting_no:number})
    const dispatch=channel as unknown as {dispatchToHandlers:(name:string,event:object)=>Promise<void>}
    const activity={activity_event_type:'transcript_received',meeting:{id:'m1'},transcript_received_items:[
      {speaker:{id:{open_id:'speaker'},user_name:'林岚'},text:'报价更新',sentence_id:'s1'},
      {speaker:{id:{open_id:'assistant'},user_name:'管家'},text:'自身回音',sentence_id:'s2'}]}
    for(let i=0;i<2;i++)await dispatch.dispatchToHandlers('vc.bot.meeting_activity_v1',{event_id:'evt1',meeting_activity_items:[activity]})
    assert.deepEqual(lines,['林岚：报价更新'])
    assert.equal(await client.stop(view.id),false)
    assert.deepEqual(calls[1],{data:{meeting_id:'m1'}})
  }finally{await client.close()}
})
