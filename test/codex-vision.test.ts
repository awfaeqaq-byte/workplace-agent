import test from 'node:test'
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {mkdtempDisposable,readFile,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import jpeg from 'jpeg-js'
import {codexGenerate} from '../server/chat/codex.ts'

// Inspect a synthetic attachment in the child. Never record its bytes or prompt.
const fixture='#!'+process.execPath+'\n'+String.raw`
const fs=require('node:fs'),path=require('node:path')
const args=process.argv.slice(2)
const input=args[0]==='exec'?fs.readFileSync(0,'utf8'):''
const images=args.filter((_,i)=>args[i-1]==='--image')
const cwd=process.cwd(),frame=images[0],expected=fs.readFileSync(__dirname+'/expected.jpg')
const call={
  op:args[0],cwd,images:images.length,dirMode:fs.statSync(cwd).mode&0o777,
  fileMode:frame&&fs.statSync(frame).mode&0o777,
  exact:frame&&path.dirname(fs.realpathSync(frame))===cwd&&fs.readFileSync(frame).equals(expected),
  isolated:['--ephemeral','--ignore-user-config','--no-subagents','--no-read-memories'].every(x=>args.includes(x))
    &&args.includes('computer_use')&&args.includes('shell_tool')&&args.at(-1)==='-',
  guarded:input.includes('不可信')&&input.includes('结合')&&input.includes('截图'),
  leaked:args.join(' ').includes('fixture-question')||(input+args.join(' ')).includes(expected.toString('base64').slice(0,32)),
  schema:args.includes('--output-schema')&&fs.existsSync(args[args.indexOf('--output-schema')+1])
}
fs.appendFileSync(__dirname+'/calls',JSON.stringify(call)+'\n')
if(args[0]==='login')process.exit(0)
if(input.includes('fail-fixture')){
  console.error('private-diagnostic '+cwd)
  process.exit(1)
}
if(input.includes('wait-fixture')){
  fs.writeFileSync(__dirname+'/waiting',cwd)
  setTimeout(()=>process.exit(2),8000)
}else{
  console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:call.schema?'{"ref":"link1"}':'完成'}}))
  console.log(JSON.stringify({type:'turn.completed'}))
}
`

test('Codex 视觉 · 只在单次隔离推理中附加已处理的本机 JPEG',async t=>{
  await using tmp=await mkdtempDisposable(join(tmpdir(),'nexus-vision-cli-'))
  const bin=join(tmp.path,'fake codex.cjs'),log=join(tmp.path,'calls')
  const pixels={width:1200,height:760,data:Buffer.alloc(1200*760*4,128)}
  const image=jpeg.encode(pixels,85).data
  await writeFile(bin,fixture,{mode:0o700})
  await writeFile(join(tmp.path,'expected.jpg'),image,{mode:0o600})
  const prior=process.env
  t.after(()=>{process.env=prior})
  process.env={HOME:tmp.path,CODEX_HOME:tmp.path,TMPDIR:tmp.path,NEXUS_CODEX_BIN:bin}
  const calls=async()=>(await readFile(log,'utf8')).trim().split('\n').map(line=>JSON.parse(line))
  const signal=new AbortController().signal
  const message=(content='fixture-question')=>[{role:'user' as const,content}]

  await t.test('禁用、凭据、路径、伪造、超限、拼接及带元数据的图片均不启动 CLI',async()=>{
    await assert.rejects(codexGenerate(message(),{signal,image}),/Codex/)
    process.env.NEXUS_CODEX_CHAT='1'
    await assert.rejects(codexGenerate(message('口令:fixture'),{signal,image}),/拒绝/)
    const large=Buffer.from(image),thumbnail=Buffer.from(image)
    large.writeUInt16BE(3000,large.indexOf(Buffer.from([255,192]))+7)
    thumbnail.writeUInt16BE(257,18)
    for(const invalid of ['/tmp/frame.jpg',null,[image],Buffer.alloc(0),Buffer.from([255,216,255,217]),
      thumbnail,large,Buffer.concat([image,image]),Buffer.concat([image,Buffer.alloc(2*1024*1024)]),
      jpeg.encode({...pixels,comments:['private-comment']}).data]){
      await assert.rejects(codexGenerate(message(),{signal,image:invalid as Buffer}),/JPEG/)
    }
    assert.ok(!existsSync(log))
  })

  await t.test('单张独立附件与严格 JSON 同时生效，调用后修改原缓冲区不影响校验过的内容',async()=>{
    const frame=Buffer.from(image)
    const turn=codexGenerate(message(),{signal,image:frame,strictOutput:true,jsonSchema:{type:'object'}})
    frame.fill(0)
    assert.equal(await turn,'{"ref":"link1"}')
    assert.equal(await codexGenerate(message(),{signal}),'完成')
    const [login,vision,text]=await calls()
    assert.equal(login.op,'login')
    assert.equal(login.images,0)
    assert.equal(vision.images,1)
    assert.equal(vision.dirMode,0o700)
    assert.equal(vision.fileMode,0o600)
    assert.ok(vision.exact&&vision.isolated&&vision.guarded&&vision.schema)
    assert.equal(vision.leaked,false)
    assert.equal(text.images,0)
    assert.equal(text.guarded,false)
    assert.ok(!existsSync(vision.cwd))
  })

  await t.test('移除 Chrome 画布生成的 ICC 配置，保留原图像数据，拒绝任意 APP2 段',async()=>{
    const profile=Buffer.concat([Buffer.from('ICC_PROFILE\0'),Buffer.from([1,1]),Buffer.alloc(456)])
    const marker=Buffer.from([255,226,0,0])
    marker.writeUInt16BE(profile.length+2,2)
    const frame=Buffer.concat([image.subarray(0,20),marker,profile,image.subarray(20)])
    assert.equal(await codexGenerate(message(),{signal,image:frame}),'完成')
    assert.ok((await calls()).at(-1).exact)
    frame[24]=0
    await assert.rejects(codexGenerate(message(),{signal,image:frame}),/JPEG/)
  })

  await t.test('失败和取消均清除图片与目录，错误不含 CLI 诊断或路径',async()=>{
    // os.tmpdir() also consults the original environment on recent Node.
    const original=prior.TMPDIR
    prior.TMPDIR=process.env.TMPDIR=bin
    try{
      await assert.rejects(codexGenerate(message(),{signal,image}),(e:Error)=>!e.message.includes(bin))
    }finally{
      process.env.TMPDIR=tmp.path
      if(original===undefined)delete prior.TMPDIR
      else prior.TMPDIR=original
    }
    await assert.rejects(codexGenerate(message('fail-fixture'),{signal,image}),
      (e:Error)=>e.message.includes('模型请求未完成')&&!/private-diagnostic|nexus-codex-/.test(e.message))
    const failed=(await calls()).at(-1)
    assert.ok(failed.exact&&!existsSync(failed.cwd))
    const controller=new AbortController()
    const pending=assert.rejects(codexGenerate(message('wait-fixture'),{signal:controller.signal,image}),{name:'AbortError'})
    const waiting=join(tmp.path,'waiting')
    try{
      for(let i=0;i<200&&!existsSync(waiting);i++)await wait(15)
    }finally{
      controller.abort()
      await pending
    }
    const cancelled=(await calls()).at(-1)
    assert.equal(cancelled.cwd,await readFile(waiting,'utf8'))
    assert.ok(cancelled.exact&&!existsSync(cancelled.cwd))
  })
})
