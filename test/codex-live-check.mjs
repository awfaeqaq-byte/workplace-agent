// Start all four real UI journeys against one disposable, model-free service.
// Each journey uses a separate browser profile. No existing user server,
// credentials, external fetch or microphone are required.
import {mkdir,mkdtempDisposable,access} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {channel} from 'node:diagnostics_channel'
import assert from 'node:assert/strict'

await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-flows-'))
const build=process.env.NEXUS_UI_DIR??'dist'
await access(join(build,'index.html'))
await mkdir('.local/agency-check',{recursive:true})
for(const key of Object.keys(process.env))if(key.startsWith('NEXUS_'))delete process.env[key]
Object.assign(process.env,{NEXUS_DATA_DIR:dir.path,NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LIVE_MODEL:'0',NEXUS_UI_DIR:build})
const starts=[]
channel('child_process').subscribe(({process:p})=>{if(/llama-server|ollama|qwen/i.test(p?.spawnfile||''))starts.push('model')})
const {openCluster}=await import('../server/postgres.ts')
const {initSchema}=await import('../server/store.ts')
const {createApi}=await import('../server/api.ts')
const db=await openCluster()
let app
let failures=0
try{
  await initSchema(db.pool)
  app=await createApi(db.pool,0)
  const site=await app.listen({host:'127.0.0.1',port:0})
  process.env.NEXUS_PORT=new URL(site).port
  assert.notEqual(process.env.NEXUS_PORT,'4321')
  for(const id of ['live-workbench','live-agency','live-meeting','live-feed']){
    try{
      await import('./'+id+'.mjs')
      console.log('PASS',id)
    }catch(e){
      console.error('FAIL',id,e)
      failures++
    }
  }
  assert.deepEqual(starts,[])
  assert.equal(failures,0)
}finally{
  await app?.close()
  await db.stop()
}
