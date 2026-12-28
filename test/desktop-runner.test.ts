import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {existsSync} from 'node:fs'
import {link,mkdir,mkdtemp,readFile,rm,stat,symlink,writeFile} from 'node:fs/promises'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {setTimeout as wait} from 'node:timers/promises'
import {runLocalCommand,runnerAvailable} from '../server/desktop/runner.ts'

const mac=process.platform==='darwin'
const onMac={skip:!mac}
async function workspace(t:TestContext){
  const root=await mkdtemp(join(process.cwd(),'.runner-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const directory=join(root,'工作 "目录"')
  await mkdir(directory)
  const run=async(command:string,timeoutMs=5000)=>{
    let output=''
    const result=await runLocalCommand(directory,command,new AbortController().signal,s=>{output+=s},timeoutMs)
    return {...result,output}
  }
  return {root,directory,run}
}

test('本机终端 · 只有可运行系统沙箱时才提供执行能力',async t=>{
  if(mac){
    assert.equal(await runnerAvailable(),true)
    return
  }
  assert.equal(await runnerAvailable(),false)
  const {directory}=await workspace(t)
  await assert.rejects(runLocalCommand(directory,'echo unsafe > leaked',new AbortController().signal,()=>{}))
  assert.equal(existsSync(join(directory,'leaked')),false)
})

test('本机终端 · 真实执行 shell 管道、Python、Node 并保留文件和退出状态',onMac,async t=>{
  const {directory,run}=await workspace(t)
  const first=await run(`set -e
    printf 'ok' | tr a-z A-Z > input.txt
    python3 - <<'PY'
from pathlib import Path
Path("result.txt").write_text(Path("input.txt").read_text()+"你好")
PY
    echo 'console.log(require("node:fs").readFileSync("result.txt","utf8"))' > read.js
    node read.js
  `)
  assert.deepEqual(first,{code:0,reason:'exited',output:'OK你好\n'})
  assert.equal(await readFile(join(directory,'result.txt'),'utf8'),'OK你好')
  assert.deepEqual(await run('cat result.txt >&2; exit 7'),{code:7,reason:'exited',output:'OK你好'})
})

test('本机终端 · 不继承服务密钥，HOME 和临时目录均指向当前工作区',onMac,async t=>{
  const {directory,run}=await workspace(t)
  const key='NEXUS_RUNNER_TEST_'+process.pid
  process.env[key]='sentinel'
  t.after(()=>{delete process.env[key]})
  assert.deepEqual(await run(`printf '%s\\n' "$HOME" "$TMPDIR" "$PWD" "$${key}"`),
    {code:0,reason:'exited',output:directory+'\n'+directory+'\n'+directory+'\n\n'})
  const node=await run(`node -e 'const os=require("node:os"); console.log(os.homedir(),os.tmpdir())'`)
  assert.equal(node.code,0)
  assert.equal(node.output,directory+' '+directory+'\n')
})

test('本机终端 · 不读写上级目录或通过符号链接访问外部文件',onMac,async t=>{
  const {root,directory,run}=await workspace(t)
  const outside=join(root,'outside')
  await writeFile(outside,'test-only-secret')
  await symlink(outside,join(directory,'link'))
  for(const cmd of ['cat ../outside','cat link','echo bad > link','echo bad > ../new',
    'ln ../outside hardlink','ln -s ../outside second-link','node -e \'require("fs").readFileSync("../outside")\'']){
    const result=await run(cmd)
    assert.equal(result.reason,'exited')
    assert.notEqual(result.code,0,cmd)
    assert.doesNotMatch(result.output,/test-only-secret/)
  }
  assert.equal(await readFile(outside,'utf8'),'test-only-secret')
  assert.equal(existsSync(join(root,'new')),false)
  assert.equal(existsSync(join(directory,'hardlink')),false)
  await link(outside,join(directory,'preexisting'))
  await assert.rejects(run('cat preexisting'))
})

test('本机终端 · 禁止网络监听和向外部进程发信号',onMac,async t=>{
  const {run}=await workspace(t)
  for(const method of ['bind','connect']){
    const network=await run(`python3 -c 'import socket; socket.socket().${method}(("127.0.0.1",0))'`)
    assert.notEqual(network.code,0)
    assert.match(network.output,/Operation not permitted|Permission denied/)
  }
  const signal=await run('kill -0 '+process.pid)
  assert.notEqual(signal.code,0)
  assert.match(signal.output,/Operation not permitted|Permission denied/)
  for(const operation of ['os.setsid()','os.setpgid(0,0)','os.posix_spawn("/bin/echo",["echo"],{})']){
    const result=await run(`python3 -c 'import os; ${operation}'; status=$?; exit "$status"`)
    assert.notEqual(result.code,0)
    assert.match(result.output,/Operation not permitted|Permission denied/)
  }
})

test('本机终端 · 拒绝非专属目录、符号链接、无效输入和不存在的工作区',onMac,async t=>{
  const {root,directory,run}=await workspace(t)
  const alias=join(root,'alias')
  await symlink(directory,alias)
  for(const path of ['/',homedir(),'.',alias,join(root,'absent')]){
    await assert.rejects(runLocalCommand(path,'true',new AbortController().signal,()=>{}))
  }
  await assert.rejects(run(' '))
  await assert.rejects(run('echo bad\0command'))
  await assert.rejects(run('true',-1))
})

test('本机终端 · 任务不能改变工作区根权限或替换系统沙箱规则',onMac,async t=>{
  const {directory,run}=await workspace(t)
  await writeFile(join(directory,'dyld-support.sb'),'invalid-profile')
  const before=(await stat(directory)).mode
  assert.deepEqual(await run('printf ok'),{code:0,reason:'exited',output:'ok'})
  assert.notEqual((await run('chmod 711 .')).code,0)
  assert.equal((await stat(directory)).mode,before)
})

test('本机终端 · 启动前取消不会创建文件，运行时取消和超时会终止子进程',onMac,async t=>{
  const {directory,run}=await workspace(t)
  const marker=join(directory,'leaked')
  const early=await runLocalCommand(directory,'touch leaked',AbortSignal.abort(),()=>{})
  assert.deepEqual(early,{code:null,reason:'stopped'})
  const controller=new AbortController()
  const command='(sleep 0.5; touch leaked) & echo ready; wait'
  const stopped=await runLocalCommand(directory,command,controller.signal,s=>{if(s.includes('ready'))controller.abort()},3000)
  assert.deepEqual(stopped,{code:null,reason:'stopped'})
  assert.equal((await run(command,150)).reason,'timeout')
  assert.equal((await run('(sleep 0.5; touch leaked) >/dev/null 2>&1 & exit 0')).code,0)
  await wait(600)
  assert.equal(existsSync(marker),false)
})

test('本机终端 · 服务异常退出后，旧命令及已关闭输出的后台子进程都不能改动新任务的文件',onMac,async t=>{
  const {directory,run}=await workspace(t)
  // Kill only this throwaway owner's dedicated group, after both writers start.
  // Neither delayed writer depends on a broken stdout pipe to stop.
  const worker=`
    import {runLocalCommand} from ${JSON.stringify(new URL('../server/desktop/runner.ts',import.meta.url).href)}
    const command='(sleep 0.6; printf child >> handoff) >/dev/null 2>&1 & echo ready; sleep 0.6; printf old >> handoff; wait'
    await runLocalCommand(process.argv[1],command,new AbortController().signal,
      text=>{if(text.includes('ready'))process.kill(-process.pid,'SIGKILL')},3000)
  `
  const owner=spawn(process.execPath,['--input-type=module','-e',worker,directory],{
    detached:true,stdio:['ignore','ignore','inherit'],env:{},timeout:6000,
  })
  assert.deepEqual(await once(owner,'close'),[null,'SIGKILL'])
  assert.equal((await run('printf new > handoff')).code,0)
  await wait(800)
  assert.equal(await readFile(join(directory,'handoff'),'utf8'),'new')
})

test('本机终端 · 合并输出限制为 64 KiB，保留完整 UTF-8 字符',onMac,async t=>{
  const {run}=await workspace(t)
  const exact=await run(`python3 -c 'import sys; sys.stdout.write("A"*65536)'`)
  assert.equal(exact.code,0)
  assert.equal(Buffer.byteLength(exact.output),65536)
  const large=await run(`python3 -c 'import sys; sys.stdout.write("好"*25000); sys.stderr.write("x"*65536)'`)
  assert.equal(large.reason,'output_limit')
  assert.equal(large.code,null)
  assert.ok(Buffer.byteLength(large.output)<=65536)
  assert.doesNotMatch(large.output,/\uFFFD/)
  const invalid=await run(`python3 -c 'import os; os.write(2,bytes([255])*32000)'`)
  assert.equal(invalid.reason,'output_limit')
  assert.ok(Buffer.byteLength(invalid.output)<=65536)
})

test('本机终端 · 输出接收失败时也会回收进程',onMac,async t=>{
  const {directory}=await workspace(t)
  // The shell may be in fork() when the first signal is issued. Its child
  // must not continue even when it has closed its inherited output pipes.
  const command=`echo ready; python3 -c 'import time,pathlib; time.sleep(0.1); pathlib.Path("leaked").touch()' >/dev/null 2>&1`
  for(let i=0;i<12;i++){
    await assert.rejects(runLocalCommand(directory,command,
      new AbortController().signal,()=>{throw Error('closed')},2000),/输出/)
  }
  await wait(300)
  assert.equal(existsSync(join(directory,'leaked')),false)
})
