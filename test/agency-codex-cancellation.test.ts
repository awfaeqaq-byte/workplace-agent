import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {existsSync} from 'node:fs'
import {mkdtempDisposable,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {setTimeout as wait} from 'node:timers/promises'
import type {Context} from '../server/store.ts'

// The login probe cannot finish until the cancellation transaction commits.
// Only the mock CLI ever runs. It records whether execution started, not the prompt.
const cli='#!'+process.execPath+'\n'+String.raw`
const fs=require('node:fs')
if(process.argv[2]==='login'&&process.argv[3]==='status'){
  fs.writeFileSync(__dirname+'/checking','')
  const timer=setInterval(()=>{
    if(!fs.existsSync(__dirname+'/release'))return
    clearInterval(timer)
    fs.writeFileSync(__dirname+'/checked','')
  },10)
}else{
  fs.writeFileSync(__dirname+'/unexpected-exec','')
  process.exit(2)
}
`

test('委托 · 登录检查期间撤销，登录成功后也不得发送材料或消耗 Codex 额度',{skip:process.platform==='win32'},async t=>{
  await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-agency-cancel-'))
  const path=(name:string)=>join(dir.path,name)
  await writeFile(path('mock.cjs'),cli,{mode:0o700})
  const prior=process.env
  t.after(()=>{process.env=prior})
  process.env={PATH:prior.PATH,HOME:dir.path,CODEX_HOME:dir.path,TMPDIR:dir.path,
    NEXUS_DATA_DIR:dir.path,NEXUS_CODEX_CHAT:'1',NEXUS_CODEX_BIN:path('mock.cjs'),
    NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LIVE_MODEL:'0'}
  const {openCluster,localRoot}=await import('../server/postgres.ts')
  assert.equal(localRoot,dir.path)
  const {initSchema}=await import('../server/store.ts')
  const {initTeams}=await import('../server/team/session.ts')
  const {initLiveStore,applyLive,claimLive,finishLive,readLive}=await import('../server/live/store.ts')
  const {initHandoffs}=await import('../server/live/handoff.ts')
  const {initAgencyLive}=await import('../server/agency/live/storage.ts')
  const {codexAgencyModel}=await import('../server/agency/live/codex.ts')
  const {command}=await import('../server/agency/live/commands.ts')
  const {advanceAgency}=await import('../server/agency/live/worker.ts')
  const db=await openCluster()
  const {pool}=db
  try{
    assert.equal(db.reused,false)
    for(const init of [initSchema,initTeams,initLiveStore,initHandoffs,initAgencyLive])await init(pool)
    const owner:Context={tenant:randomUUID(),actor:'director',rev:1}
    await pool.query('INSERT INTO sessions(id) VALUES($1)',[owner.tenant])
    const input={notes:'测试单已签收。',goal:'跟踪本批次收据',query:'',urls:[],everyMinutes:60}
    await applyLive(pool,owner,{op:'create',input})
    const claim=await claimLive(pool,30_000)
    assert.ok(claim)
    assert.ok(await finishLive(pool,claim,{result:{at:new Date().toISOString(),summary:'已查凭证',goal:input.goal,
      findings:[],next:[],trace:[],warnings:[],changes:[],metrics:[],evidence:[],reused:false}}))
    const [job]=(await readLive(pool,owner)).jobs
    const id=randomUUID()
    await command(pool,owner,{op:'start',id,job:job.id,revision:job.rev,profile:codexAgencyModel()!.profile,
      goal:'核对收据是否签收',dueAt:new Date(Date.now()+3600_000).toISOString(),updates:false,measure:false,confirmed:true},codexAgencyModel)
    const step=advanceAgency(pool,new AbortController().signal,codexAgencyModel)
    try{
      const end=Date.now()+6000
      while(!existsSync(path('checking'))&&Date.now()<end)await wait(10)
      assert.ok(existsSync(path('checking')),'必须先进入登录检查')
      await command(pool,owner,{op:'cancel',id,rev:1},codexAgencyModel)
    }finally{
      await writeFile(path('release'),'')
      await step
    }
    assert.ok(existsSync(path('checked')),'登录检查确实正常返回')
    assert.equal(existsSync(path('unexpected-exec')),false,'已撤销的委托不应再执行 codex exec')
  }finally{await db.stop()}
})
