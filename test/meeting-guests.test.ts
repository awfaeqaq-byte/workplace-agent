import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {appendPassages,expireInvitations,guestsChanged,type Sharing} from '../server/meetings/guests.ts'
import {guestLimits,ownLocalJob} from '../shared/meeting-guests.ts'
import {workspaceStamp} from '../shared/workspace-stamp.ts'
import type {LiveJob} from '../shared/live.ts'
const share=():Sharing=>({host:{tenant:'fixture',actor:'lin',device:randomUUID(),rev:2},lines:[],sent:[]})

test('参会选段 · 仅保留最近完整原话，分离未选发言，跳过凭据与长句',()=>{
  const s=share()
  const allowed='周怡：我会核对合同。'
  const code='NX-'+Array(8).fill('ABCDE').join('-')
  appendPassages(s,[allowed,'周怡：下一句仅本部门。','李然：'+code,'李然：网址 https://example.invalid/a','李然：'+randomUUID().replaceAll('-',''),'李然：'+('长'.repeat(340))].join('\n'))
  assert.deepEqual(s.lines.map(l=>l.text),[allowed,'周怡：下一句仅本部门。'])
  const first=s.lines[0].id
  appendPassages(s,Array.from({length:30},(_,i)=>'周怡：记录第'+i+'行。').join('\n'))
  assert.equal(s.lines.length,guestLimits.recent)
  assert.equal(s.lines[0].text,'周怡：记录第6行。')
  assert.equal(s.lines.at(-1)?.text,'周怡：记录第29行。')
  assert.equal(new Set(s.lines.map(l=>l.id)).size,guestLimits.recent)
  assert.ok(!s.lines.some(l=>l.id===first))
})

test('参会邀请 · 到期清除内存中的原话与接收方职责引用，不修改接收方职责',()=>{
  const s=share()
  s.sent.push({id:randomUUID(),request:randomUUID(),rev:2,state:'joined',excerpts:['拟核对合同'],count:1,
    recipient:'legal',devices:[randomUUID()],offeredAt:100,expires:1000,checkedJob:randomUUID()})
  expireInvitations(s,999)
  assert.equal(s.sent[0].state,'joined')
  expireInvitations(s,1000)
  assert.equal(s.sent[0].state,'expired')
  assert.equal(s.sent[0].checkedJob,undefined)
  assert.deepEqual(s.sent[0].excerpts,[])
  expireInvitations(s,1001)
  assert.equal(s.sent[0].rev,3)
})

test('参会变动 · 接受时撤掉其他设备的入口，复查不通知主持人，过期只通知仍有资格的设备',()=>{
  const s=share(),host=s.host.device!,first=randomUUID(),other=randomUUID()
  const grant={id:randomUUID(),request:randomUUID(),recipient:'legal' as const,count:1,excerpts:['授权选段'],
    offeredAt:100,expires:1000,devices:[first,other]}
  s.sent.push({...grant,state:'offered',rev:1})
  const calls:string[][]=[]
  const wake=(tenant:string,devices:ReadonlySet<string>)=>{
    assert.equal(tenant,s.host.tenant)
    calls.push([...devices])
  }
  guestsChanged(undefined,s,wake)
  guestsChanged(s,structuredClone(s),wake)
  const accepted=structuredClone(s)
  accepted.sent[0]={...grant,state:'joined',rev:2,acceptedBy:first}
  guestsChanged(s,accepted,wake)
  const checked=structuredClone(accepted)
  checked.sent[0].checkedJob=randomUUID()
  guestsChanged(accepted,checked,wake)
  guestsChanged(checked,undefined,wake)
  expireInvitations(checked,1000,wake)
  expireInvitations(checked,1001,wake)
  guestsChanged(checked,undefined,wake)
  assert.deepEqual(calls,[[host,first,other],[host,first,other],[first],[host,first],[first,host]])
})

test('会议复查 · 仅允许既有的有效本岗本机职责',()=>{
  const j:LiveJob={id:randomUUID(),rev:1,status:'active',goal:'复核合约',notes:'查阅部门台账',
    createdAt:new Date().toISOString(),everyMinutes:1440,query:'',urls:[],runs:[],nextAt:null}
  assert.equal(ownLocalJob(j),true)
  assert.equal(ownLocalJob({...j,feed:true,notes:''}),true)
  assert.equal(ownLocalJob({...j,query:'行业价格'}),false)
  assert.equal(ownLocalJob({...j,urls:['https://example.invalid/']}),false)
  assert.equal(ownLocalJob({...j,status:'paused'}),false)
  assert.equal(ownLocalJob({...j,notes:'会议核查 已有提醒'}),false)
  assert.equal(ownLocalJob({...j,onSignal:true}),false)
  assert.equal(ownLocalJob(undefined),false)
})

test('会议身份 · 新配对设备不能补领，撤回与接受竞争，发起设备登出即失效',async()=>{
  const {mkdtempDisposable}=await import('node:fs/promises')
  const {tmpdir}=await import('node:os')
  const {join}=await import('node:path')
  await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-meeting-guests-unit-'))
  process.env.NEXUS_DATA_DIR=dir.path
  process.env.NEXUS_DISABLE_LOCAL_MODEL='1'
  process.env.NEXUS_LIVE_MODEL='0'
  for(const f of ['NEXUS_PUBLIC_ORIGIN','NEXUS_BRIDGE_CONFIG','NEXUS_INTEGRATIONS','NEXUS_FORM_CONFIG'])delete process.env[f]
  const {openCluster,localRoot}=await import('../server/postgres.ts')
  const {createApi}=await import('../server/api.ts')
  const {initSchema}=await import('../server/store.ts')
  assert.equal(localRoot,dir.path)
  const db=await openCluster()
  assert.equal(db.reused,false)
  await initSchema(db.pool)
  const app=await createApi(db.pool,0)
  try{
    const client=async()=>{
      const cookies:Record<string,string>={}
      let rev=1
      let scope=''
      const api=async(path:string,payload?:object,expected=[200])=>{
        const r=await app.inject({url:'/v1/'+path,method:payload?'POST':'GET',cookies,
          headers:{'x-session-revision':String(rev),...(path==='chat/notices'||path.includes('guests?')?{'x-workspace-scope':scope}:{})},payload})
        assert.ok(expected.includes(r.statusCode),path+' '+r.statusCode)
        for(const c of r.cookies){
          if(c.value)cookies[c.name]=c.value
          else delete cookies[c.name]
        }
        const res=r.json()
        if(path==='session'){rev=res.rev;scope=workspaceStamp({...res,device:res.team?.device})}
        return res
      }
      const login=async(args:object)=>{
        await api('team',args)
        return api('session')
      }
      const guests=(args?:object,expected?:number[])=>api('meetings/guests',args,expected)
      await api('session')
      return {api,login,guests}
    }
    const a=await client(),b=await client(),spare=await client()
    await a.login({op:'create',name:'跨岗位会议',label:'销售部',actor:'lin'})
    const {code}=await a.api('team',{op:'invite',actor:'legal'})
    const viewer=await b.login({op:'join',label:'法务部',code})
    const {room}=await a.api('meetings',{op:'invite',grant:{auto:false,share:true,consent:true}})
    await a.api('meetings',{op:'caption',id:room.id,rev:room.rev,eventId:randomUUID(),text:'周怡：请核对附件。'})
    const {stage}=await a.guests()
    const offer=async()=> (await a.guests({op:'offer',id:stage.id,rev:stage.rev,request:randomUUID(),
      role:'legal',minutes:5,lines:[stage.lines[0].id],confirmed:true})).outgoing[0]
    const grant=await offer()
    const notice=await b.api('chat/notices')
    assert.equal(notice.items[0].area,'meeting')
    const path=(id:string)=>'meetings/guests?invitation='+id
    assert.equal(notice.items[0].href,'#/meeting-desk?invitation='+grant.id)
    const scoped=await b.api(path(grant.id))
    assert.equal(scoped.incoming.length,1)
    assert.equal(scoped.incoming[0].excerpts,undefined)
    assert.equal(scoped.stage,undefined)
    assert.deepEqual(scoped.outgoing,[])
    assert.deepEqual((await b.api(path(randomUUID()))).incoming,[])
    assert.equal((await a.api(path(grant.id))).stage,undefined)
    await b.api(path('broken'),undefined,[422])
    await b.api(path(grant.id)+'&extra=1',undefined,[422])
    await b.api(path(grant.id)+'&invitation='+grant.id,undefined,[422])
    assert.equal(notice.channels.wecom.available,false)
    assert.ok(!JSON.stringify(notice).includes('请核对附件'))
    const pair=await b.api('team',{op:'pair'})
    await spare.login({op:'join',label:'法务备用端',code:pair.code})
    const command=(op:string,g:{id:string;rev:number})=>({op,id:g.id,rev:g.rev,confirmed:true})
    assert.deepEqual((await spare.guests()).incoming,[])
    assert.equal((await spare.api('chat/notices')).unread,0)
    await spare.guests(command('accept',grant),[404])
    assert.deepEqual((await spare.api(path(grant.id))).incoming,[])
    await b.api(path(randomUUID()),command('accept',grant),[422])
    await a.api(path(grant.id),command('revoke',grant),[422])
    assert.equal((await b.api(path(grant.id))).incoming[0].state,'offered')
    await Promise.all([b.guests(command('accept',grant),[200,409]),a.guests(command('revoke',grant))])
    assert.deepEqual((await b.guests()).incoming,[])
    assert.equal((await b.api('chat/notices')).items.length,0)
    assert.equal((await a.guests()).outgoing[0].state,'revoked')
    const second=await offer()
    assert.notEqual((await b.api('chat/notices')).items[0].id,notice.items[0].id)
    const accepted=await b.api(path(second.id),command('accept',second))
    assert.equal(accepted.incoming[0].excerpts[0],'周怡：请核对附件。')
    assert.deepEqual((await b.api(path(grant.id))).incoming,[])
    assert.deepEqual((await spare.api(path(second.id))).incoming,[])
    assert.equal((await b.api('chat/notices')).items.length,0)
    assert.deepEqual((await spare.guests()).incoming,[])
    await a.api('team',{op:'revoke',id:viewer.team.device})
    await b.guests(undefined,[401])
    assert.deepEqual((await spare.guests()).incoming,[])
    assert.equal((await a.guests()).outgoing[0].state,'left')
    const third=await offer()
    await spare.guests(command('accept',third))
    assert.equal((await spare.guests()).incoming[0].excerpts[0],'周怡：请核对附件。')
    await a.api('team',{op:'recovery'})
    await a.api('team',{op:'logout'})
    assert.deepEqual((await spare.guests()).incoming,[])
    await spare.guests(command('accept',third),[404])
    assert.ok(!(await spare.api('today')).focus.some((row:{area:string})=>row.area==='meeting'))
  }finally{await app.close();await db.stop()}
})
