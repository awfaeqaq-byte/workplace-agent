// One owner, a legal colleague, and a separate organization. The system under
// test sees only normal HTTP, leases, file events and an isolated ticket peer.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {setTimeout as wait} from 'node:timers/promises'
import test from 'node:test'
import type {NoticeView} from '../shared/notices.ts'
import type {StudioWatch} from '../shared/studio-watch.ts'
import type {RuntimeOverview} from '../shared/runtime-overview.ts'
import type {Ticket} from '../shared/handoff.ts'
import {setup} from './fixtures/bridge-recovery.ts'

const stamp=({id,rev}:{id:string;rev:number})=>({id,rev})
async function until<T>(reason:string,lookup:()=>Promise<T|false|undefined>){
  const end=performance.now()+18_000
  while(performance.now()<end){
    const result=await lookup()
    if(result)return result
    await wait(120)
  }
  return assert.fail(reason)
}
const name='设备评审底稿.csv'
const quote=(cost:number)=>[
  '产线,设备,新机报价(元),旧机残值(元),安装调试费(元),切换停机损失(元),月停机损失(元),月维护费(元),新机月停机损失(元),新机月维护费(元),报价有效至',
  '一线,东仓机械臂 AZ-071,'+cost+',24000,8000,4000,6800,2200,1600,900,2099-03-17',
  '二线,西仓机械臂 BX-271,85190,23210,8200,4800,6800,2200,1600,900,2099-12-15'
].join('\n')

test('无人值守交接 · 设备报价复算、岗位复核、批准途中宕机和原号查回执',{timeout:100_000},async t=>{
  const {login,vendor,interrupt,restart}=await setup(t)
  const owner=await login({op:'create',name:'设备评审工作区',actor:'boss',label:'负责人'})
  const {code}=await owner.call('team',{op:'invite',actor:'legal'})
  const legal=await login({op:'join',code,label:'法务电脑'})
  const other=await login({op:'create',name:'独立工作区',actor:'boss',label:'独立电脑'})
  const notices=async():Promise<NoticeView>=>owner.call('chat/notices')
  const tasks=async():Promise<RuntimeOverview>=>owner.call('runtime/tasks')
  const handoff='live/handoffs'
  const {file}=await owner.call('studio/files',{op:'new',name,text:quote(127640)})
  const live={op:'create',key:randomUUID(),input:{goal:'核查两条产线机械臂换新成本和维保风险',
    notes:'',query:'',urls:[],everyMinutes:1440,onFileChange:true,workFile:{name,version:file.version,confirmed:true}}}
  const run={op:'create',key:randomUUID(),input:{goal:'合计新机报价(元)',mode:'agent',model:'rules',
    source:{kind:'file',name,version:file.version}}}
  const [{createdId},{id}]=await Promise.all([owner.call('live',live),owner.call('studio',run)])
  const completed=await until('未生成首轮复算',async()=>{
    const job=(await owner.call('studio')).runs[0]
    return job&&!['running','queued'].includes(job.status)&&job
  })
  assert.equal(completed.id,id)
  assert.equal(completed.status,'done',completed.issue)
  const amount=(raw:string)=>JSON.parse(raw)[0].合计
  assert.equal(amount(completed.computed),212830)
  await owner.call('studio',{op:'save',...stamp(completed),title:'复算两台设备报价',description:''})
  const {skills:[sk]}=await owner.call('studio')
  const track={op:'track',key:randomUUID(),skill:sk.id,skillRev:sk.rev,name,version:file.version,interval:1440,confirmed:true}
  const {id:watchId}=await owner.call('studio/watch',track)
  const watch=async():Promise<StudioWatch>=>(await owner.call('studio')).watches[0]
  const detail='studio/watch?id='+watchId
  const initial=await until('尚未建立设备报价基线',async()=>{
    const row=await watch()
    return row?.status==='waiting'&&!!row.output&&row
  })
  assert.equal(amount(initial.output!),212830)
  const single=await owner.call(detail)
  assert.equal(amount(single.output),212830)
  for(const hidden of [file.version,sk.id,id,createdId,'AZ-071','BX-271','127640','85190','digest','lease'])
    assert.ok(!JSON.stringify(single).includes(hidden))
  await owner.call(detail+'&id='+watchId,undefined,422)
  await owner.call(detail+'&op=stopWatch',undefined,422)
  const first=await until('缺少设备工作文件授权',async()=>{
    const job=await owner.live()
    return job?.status==='active'&&job.runs[0]?.workVersion===file.version&&job
  })
  assert.equal(first.id,createdId)
  assert.match(JSON.stringify(first.runs[0]),/AZ-071/)
  const {preview}=await owner.call(handoff,{op:'preview',job:createdId,revision:first.rev,recipient:'legal',
    question:'请核对设备换新验收及维保条款，是否需要签署补充协议？',excerpt:'',hours:2})
  assert.equal((await legal.call(handoff)).tickets.length,0)
  const sent=(await owner.call(handoff,{op:'send',...stamp(preview),confirmed:true})).tickets[0]
  const accepted=(await legal.call(handoff,{op:'accept',...stamp(sent)})).tickets[0]
  const verifyIsolation=async()=>{
    for(const member of [legal,other]){
      await member.call(detail,undefined,404)
      for(const route of [handoff,'chat/notices','runtime/tasks','studio','live','today']){
        const content=JSON.stringify(await member.call(route))
        assert.doesNotMatch(content,/AZ-071|BX-271|127640|72640|设备评审底稿|复算两台设备报价|设备换新审批单/)
        for(const key of [createdId,id,watchId,file.version])assert.ok(!content.includes(key),route)
      }
    }
    assert.deepEqual((await other.call(handoff)).tickets,[])
    await legal.call(handoff+'/replies?job='+createdId,undefined,404)
  }
  await verifyIsolation()
  const reply={op:'reply',...stamp(accepted),reply:'换新安装需要书面批准。请先核实双方签署记录。',confirmed:true}
  await legal.call(handoff,reply)
  await legal.call(handoff,reply,409)
  const ticket=async():Promise<Ticket>=>(await owner.call(handoff)).tickets[0]
  const reviewed=await until('法务回复没有进入原职责复核',async()=>{
    const row=await ticket()
    return row.review?.state==='done'&&row.review
  })
  assert.equal(reviewed.check,'authorization')
  const basis=reviewed.runAt
  const currentBasis=async()=>{
    const row=await ticket()
    assert.ok(row.review?.state==='done')
    return row.review.runAt
  }
  assert.ok(basis)
  assert.equal((await owner.live()).runs.find(r=>r.at===basis)?.workVersion,file.version)
  const {file:changed}=await owner.call('studio/files',{op:'edit',name,version:file.version,text:quote(72640),confirmed:true})
  const change=await until('更新后的两个后台任务未使用同一版本',async()=>{
    const [j,w]=await Promise.all([owner.live(),watch()])
    return j.status==='active'&&j.runs[0].workVersion===changed.version&&w.status==='waiting'&&
      w.history[0]?.version===changed.version&&w
  })
  assert.equal(change.id,watchId)
  assert.equal(change.checked,2)
  assert.equal(change.changed,1)
  assert.equal(amount(change.output!),157830)
  assert.equal(amount((await owner.call(detail)).output),157830)
  assert.equal(await currentBasis(),basis)
  const note=(await notices()).items.find(x=>x.href==='#/studio?watch='+watchId)
  assert.ok(note&&!note.read)
  await owner.call('chat/notices',{op:'read',id:note.id})
  assert.equal(vendor.calls.length,0,'复核结果不应触发企业提交')
  const job=await owner.live()
  const target='REVIEW-304'
  const outgoing=(await owner.call('bridge',{op:'preview',job:job.id,rev:job.rev,target,
    kind:'ticket_note',message:'设备换新审批单请核对双方签署情况。'})).outbox[0]
  assert.equal(vendor.calls.length,0)
  const approval={op:'approve',...stamp(outgoing),confirmed:true}
  const gate=Promise.withResolvers<void>()
  vendor.plans.set(target,{holdPost:gate.promise})
  try{await interrupt(outgoing,()=>owner.call('bridge/receipt',approval))}finally{gate.resolve()}
  await until('原工单未按原号核对',async()=> (await owner.read(outgoing)).status==='confirmed')
  await owner.call('bridge/receipt',approval,409)
  await legal.call('bridge/receipt?id='+outgoing.id,undefined,404)
  await other.call('bridge/receipt?id='+outgoing.id,undefined,404)
  assert.deepEqual(vendor.methods(outgoing),['POST','GET'])
  assert.doesNotMatch(JSON.stringify(vendor.actions.get(outgoing.id)),/127640|72640|AZ-071|BX-271|底稿|法务|补充协议/)
  assert.equal((await tasks()).items.find(r=>r.id==='action:'+outgoing.id)?.state,'done')
  assert.equal((await notices()).items.find(r=>r.id===note.id)?.read,true)
  assert.equal((await owner.call('live',live)).createdId,createdId)
  assert.equal((await owner.call('studio',run)).id,id)
  assert.equal((await owner.call('studio/watch',track)).id,watchId)
  await restart()
  await verifyIsolation()
  assert.equal((await owner.call('studio')).runs.length,1)
  assert.equal((await owner.call('live')).jobs.length,1)
  assert.equal((await watch()).checked,2)
  assert.equal(await currentBasis(),basis)
  assert.deepEqual(vendor.methods(outgoing),['POST','GET'])
  await owner.control('revoke')
  await owner.call('bridge/receipt?id='+outgoing.id,undefined,404)
  assert.equal((await legal.call(handoff)).tickets.length,0)
  assert.ok(!(await tasks()).items.some(r=>r.id==='action:'+outgoing.id))
  assert.equal((await watch()).status,'waiting','撤回专属调查不能连带取消独立授权的复算')
  await verifyIsolation()
})
