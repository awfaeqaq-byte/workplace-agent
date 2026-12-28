import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempDisposable,readFile,writeFile,stat} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {spawn} from 'node:child_process'
import {randomUUID,randomBytes} from 'node:crypto'
import {readSealed} from '../server/team/archive.ts'
import {validateSnapshot} from '../server/team/snapshot.ts'
import {codeHash} from '../server/team/session.ts'
import {initSchema} from '../server/store.ts'

const cli='scripts/team-backup.mjs'
const secret=randomBytes(24).toString('hex')
async function tool(args:string[],pass=secret,ok=true){
  const child=spawn(process.execPath,args,{stdio:['pipe','pipe','pipe'],windowsHide:true})
  let out='',errors=''
  child.stdout.on('data',b=>{out+=b})
  child.stderr.on('data',b=>{errors+=b})
  child.stdin.on('error',()=>{})
  child.stdin.end(pass+'\n')
  const code=await new Promise<number|null>((resolve,reject)=>{child.once('exit',resolve);child.once('error',reject)})
  assert.ok(!(out+errors).includes(pass)&&!/NR-[A-F0-9]{5}/.test(out+errors),'口令与恢复码不得进入日志')
  if(ok&&code!==0)assert.fail('团队备份测试进程失败 '+errors.slice(0,350))
  assert.equal(code===0,ok)
  return {out,errors}
}

// Import the real CLI in a fresh process. The recovery code crosses no process
// boundary and is consumed in memory via the production login endpoint.
const restore=String.raw`
  import assert from 'node:assert/strict'
  import {runTeamBackup} from './scripts/team-backup.mjs'
  const [archive,destination]=process.argv.slice(1)
  const chunks=[]
  for await (const c of process.stdin)chunks.push(c)
  let issued
  const message=await runTeamBackup(['restore','--in',archive,'--data',destination],{
    password:async()=>Buffer.from(Buffer.concat(chunks).toString('utf8').trim()),
    deliver:async codes=>{issued=codes}
  })
  assert.equal(issued.length,1)
  const {openCluster,localRoot}=await import('./server/postgres.ts')
  assert.equal(localRoot,destination)
  const {createApi}=await import('./server/api.ts')
  const db=await openCluster()
  const app=await createApi(db.pool,0)
  try{
    const query=async sql=>(await db.pool.query(sql)).rows
    assert.equal((await query('SELECT id FROM sessions')).length,1)
    assert.equal((await query('SELECT id FROM team_devices WHERE token_hash IS NOT NULL')).length,0)
    assert.equal((await query('SELECT * FROM team_invites')).length,0)
    assert.equal((await query('SELECT * FROM bridge_keys')).length,0)
    assert.deepEqual(await query('SELECT status,next_at,report FROM bridge_out'),[{status:'unknown',next_at:null,report:{title:'核对清单'}}])
    assert.equal((await query('SELECT status FROM live_handoffs'))[0].status,'answered')
    assert.equal((await query('SELECT data FROM work_files'))[0].data.toString('utf8'),'合成工作文件')
    assert.deepEqual(await query('SELECT digest,receipt FROM work_form_receipts ORDER BY digest'),[
      {digest:'confirmed-form',receipt:'ok-123'},{digest:'unconfirmed-form',receipt:null}
    ])
    assert.equal((await query('SELECT body FROM flows'))[0].body.settings.recall,false)
    const {body,ready_at}= (await query('SELECT body,ready_at FROM live_jobs'))[0]
    assert.equal(body.status,'paused')
    assert.equal(ready_at,null)
    assert.equal(body.approved,undefined)
    assert.equal(body.goal,'跟进合同变更')
    assert.equal((await query('SELECT body FROM studio_skills'))[0].body.enabled,false)
    assert.equal((await query('SELECT id FROM studio_runs')).length,0)
    const session=await app.inject({url:'/v1/session'})
    const demo=Object.fromEntries(session.cookies.map(c=>[c.name,c.value]))
    const request={method:'POST',url:'/v1/team',cookies:demo,headers:{'x-session-revision':'1'},payload:{op:'join',code:issued[0].code,label:'恢复验收'}}
    const r=await app.inject(request)
    assert.equal(r.statusCode,200)
    const cookies=Object.fromEntries(r.cookies.map(c=>[c.name,c.value]))
    const owner=(await app.inject({url:'/v1/session',cookies})).json()
    assert.ok(owner.team.owner)
    const fence=await query('SELECT kind,request FROM studio_request_keys ORDER BY kind')
    assert.deepEqual(fence.map(r=>r.kind),['create','track'])
    assert.equal(fence[0].request,fence[1].request)
    const key=fence[0].request
    for(const payload of [
      {op:'create',key,input:{goal:'原委托',mode:'agent',model:'rules',source:{kind:'note',text:'样品,金额'}}},
      {op:'track',key,name:'test.csv',version:crypto.randomUUID(),skill:crypto.randomUUID(),skillRev:1,interval:60,confirmed:true}
    ]){
      const retry=await app.inject({method:'POST',url:payload.op==='create'?'/v1/studio':'/v1/studio/watch',
        cookies,headers:{'x-session-revision':String(owner.rev)},payload})
      assert.equal(retry.statusCode,409,retry.body)
      assert.match(retry.json().message,/已清理/)
    }
    assert.equal((await query('SELECT id FROM studio_runs')).length,0)
    assert.equal((await query('SELECT id FROM studio_watches')).length,0)
    const {WorkFiles}=await import('./server/agent/files.ts')
    const context=(await query('SELECT tenant,id AS device,actor,rev FROM team_devices WHERE ended_at IS NULL'))[0]
    const files=new WorkFiles(db.pool,context)
    const signal=new AbortController().signal
    const existing=await files.reserveForm(crypto.randomUUID(),'confirmed-form',signal)
    const unknown=await files.reserveForm(crypto.randomUUID(),'unconfirmed-form',signal)
    assert.ok(existing?.id&&existing.receipt==='ok-123')
    assert.ok(unknown?.id&&unknown.receipt===null)
    const live=(await app.inject({url:'/v1/live',cookies,headers:{'x-session-revision':String(owner.rev)}})).json()
    assert.equal(live.jobs[0].goal,'跟进合同变更')
    assert.equal((await app.inject(request)).statusCode,401)
    console.log('verified')
  }finally{await app.close();await db.stop()}
`

test('密封备份 · 隔离数据库真实停机、篡改检测、禁止覆盖、恢复和新管理设备登录',async()=>{
  await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-team-backup-'))
  const source=join(dir.path,'source'),destination=join(dir.path,'new'),archive=join(dir.path,'nexus.sealed')
  process.env.NEXUS_DATA_DIR=source
  delete process.env.NEXUS_PUBLIC_ORIGIN
  delete process.env.NEXUS_BRIDGE_CONFIG
  const {openCluster,localRoot}=await import('../server/postgres.ts')
  const {createApi}=await import('../server/api.ts')
  const {initWorkFiles}=await import('../server/agent/files.ts')
  const {initStudio}=await import('../server/kernel/store.ts')
  assert.equal(localRoot,source)
  const db=await openCluster()
  assert.equal(db.reused,false)
  const {pool}=db
  await initSchema(pool)
  await initWorkFiles(pool)
  await initStudio(pool)
  const app=await createApi(pool,0)
  const tenant='team-'+randomUUID(),job=randomUUID(),device=randomUUID()
  try{
    await pool.query("INSERT INTO sessions(id,actor) VALUES($1,'team'),('demo','director')",[tenant])
    await pool.query("INSERT INTO team_spaces(tenant,name,owner_actor,recovery_hash) VALUES($1,'测试单位','boss',$2)",[tenant,codeHash('old-recovery')])
    await pool.query("INSERT INTO team_devices(id,tenant,actor,label,token_hash,secure) VALUES($1,$2,'boss','测试设备','device-hash',false)",[device,tenant])
    await pool.query("INSERT INTO team_invites(id,tenant,actor,kind,issuer,code_hash) VALUES($1,$2,'lin','invite',$3,'old-code')",[randomUUID(),tenant,device])
    await pool.query("INSERT INTO flows(tenant,scope,body) VALUES ($1,'companion-boss',$2),('demo','companion-director',$3)",
      [tenant,{entries:[],ignored:[],settings:{recall:true,decisions:false,collect:true,quiet:true,from:'20:00',to:'09:00'}},{marker:'demo-only'}])
    await pool.query("INSERT INTO live_jobs(id,tenant,scope,body) VALUES($1,$2,'live-boss',$3)",
      [job,tenant,{id:job,goal:'跟进合同变更',rev:4,status:'active',approved:'v1',runs:[],everyMinutes:60}])
    await pool.query("INSERT INTO live_handoffs(id,tenant,job,source_rev,sender,recipient,question,excerpt,reply,status,expires) VALUES($1,$2,$3,4,'boss','lin','核对','摘要','答复','answered',now()+interval '1 day')",[randomUUID(),tenant,job])
    await pool.query("INSERT INTO bridge_keys(id,tenant,scope,job,target,token,expires) VALUES($1,$2,'live-boss',$3,'test','old-bearer',now()+interval '1 day')",[randomUUID(),tenant,job])
    await pool.query("INSERT INTO bridge_out(id,tenant,scope,job,source_rev,kind,target,message,digest,endpoint,status,report) VALUES($1,$2,'live-boss',$3,4,'task','test','待核对','sample','disabled','pending',$4)",[randomUUID(),tenant,job,{title:'核对清单'}])
    await pool.query("INSERT INTO work_files(tenant,scope,key,name,data,version) VALUES($1,'computer-boss','notes.txt','notes.txt',$2,$3)",[tenant,Buffer.from('合成工作文件'),randomUUID()])
    await pool.query("INSERT INTO work_form_receipts(tenant,scope,id,digest,receipt) VALUES($1,'computer-boss',$2,'confirmed-form','ok-123'),($1,'computer-boss',$3,'unconfirmed-form',NULL)",[tenant,randomUUID(),randomUUID()])
    await pool.query("INSERT INTO studio_skills(id,tenant,scope,body) VALUES($1,$2,'studio-boss',$3)",[randomUUID(),tenant,{enabled:true,rev:1,title:'设备核验'}])
    const operation=randomUUID()
    await pool.query("INSERT INTO studio_runs(id,tenant,scope,key,digest,identity,body) VALUES($1,$2,'studio-boss',$3,'x',$4,$5)",[randomUUID(),tenant,operation,{device},{goal:'private-run'}])
    await pool.query(`INSERT INTO studio_request_keys(tenant,scope,kind,request)
      VALUES($1,'studio-boss','create',$2),($1,'studio-boss','track',$2),('demo','studio-director','create',$3)`,[tenant,operation,randomUUID()])
    await tool([cli,'backup','--data',source,'--out',archive,'--password-stdin'],secret,false)
  }finally{await app.close();await db.stop()}
  await writeFile(join(source,'.env'),'sensitive-file')
  await tool([cli,'backup','--data',source,'--out',archive,'--password-stdin'])
  const data=await readFile(archive)
  if(process.platform!=='win32')assert.equal((await stat(archive)).mode&0o777,0o600)
  assert.ok(!data.includes('跟进合同变更'))
  const restoredData=JSON.stringify(await readSealed(archive,Buffer.from(secret)))
  const legacy=JSON.parse(restoredData)
  const fences=legacy.data.studio_request_keys
  assert.equal(fences?.length,2,'应保留团队旧请求编号，不能混入个人记录')
  assert.ok(fences.every((row:object)=>Object.keys(row).sort().join(',')==='kind,request,scope,tenant'))
  for(const bad of [{scope:'studio-guest'},{kind:'approve'},{request:'invalid'},{token:'private'}]){
    const candidate=JSON.parse(restoredData)
    Object.assign(candidate.data.studio_request_keys[0],bad)
    assert.throws(()=>validateSnapshot(candidate),/不完整/)
  }
  delete legacy.data.studio_request_keys
  delete legacy.data.bridge_out[0].report
  delete legacy.data.work_form_receipts
  const migrated=validateSnapshot(legacy)
  assert.equal(migrated.data.bridge_out[0].report,null)
  assert.deepEqual(migrated.data.work_form_receipts,[])
  assert.deepEqual(migrated.data.studio_request_keys,[])
  legacy.data.bridge_out[0].unrecognized=true
  assert.throws(()=>validateSnapshot(legacy),/不完整/)
  assert.ok(restoredData.includes('跟进合同变更'))
  for(const banned of ['sensitive-file','device-hash',device,'old-code',codeHash('old-recovery'),'old-bearer','demo-only','private-run'])assert.ok(!restoredData.includes(banned))
  await tool([cli,'verify','--in',archive,'--password-stdin'])
  await tool([cli,'verify','--in',archive,'--password-stdin'],randomBytes(16).toString('hex'),false)
  const bad=join(dir.path,'tampered')
  data[data.length-23]^=32
  await writeFile(bad,data)
  await tool([cli,'verify','--in',bad,'--password-stdin'],secret,false)
  const run=['--input-type=module','-e',restore,archive,destination]
  const output=await tool(run)
  assert.match(output.out,/verified/)
  const refused=await tool(run,secret,false)
  assert.match(refused.errors,/恢复目录已存在/)
})
