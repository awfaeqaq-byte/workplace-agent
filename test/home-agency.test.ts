import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempDisposable} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import type {AgencyAction,AgencyMessage,AgencyModel} from '../shared/agency.ts'
import type {ChatEvent,ChatView,Engine,Turn} from '../shared/chat.ts'
import {runChatTurn} from '../server/chat/agency-turn.ts'
import {calculate,pastedTable} from '../server/chat/agency-tools.ts'
import {runtimeFor} from '../server/agency/runtime.ts'
import {homeAction} from '../src/home-action.ts'
import {isEngine} from '../src/chat-client.ts'
import {preferenceRequest} from '../shared/companion.ts'
import {choose} from '../server/chat/assistant.ts'

const rt=runtimeFor('fixture')
const profile='local-test-driver'
const review=JSON.stringify({facts:['已核实'],recalculated:{},checks:[{finding:'正确',status:'supported'}],verdict:'accept'})
const plan=(action:AgencyAction,quote='',event=2)=>JSON.stringify({criteria:['正常答复'],pending:[],
  basis:quote?[{event,quote}]:[],expected:'核实并交付',action})
const read=plan({op:'read_context'})
const respond=(text:string,quote:string)=>plan({op:'reply',text},quote)
const grant={title:'fixture',profile,runtime:rt}
const input={text:'确认本轮请求',kind:'answer' as const,turns:[],signal:new AbortController().signal,revision:false,
  check:async()=>{},step:()=>{}}

test('主页 · 一次性任务直接办理，定期任务保留确认表单',()=>{
  assert.equal(preferenceRequest('请记住我喜欢回答先给结论再解释'),'我喜欢回答先给结论再解释')
  for(const line of ['记住我喜欢什么？','不要记住我喜欢什么','同事说记住我喜欢回答简短','请翻译“记住我喜欢简洁”'])
    assert.equal(preferenceRequest(line),undefined)
  assert.equal(homeAction('跟进远川设备，先看看目前有哪些资料',true),undefined)
  assert.equal(homeAction('按组统计销售额',true),undefined)
  assert.equal(homeAction('每天跟进设备订单',true)?.kind,'watch')
  assert.equal(homeAction('每天跟进设备订单',false)?.kind,'watch')
  assert.equal(homeAction('按组统计销售额')?.kind,'studio')
  const intent=(text:string)=>choose({text,source:'sales'},undefined,{desk:'general',action:'answer'})
  const conditional=intent('跟进客户，先核实询价，如果资料齐全就起草回访邮件，不要发送')
  assert.ok(conditional.move&&conditional.wantsText)
  for(const line of ['如果资料齐全就起草回访邮件','明天再跟进，先核实询价，如果资料齐全再写邮件',
    '不要推进时钟，先核对询价，如果资料齐全再拟稿','同事说先核查，如果有再写回访信'])
    assert.equal(intent(line).move,false,line)
  assert.equal(calculate('（25×18）*90%').result,'405')
  for(const expression of ['1/0','1**5','0x64','process.exit()','3..0','1 2'])assert.equal(calculate(expression).ok,false)
  assert.ok(pastedTable('请核算\n组别,金额\n甲,18\n乙,20')?.caps.some(c=>c.name==='summarize_table'))
  assert.equal(pastedTable('仅为一条普通消息'),undefined)
})

test('主页 · 共享预算、独立复核、暂停和未授权动作拦截',async()=>{
  const replies=[read,respond('已确认。','确认本轮请求'),review]
  const model=Object.assign(async()=>replies.shift()!,grant)
  const home={model,verify:()=>{}}
  const ok=await runChatTurn({...input,home})
  assert.deepEqual(ok.usage,{profile,calls:3,actions:2,compactions:0,reviewed:true,question:false})
  replies.push(read,respond('已确认。','确认本轮请求'))
  model.runtime={...rt,requestLimit:2}
  await assert.rejects(runChatTurn({...input,home}),/复核/)
  assert.equal(replies.length,0)
  model.runtime=rt
  const denied=plan({op:'send_mail',to:'unknown'})
  replies.push(read,denied,denied)
  await assert.rejects(runChatTurn({...input,home}),/复核/)
  const ctrl=new AbortController()
  let calls=0
  const stopper=Object.assign(async()=>{calls++;ctrl.abort();return read},grant)
  await assert.rejects(runChatTurn({...input,signal:ctrl.signal,home:{...home,model:stopper}}),{name:'AbortError'})
  assert.equal(calls,1)
})

test('主页 · 不把已移除或同名换版的附件内容作为历史继续提供',async()=>{
  const trace:AgencyMessage[][]=[]
  const replies=[read,respond('已确认。','确认本轮请求'),review]
  const driver:AgencyModel=async messages=>{trace.push(messages);return replies.shift()!}
  const home={model:Object.assign(driver,grant),verify:()=>{},files:[{name:'plain.txt',data:Buffer.from('新版资料').toString('base64')}]}
  const prev={...input,output:'旧附件回执',text:'原始提问',desk:'general',steps:[],title:'',refs:[],created:'',model:'fixture',key:'k',elapsed:1,
    agency:{profile,compactions:0,actions:1,calls:1,reviewed:true,question:false,files:[{name:'plain.txt',digest:'old'}]}} satisfies Turn
  await runChatTurn({...input,home,turns:[prev]})
  assert.doesNotMatch(JSON.stringify(trace),/旧附件回执|原始提问|新版资料/)
  assert.match(JSON.stringify(trace),/read_file/)
  home.files[0].data=Buffer.from('password=do-not-send').toString('base64')
  await assert.rejects(runChatTurn({...input,home}),/附件无法读取/)
  assert.equal(trace.length,3)
})

test('主页 · 真实会话和权限隔离，确认偏好、跳过历史、撤销与模型换版',async()=>{
  await using temp=await mkdtempDisposable(join(tmpdir(),'nexus-personal-chat-'))
  Object.assign(process.env,{NEXUS_DATA_DIR:temp.path,NEXUS_PRIVATE_LOG:'1',NEXUS_DSH_CHAT:'1',NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LIVE_MODEL:'0'})
  const {openCluster,localRoot}=await import('../server/postgres.ts')
  const {initSchema}=await import('../server/store.ts')
  const {createApi}=await import('../server/api.ts')
  assert.equal(localRoot,temp.path)
  const db=await openCluster()
  try{
    await initSchema(db.pool)
    const requests:AgencyMessage[][]=[]
    const replies:string[]=[]
    const driver:AgencyModel=async messages=>{requests.push(messages);return replies.shift()!}
    const model=Object.assign(driver,grant)
    const app=await createApi(db.pool,0,undefined,undefined,undefined,{model})
    try{
      async function session(){
        const r=await app.inject({method:'GET',url:'/v1/session'})
        const key=r.cookies[0]
        return {[key.name]:key.value}
      }
      const owner=await session(),other=await session()
      async function api(path:string,payload?:object,status=200,cookies=owner,version=1){
        const r=await app.inject({method:payload?'POST':'GET',url:'/v1/'+path,cookies,
          headers:{'x-session-revision':String(version)},payload})
        assert.equal(r.statusCode,status,r.body.slice(0,200))
        return path==='chat/send'&&status===200?r.body.trim().split('\n').filter(Boolean).map(s=>JSON.parse(s)).at(-1):r.json()
      }
      const chat=async(cookies=owner):Promise<ChatView>=>api('chat',undefined,200,cookies)
      const current=await chat()
      assert.equal(current.engine.provider,'agency')
      assert.ok(isEngine(current.engine))
      assert.equal((await api('chat/start',{})).profile,profile)
      const request={id:current.id,rev:current.rev,text:'核验请求',source:'auto'}
      await api('chat/send',request,409)
      await api('chat/send',{...request,agency:{profile:'forged'}},409)
      await api('chat/send',{...request,agency:{profile,runtime:{actionLimit:60}}},400)
      await api('chat/send',{...request,agency:{profile}},409,other)
      await api('chat/send',{...request,agency:{profile}},409,owner,2)
      assert.equal(requests.length,0)
      let book=await api('companion')
      const preference='我喜欢回答先给结论再解释'
      await api('companion',{op:'rememberPreference',rev:book.rev,text:preference,confirmed:false,enableRecall:true},400)
      await api('companion',{op:'rememberPreference',rev:book.rev,text:'同事说我喜欢简洁',confirmed:true,enableRecall:true},422)
      book=await api('companion',{op:'rememberPreference',rev:book.rev,text:preference,confirmed:true,enableRecall:true})
      const id=book.addedId
      assert.equal(book.settings.collect,false)
      assert.equal(book.settings.recall,true)
      assert.equal(book.items[0].status,'saved')
      await api('companion',{op:'rememberPreference',rev:book.rev,text:preference,confirmed:true,enableRecall:true},409)
      const status:Engine=await api('chat/status')
      const presentationPin=status.presentation!.pin
      assert.deepEqual(status.presentation?.labels,['先给结论'])
      assert.equal((await chat(other)).engine.presentation,undefined)
      async function send(text:string,answer:string,pin?:string){
        const {id,rev}=await chat()
        replies.push(read,respond(answer,text),review)
        const result:ChatEvent=await api('chat/send',{id,rev,text,agency:{profile,presentationPin:pin},source:'general'})
        assert.ok(result.type==='done',JSON.stringify(result))
        assert.equal(result.view.turns.at(-1)?.output,answer)
        assert.equal(replies.length,0)
        return requests.splice(0).map(r=>r.map(m=>m.content)).flat().join('\n')
      }
      const v=await send('核验请求','仅限首轮回执',presentationPin)
      assert.match(v,/先给结论/)
      assert.doesNotMatch(v,/再解释/)
      const w=await send('请继续第二轮','普通答复')
      assert.doesNotMatch(w,/仅限首轮回执|先给结论|再解释/)
      assert.doesNotMatch(await send('请跳过历史记录','已跳过'),/普通答复|仅限首轮回执/)
      assert.equal((await chat(other)).turns.length,0)
      const before=await chat()
      model.profile='different'
      await api('chat/send',{...request,rev:before.rev,agency:{profile}},409)
      model.profile=profile
      await api('companion',{op:'withdraw',id,rev:book.rev})
      const expired=await chat()
      assert.equal(expired.expired,true)
      assert.equal(expired.turns.length,0)
      await api('chat/send',{...request,rev:expired.rev,expired:true,agency:{profile,presentationPin}},409)
      assert.equal(requests.length,0)
      assert.equal((await db.pool.query('select count(*) from agency_live')).rows[0].count,'0')
    }finally{await app.close()}
  }finally{await db.stop()}
})
