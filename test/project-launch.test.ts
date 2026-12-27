import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {projectLaunch} from '../scripts/project.mjs'

test('本机项目入口 · 启动、开发和工作台按本目录选择连接同一个 Codex 工作区',async()=>{
  const pkg=JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8'))
  for(const mode of ['start','dev','workbench','status','stop']){
    assert.equal(pkg.scripts[mode],'node scripts/project.mjs '+mode)
  }
  const {entry,args,port}=projectLaunch('start',[],{},'4333')
  assert.equal(entry,'codex')
  assert.equal(port,4333)
  assert.deepEqual(args,['--preview'])
  for(const mode of ['dev','workbench','mac']){
    assert.deepEqual(projectLaunch(mode,[],{},'4333'),projectLaunch('start',[],{},'4333'))
    assert.ok(projectLaunch(mode,['--no-open'],{},'4333').args.includes('--no-open'))
  }
  assert.match(await readFile(new URL('../启动主动管家.command',import.meta.url),'utf8'),/node scripts\/project\.mjs mac/)
  for(const mode of ['status','stop']){
    const plan=projectLaunch(mode,[],{},'4333')
    assert.equal(plan.entry,'local')
    assert.equal(plan.profile,'.local/codex-preview-4333-profile')
    assert.deepEqual(plan.args,['--'+mode])
  }
})

test('本机项目入口 · 未配置、显式服务端和团队模式保留原行为',()=>{
  assert.equal(projectLaunch('start',[],{}).entry,'server')
  assert.deepEqual(projectLaunch('dev',[],{}).args,['--dev'])
  assert.deepEqual(projectLaunch('workbench',[],{}).args,['--today','--no-open'])
  assert.deepEqual(projectLaunch('mac',[],{}).args,['--today'])
  assert.equal(projectLaunch('stop',[],{}).profile,undefined)
  for(const key of ['NEXUS_DATA_DIR','NEXUS_UI_DIR','NEXUS_PORT','NEXUS_WORKER_ID','NEXUS_PUBLIC_PROXY','NEXUS_PUBLIC_ORIGIN','CI','NEXUS_CODEX_CHAT']){
    assert.equal(projectLaunch('start',[],{[key]:'1'},'4333').entry,'server',key)
    assert.equal(projectLaunch('stop',[],{[key]:'1'},'4333').profile,undefined,key)
  }
  assert.throws(()=>projectLaunch('start',[],{},'../invalid'))
  assert.throws(()=>projectLaunch('start',[],{},'4321'))
})
