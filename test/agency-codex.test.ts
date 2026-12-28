import test from 'node:test'
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {mkdtempDisposable,readFile,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'

const cli='#!'+process.execPath+'\n'+String.raw`
const fs=require('node:fs')
if(process.argv[2]==='login')process.exit(0)
const input=fs.readFileSync(0,'utf8')
const role=input.includes('后台委托')?'agency':'chat'
fs.appendFileSync(__dirname+'/calls',role+'\n')
if(process.env.DEEPSEEK_API_KEY||process.env.OPENAI_API_KEY||
  process.argv.includes('--output-schema')||process.argv.includes('--image')||
  !process.argv.includes('read-only')||!process.argv.includes('disabled'))process.exit(3)
if(role==='agency'&&!input.includes('test_proposal'))process.exit(4)
if(input.includes('暂停')){
  fs.writeFileSync(__dirname+'/'+role,'')
  setTimeout(()=>process.exit(5),30000)
}else{
  const text=input.includes('坏格式')?'not-json':role==='chat'?'普通对话':'{"op":"read_source"}'
  console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text}}))
  console.log(JSON.stringify({type:'turn.completed'}))
}
`

test('委托 · 使用本机 Codex，前后台相互独立，保留 Harness 的原始提议与纠错机会',async t=>{
  await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-agency-codex-'))
  const bin=join(dir.path,'mock.cjs')
  await writeFile(bin,cli,{mode:0o700})
  const prior=process.env
  t.after(()=>{process.env=prior})
  process.env={HOME:dir.path,CODEX_HOME:dir.path,TMPDIR:dir.path,NEXUS_CODEX_CHAT:'1',NEXUS_CODEX_BIN:bin,
    OPENAI_API_KEY:'fixture-only',DEEPSEEK_API_KEY:'fixture-only'}
  const {codexAgencyModel}=await import('../server/agency/live/codex.ts')
  const {codexGenerate,codexStatus}=await import('../server/chat/codex.ts')
  const model=codexAgencyModel()
  assert.ok(model)
  assert.match(model.title,/Codex/)
  assert.equal(model.profile,codexAgencyModel()?.profile)
  const input=(content:string)=>[{role:'user' as const,content}]
  const signal=new AbortController().signal
  const ask=(text:string,stop=signal)=>model(input('后台委托 '+text),stop,{type:'object',title:'test_proposal'})
  const foreground=(text:string,stop=signal)=>codexGenerate(input(text),{signal:stop})
  const calls=join(dir.path,'calls')
  for(const key of ['NEXUS_PUBLIC_ORIGIN','NEXUS_PUBLIC_PROXY','NEXUS_WORKER_ID']){
    process.env[key]='1'
    assert.equal(codexAgencyModel(),undefined)
    await assert.rejects(ask('禁用'))
    delete process.env[key]
  }
  delete process.env.NEXUS_CODEX_CHAT
  assert.equal(codexAgencyModel(),undefined)
  await assert.rejects(ask('关闭后停用旧模型'))
  process.env.NEXUS_CODEX_CHAT='1'
  await assert.rejects(ask('取消',AbortSignal.abort()),{name:'AbortError'})
  await assert.rejects(ask('密码=fixture'))
  await assert.rejects(ask('甲'.repeat(50000)))
  for(const key of ['CODEX_HOME','NEXUS_CODEX_BIN']){
    const old=process.env[key]!
    process.env[key]=join(dir.path,'other')
    const other=codexAgencyModel()
    assert.ok(other)
    assert.notEqual(other.profile,model.profile,'切换 '+key+' 必须重新确认模型授权')
    assert.equal(other.title.includes(dir.path),false)
    assert.equal(other.profile.includes(dir.path),false)
    await assert.rejects(ask('旧委托'),/授权|变更/)
    process.env[key]=old
    assert.equal(codexAgencyModel()?.profile,model.profile)
  }
  assert.equal(existsSync(calls),false)
  for(const lane of ['agency','chat']){
    const controller=new AbortController()
    const held=lane==='agency'?ask:foreground
    const aborted=assert.rejects(held('暂停',controller.signal),{name:'AbortError'})
    try{
      const started=join(dir.path,lane)
      for(let i=0;i<200&&!existsSync(started);i++)await wait(20)
      assert.ok(existsSync(started))
      if(lane==='agency'){
        assert.notEqual(codexStatus().state,'generating')
        assert.equal(await foreground('前台'),'普通对话')
      }else{
        assert.equal(await ask('核查'),'{"op":"read_source"}')
        assert.equal(codexStatus().state,'generating')
        await assert.rejects(foreground('重复'),/另一条请求/)
      }
    }finally{
      controller.abort()
      await aborted
    }
  }
  assert.equal(await ask('坏格式'),'not-json')
  assert.equal(await readFile(calls,'utf8'),'agency\nchat\nchat\nagency\nagency\n')
})
