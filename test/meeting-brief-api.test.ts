import {randomBytes,randomUUID} from 'node:crypto'
import {mkdtempDisposable,readFile,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import assert from 'node:assert/strict'
import test from 'node:test'
import {validateBrief} from '../server/meetings/brief.ts'
import {recordSpeech,type Room} from '../server/meetings/room.ts'
import {roomLimits} from '../shared/meeting-room.ts'

test('机器片段只作转写，幂等、限额、停听和不同内容重放',()=>{
  const r:Room={view:{id:randomUUID(),state:'listening',started:new Date().toISOString(),expires:new Date(Date.now()+10000).toISOString(),
    auto:true,rev:1,characters:0,batches:0,created:0,notes:[],minutes:true},holds:new Set(),events:new Map(),jobs:[],transcript:[]}
  const row={source:'mic' as const,at:3100,text:'小周：我明天下午三点核对库存。'}
  const id=randomUUID()
  assert.equal(recordSpeech(r,id,row),true)
  assert.equal(recordSpeech(r,id,row),false)
  assert.equal(r.view.created,0)
  assert.equal(r.jobs.length,0)
  assert.throws(()=>recordSpeech(r,id,{...row,at:4400}),/同一字幕/)
  r.view.batches=roomLimits.events
  assert.throws(()=>recordSpeech(r,randomUUID(),row),/上限/)
  r.view.state='revoked'
  assert.throws(()=>recordSpeech(r,randomUUID(),row),/未开启/)
})

test('纪要的证据校验拒绝空行、重复引用和模型臆造字段，建议与未确认的事项留待核实',()=>{
  const body='王芳：我们建议尽快上线。\n\n林岚：尚未确认安排。'
  const make=(kind:string,refs:number[],fields={})=>JSON.stringify({title:'上线评审',items:[{kind,refs,text:'本周上线',...fields}]})
  assert.equal(validateBrief(make('decision',[1]),body).items[0].kind,'open')
  assert.equal(validateBrief(make('action',[3]),body).items[0].kind,'open')
  for(const refs of [[1,1],[2],[4],[0],[]])assert.throws(()=>validateBrief(make('action',refs),body))
  assert.throws(()=>validateBrief(make('open',[3],{run:'send'}),body))
  assert.throws(()=>validateBrief(make('open',[1],{text:'入会口令 DEMO'}),body))
})

test('本机会议接口 · CLI 单次同意、配对、原文行号、私有存档和切岗隔离',{timeout:45000},async t=>{
  if(!['darwin','linux'].includes(process.platform)){t.skip('本机 CLI 测试需要 Unix 可执行文件');return}
  await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-brief-'))
  const file=join(dir.path,'brief.cjs'),output=join(dir.path,'request.txt')
  const previous=process.env
  process.env={...previous,NEXUS_DATA_DIR:dir.path,NEXUS_CODEX_CHAT:'1',NEXUS_CODEX_BIN:file,NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LIVE_MODEL:'0'}
  for(const key of ['NEXUS_PUBLIC_ORIGIN','NEXUS_PUBLIC_PROXY','NEXUS_WORKER_ID','NEXUS_INTEGRATIONS','NEXUS_BRIDGE_CONFIG'])delete process.env[key]
  t.after(()=>{process.env=previous})
  await writeFile(file,'#!'+process.execPath+'\n'+"if(process.argv[2]==='login')process.exit(0)\nif(process.argv[2]!=='exec')process.exit(3)\nconst fs=require('node:fs')\nfs.writeFileSync(__dirname+'/request.txt',fs.readFileSync(0))\nconst answer={title:'查库存',items:[{kind:'action',refs:[2],owner:'许宁',text:'核对库存'}]}\nconsole.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:JSON.stringify(answer)}}))\nconsole.log(JSON.stringify({type:'turn.completed'}))\n",{mode:0o700})
  const {openCluster}=await import('../server/postgres.ts')
  const {createApi}=await import('../server/api.ts')
  const {initSchema}=await import('../server/store.ts')
  const db=await openCluster()
  try{
    await initSchema(db.pool)
    const app=await createApi(db.pool,0)
    try{
      const session=(await app.inject('/v1/session')).cookies[0]
      const ticket=randomBytes(24).toString('hex')
      await writeFile(join(dir.path,'.codex-pair-'+ticket),'',{mode:0o600})
      const proof=(await app.inject('/codex-pair/'+ticket+'?to=meetings'))
      assert.equal(proof.headers.location,'/#/meeting-desk')
      const paired=proof.cookies[0],solo={[session.name]:session.value},all={...solo,[paired.name]:paired.value}
      const call=async(path:string,payload?:object,status=200,cookies=all,rev=1)=>{
        const res=await app.inject({method:payload?'POST':'GET',url:'/v1/'+path,payload,cookies,headers:{'x-session-revision':String(rev)}})
        assert.equal(res.statusCode,status,path+' '+res.body.slice(0,140))
        return res.json()
      }
      const brief='chat/meeting-minutes',archives='meetings/archive'
      const raw='\n许宁：我会核对库存。\n'
      const form={text:raw,confirmed:true,day:'2026-12-26'}
      assert.deepEqual(await call(brief),{codex:true,archive:true})
      assert.equal((await call(brief,undefined,200,solo)).codex,false)
      await call(brief,form,403,solo)
      await call(brief,{...form,confirmed:false},422)
      await call(brief,{...form,text:'口令 DEMO'},422)
      await call(brief,{...form,text:'甲'.repeat(30001)},422)
      await call(brief,{...form,text:'甲\n'.repeat(14500)},422)
      await assert.rejects(readFile(output),{code:'ENOENT'})
      const res=await call(brief,form)
      assert.equal(res.items[0].owner,'许宁')
      assert.deepEqual(res.items[0].refs,[2])
      const sent=await readFile(output,'utf8')
      assert.ok(sent.includes('许宁')&&!sent.includes('DEMO')&&!sent.includes(paired.value))
      await call(brief,{...form,text:'\n文本没有姓名'},422)
      const record={op:'save',id:randomUUID(),confirmed:true,title:'库存核对',content:'第 2 行　许宁核对库存。',day:form.day}
      await call(archives,{...record,confirmed:false},422)
      await call(archives,{...record,content:'入会密码 demo'},422)
      assert.deepEqual(await Promise.all([call(archives,record),call(archives,record)]),[{saved:true},{saved:true}])
      const single=archives+'/'+record.id
      assert.equal((await call(archives)).records.length,1)
      assert.equal((await call(single)).content,record.content)
      await call(archives,{...record,content:'改动'},409)
      const other=(await app.inject('/v1/session')).cookies[0],foreign={[other.name]:other.value}
      await call(single,undefined,404,foreign)
      const drop={op:'remove',confirmed:true,id:record.id}
      await call(archives,drop,404,foreign)
      const role=await call('demo/actor',{actor:'buyer'})
      await call(archives,undefined,409)
      assert.equal((await call(archives,undefined,200,all,role.rev)).records.length,0)
      await call(single,undefined,404,all,role.rev)
      const back=await call('demo/actor',{actor:'director'},200,all,role.rev)
      assert.equal((await call(single,undefined,200,all,back.rev)).content,record.content)
      await call(archives,drop,200,all,back.rev)
      await call(single,undefined,404,all,back.rev)
    }finally{await app.close()}
  }finally{await db.stop()}
})
