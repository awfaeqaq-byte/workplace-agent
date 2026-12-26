import test from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {mkdtemp,mkdir,writeFile,rm,readFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {setTimeout as delay} from 'node:timers/promises'
import {codeRevision,edition,withLaunchLock} from '../scripts/codex-startup.mjs'

test('工作台启动 · 独立预览和原项目的端口、前端及数据目录不重叠',()=>{
  const main=edition(false)
  assert.equal(main.port,4322)
  assert.equal(main.ui,'.local/codex-dist')
  assert.equal(main.profile,'.local/codex-profile')
  const preview=edition(true)
  assert.equal(preview.port,4332)
  for(const key of ['port','ui','profile'] as const)assert.notEqual(preview[key],main[key])
  const third=edition(true,'33048')
  assert.equal(third.port,33048)
  assert.notEqual(preview.profile,third.profile)
  assert.notEqual(preview.ui,third.ui)
  for(const chosen of ['-2','4321','4322','999999','234.5','abc','0','33','1234/../dev'])
    assert.throws(()=>edition(true,chosen),/端口/)
  assert.deepEqual(edition(false,'4444'),main)
})
test('工作台启动 · 只有服务和应用代码会改变版本，不读取工作目录内容',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'codex-build-test-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  await Promise.all(['src','server','shared','public','scripts','.local'].map(v=>mkdir(join(dir,v))))
  await mkdir(join(dir,'docs/examples'),{recursive:true})
  await writeFile(join(dir,'docs/examples/equipment-inspection.csv'),'机台,日期')
  for(const f of ['src/main.tsx','shared/a.ts','index.html','package.json','package-lock.json','vite.config.ts'])
    await writeFile(join(dir,f),'original')
  const first=await codeRevision(dir)
  assert.match(first,/^[0-9a-f]{64}$/)
  await writeFile(join(dir,'.local','report.md'),'synthetic private note')
  await writeFile(join(dir,'src','.env'),'synthetic')
  assert.equal(await codeRevision(dir),first)
  for(const f of ['src/main.tsx','server/api.ts','shared/a.ts','public/nexus.svg','scripts/codex-chat.mjs']){
    const last=await codeRevision(dir)
    await writeFile(join(dir,f),'changed')
    assert.notEqual(await codeRevision(dir),last)
  }
})
test('工作台启动 · 两个窗口按顺序检查，失败或上次进程已退出可以重开',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'codex-lock-test-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  let running=0,peak=0,count=0
  const run=()=>withLaunchLock(dir,async()=>{
    running++
    count++
    peak=Math.max(running,peak)
    await delay(100)
    running--
  })
  await Promise.all([run(),run(),run()])
  assert.equal(count,3)
  assert.equal(peak,1)
  await assert.rejects(withLaunchLock(dir,async()=>{throw Error('fixture')}),/fixture/)
  const file=join(dir,'codex-launch.lock')
  await assert.rejects(readFile(file),'unexpected lock file')
  await writeFile(file,'99999999')
  await run()
  await assert.rejects(readFile(file),'unexpected lock file')
})
