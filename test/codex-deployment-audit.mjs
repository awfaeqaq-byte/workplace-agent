// Exercise the distribution's launcher and CLI with synthetic teams. Nothing
// reads or stops another installation. No credentials are printed or exported.
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {spawn} from 'node:child_process'
import {createServer} from 'node:net'
import {mkdtempDisposable,mkdir,readFile,readdir,writeFile,stat} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import pg from 'pg'
import {readSealed} from '../server/team/archive.ts'

await using dir=await mkdtempDisposable(join(tmpdir(),'codex-deployment-'))
const source=join(dir.path,'source'),target=join(dir.path,'recovered'),vault=join(dir.path,'backup.nxs')
for(const key of Object.keys(process.env))if(key.startsWith('NEXUS_')&&key!=='NEXUS_UI_DIR')delete process.env[key]
Object.assign(process.env,{NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LIVE_MODEL:'0',NEXUS_DATA_DIR:source})
process.env.NEXUS_UI_DIR??='dist'
await stat(join(process.env.NEXUS_UI_DIR,'index.html'))
const probe=createServer()
await new Promise((resolve,reject)=>probe.once('error',reject).listen(0,'127.0.0.1',resolve))
const port=probe.address().port
await new Promise(resolve=>probe.close(resolve))
assert.ok(port>1024&&port!==4321)
const base='http://127.0.0.1:'+port
const secrets=new Set()
const protect=s=>{assert.ok(typeof s==='string'&&s.length>12);secrets.add(s);return s}
const password=protect(randomBytes(32).toString('base64url'))
const noSecrets=(s,where)=>{
  for(const secret of secrets)assert.ok(!s.includes(secret),'检测到凭据明文出现在'+where)
}
const lines=[],notes=(name,value)=>lines.push('- **'+name+'**　'+value)
const reads=async(file)=>JSON.parse(await readFile(file,'utf8'))
const absent=async file=>assert.rejects(stat(file),{code:'ENOENT'})
const checkMode=async(path,mode)=>{if(process.platform!=='win32')assert.equal((await stat(path)).mode&0o777,mode)}
let active,requests=0,phase='启动'
async function tool(profile,file,args,{fail=false,input}={}){
  assert.ok(profile===source||profile===target)
  const child=spawn(process.execPath,['scripts/'+file+'.mjs',...args],{windowsHide:true,
    env:{...process.env,NEXUS_PORT:String(port),NEXUS_DATA_DIR:profile},stdio:['pipe','pipe','pipe']})
  let out=''
  for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>{out+=chunk})
  child.stdin.on('error',()=>{})
  child.stdin.end(input?input+'\n':undefined)
  const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve)})
  noSecrets(out,'命令输出')
  assert.equal(code===0,!fail,'命令返回状态不符合预期 '+file+' '+args[0])
  return out
}
async function start(profile){
  assert.ok(!active&&[source,target].includes(profile))
  active=profile
  await tool(profile,'local',['--no-open'])
  const status=await tool(profile,'local',['--status'])
  assert.ok(status.includes(base)&&status.includes('Worker × 2'))
  await checkMode(profile,0o700)
  for(const file of ['connection.json','service.json','service.log'])await checkMode(join(profile,file),0o600)
  const run=await reads(join(profile,'service.json'))
  assert.equal(run.port,port)
  protect(run.secret)
  const conn=await reads(join(profile,'connection.json'))
  protect(conn.password)
  const health=await (await fetch(base+'/v1/health',{redirect:'error'})).json()
  assert.equal(health.instance,run.instance)
  assert.equal(health.workers,2)
  noSecrets(JSON.stringify(health),'健康检查')
  assert.ok(!(await readdir(profile)).some(f=>f.startsWith('init-password')))
  return {conn,run}
}
async function stop(){
  if(!active)return
  const dir=active
  const state=await reads(join(dir,'service.json')).catch(()=>undefined)
  if(state){
    assert.equal(state.port,port)
    await tool(dir,'local',['--stop'])
  }
  active=undefined
  await absent(join(dir,'service.json'))
  await absent(join(dir,'pgdata','postmaster.pid'))
  await absent(join(dir,'launcher.lock'))
  await tool(dir,'local',['--status'],{fail:true})
  for(const name of ['service.log','postgres.log']){
    const content=await readFile(join(dir,name),'utf8')
    noSecrets(content,name)
    assert.ok(!/N[XR](-[A-F0-9]{5}){8}/.test(content))
  }
}
async function inspectDatabase(profile,conn,expectedTeams,activeDevices){
  const client=new pg.Client({host:'127.0.0.1',port:conn.port,user:'nexus_init',database:'postgres',password:conn.password,
    connectionTimeoutMillis:3000,statement_timeout:5000})
  await client.connect()
  try{
    const result=async sql=>(await client.query(sql)).rows
    const pgPid=(await readFile(join(profile,'pgdata','postmaster.pid'),'ascii')).split(/\r?\n/)[0]
    const [{pid}]=await result("SELECT split_part(pg_read_file('postmaster.pid',0,16), E'\\n',1) AS pid")
    assert.ok(pid.trim()===pgPid.trim())
    const spaces=await result('SELECT * FROM team_spaces')
    const devices=await result('SELECT * FROM team_devices')
    const grants=await result('SELECT * FROM team_invites')
    assert.equal(spaces.length,expectedTeams)
    assert.equal(devices.filter(d=>!d.ended_at).length,activeDevices)
    for(const d of devices)assert.ok(d.ended_at?d.token_hash===null:/^[a-f0-9]{64}$/.test(d.token_hash))
    for(const g of grants)assert.ok(/^[a-f0-9]{64}$/.test(g.code_hash))
    noSecrets(JSON.stringify([spaces,devices,grants]),'登录表')
    return {spaces,devices,grants}
  }finally{await client.end()}
}

function profile(from){
  const cookies=new Map(from?.cookies)
  let revision=from?.revision??1
  async function api(path,body,status=200){
    assert.ok(['session','team','live','companion'].includes(path))
    requests++
    const cookie=Array.from(cookies,([k,v])=>k+'='+v).join('; ')
    const response=await fetch(base+'/v1/'+path,{method:body?'POST':'GET',headers:{cookie,'x-session-revision':String(revision),
      ...(body?{'content-type':'application/json'}:{})},body:body&&JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(8000)})
    assert.equal(response.status,status,path+' '+(body?.op??'读取')+' 状态')
    assert.match(response.headers.get('cache-control'),/no-store/)
    for(const line of response.headers.getSetCookie()){
      const [k,v]=line.split(';')[0].split('=')
      if(!v){cookies.delete(k);continue}
      assert.ok(/;\s*HttpOnly/i.test(line)&&/SameSite=Strict/i.test(line)&&/Path=\/v1/i.test(line))
      cookies.set(k,protect(v))
    }
    const result=await response.json()
    if(result.code)protect(result.code)
    if(path==='session')revision=result.rev
    return result
  }
  const snapshot=()=>profile({cookies,revision})
  const session=()=>api('session')
  const change=(cmd,status)=>api('team',cmd,status)
  const add=async text=>api('companion',{op:'add',rev:(await api('companion')).rev,text})
  const items=async()=> (await api('companion')).items.map(i=>i.text)
  return {api,snapshot,session,change,add,items}
}
const joinWith=async(code,device=profile(),expected=200)=>{
  await device.session()
  await device.change({op:'join',code,label:'验收设备'},expected)
  return device
}
const create=(client,name)=>client.change({op:'create',name,actor:'boss',label:'验收管理机'})
const markerA='我喜欢按车间标注返修金额',markerB='我喜欢按周跟进项目报价',markerMember='我喜欢按付款日汇总发票'
const archiveArgs=['backup','--data',source,'--out',vault,'--password-stdin']
try{
  const initial=await start(source)
  notes('从空目录启动','调用正式启动器并核对状态，真实 PostgreSQL 与两个后台进程上线。使用随机回环端口和全新数据目录。')
  phase='退出与重新建组'
  const me=profile()
  assert.equal((await me.session()).actor,'director')
  await me.add('我喜欢演练资料按日期排序')
  await create(me,'验收甲组')
  assert.ok((await me.session()).team.owner)
  assert.deepEqual(await me.items(),[])
  await me.add(markerA)
  const oldDevice=me.snapshot()
  await me.change({op:'logout'},409)
  const {code:oldRecovery}=await me.change({op:'recovery'})
  const {code:recoverA}=await me.change({op:'recovery'})
  await joinWith(oldRecovery,profile(),401)
  const {code:invite}=await me.change({op:'invite',actor:'buyer'})
  const member=await joinWith(invite)
  assert.equal((await member.session()).actor,'buyer')
  await member.add(markerMember)
  await joinWith(invite,profile(),401)
  const {code:pending}=await me.change({op:'invite',actor:'legal'})
  await me.change({op:'logout'})
  assert.equal((await oldDevice.session()).actor,'guest')
  await oldDevice.api('companion',undefined,401)
  await joinWith(pending,profile(),401)
  assert.equal((await me.session()).actor,'director')
  assert.deepEqual(await me.items(),['我喜欢演练资料按日期排序'])
  await create(me,'验收乙组')
  assert.equal((await me.session()).team.name,'验收乙组')
  assert.deepEqual(await me.items(),[])
  assert.deepEqual((await me.api('live')).jobs,[])
  await me.add(markerB)
  assert.deepEqual(await member.items(),[markerMember])
  const {code:recoverB}=await me.change({op:'recovery'})
  const {code:pendingB}=await me.change({op:'invite',actor:'legal'})
  notes('身份与退出','无恢复码的最后一台管理机退出被拦截。生成新码后旧码失效，退出后原设备凭据与未领取邀请均失效。原浏览器可新建同岗位的乙组，未带入演示或甲组数据。甲组采购员仍可正常使用。')
  phase='凭据存储'
  const data=await inspectDatabase(source,initial.conn,2,2)
  assert.equal(data.grants.length,1)
  assert.ok(data.spaces.every(r=>r.recovery_hash?.length===64))
  await tool(source,'team-backup',archiveArgs,{fail:true,input:password})
  await absent(vault)
  await stop()
  const onDisk=await reads(join(source,'connection.json'))
  assert.ok(onDisk.password===initial.conn.password)
  notes('本机明文边界','本机数据库连接口令持久保存在 connection.json，运行中的服务控制令牌保存在 service.json。停机后后者消失，前者保留。临时初始化口令文件已删除。'+(process.platform==='win32'?'需独立核实 Windows ACL。':'实测目录权限 0700，两份密钥文件均为 0600。'))
  notes('登录凭据','检查数据库中两组登录记录，设备、恢复、邀请凭据原文均未出现。退出设备的登录摘要已清除。HTTP 接口返回禁止缓存标记，登录 Cookie 有 HttpOnly、SameSite=Strict 和 /v1 范围。')
  phase='密封快照'
  await tool(source,'team-backup',archiveArgs,{input:password})
  await checkMode(vault,0o600)
  await tool(source,'team-backup',['verify','--in',vault,'--password-stdin'],{input:password})
  const restored=await readSealed(vault,Buffer.from(password))
  const plaintext=JSON.stringify(restored)
  noSecrets(plaintext,'解封后的业务记录')
  assert.ok(restored.data.team_spaces.length===2&&plaintext.includes(markerA)&&plaintext.includes(markerB)&&plaintext.includes(markerMember))
  assert.ok(!plaintext.includes('演练资料'))
  const sealed=await readFile(vault)
  noSecrets(sealed,'密封文件')
  assert.ok(!sealed.includes(markerA))
  notes('停机与备份','运行中备份被拒绝且没有生成文件。正常停机后成功密封和校验，解封抽查包含两组业务资料，不含演示记录、登录凭据、数据库口令或启动令牌。')
  phase='新目录恢复'
  const {runTeamBackup}=await import('../scripts/team-backup.mjs')
  let recovery=[]
  const input=['restore','--in',vault,'--data',target]
  const adapters={password:async()=>Buffer.from(password),deliver:async entries=>{recovery=entries;for(const e of entries)protect(e.code)}}
  await runTeamBackup(input,adapters)
  await assert.rejects(runTeamBackup(input,adapters),/目录已存在/)
  assert.equal(recovery.length,2)
  const current=await start(target)
  assert.ok(current.conn.password!==initial.conn.password&&current.run.secret!==initial.run.secret)
  const before=await inspectDatabase(target,current.conn,2,0)
  assert.equal(before.grants.length,0)
  assert.equal((await member.session()).team,undefined)
  for(const code of [recoverA,recoverB,pendingB])await joinWith(code,profile(),401)
  const adminA=await joinWith(recovery.find(r=>r.name==='验收甲组').code)
  assert.equal((await adminA.session()).team.name,'验收甲组')
  assert.deepEqual(await adminA.items(),[markerA])
  await joinWith(recovery.find(r=>r.name==='验收甲组').code,profile(),401)
  await adminA.change({op:'invite',actor:'buyer'},409)
  const {code:returnCode}=await adminA.change({op:'invite',actor:'buyer',restore:true})
  const originalMember=await joinWith(returnCode)
  assert.equal((await originalMember.session()).actor,'buyer')
  assert.deepEqual(await originalMember.items(),[markerMember])
  const adminB=await joinWith(recovery.find(r=>r.name==='验收乙组').code)
  assert.equal((await adminB.session()).team.name,'验收乙组')
  assert.deepEqual(await adminB.items(),[markerB])
  await inspectDatabase(target,current.conn,2,3)
  await stop()
  notes('灾备恢复','新目录重建数据库后，连接口令和启动令牌已更换，无活跃旧设备或未领取邀请。两个旧管理码和遗留邀请码均不可使用。两个新管理码分别登录对应组织，重复使用失败。恢复采购岗位前必须显式确认原成员身份。')
  notes('维护日志','检查两次启停后的应用日志与数据库日志、命令输出、登录表及解封备份，均未检出测试用口令或令牌原文。')
}catch(error){
  process.exitCode=1
  const where=String(error.stack).split('\n').find(s=>/codex-deployment-audit\.mjs:\d+/.test(s))?.match(/mjs:\d+:\d+/)?.[0]
  notes('中断',phase+'，'+(where??'检查命令与服务状态')+'。错误内容已省略，防止泄露凭据。')
}finally{
  await stop()
  await mkdir('.local',{recursive:true})
  const report=['# 全新部署与恢复验收','',new Date().toISOString()+' · '+requests+' 次本机业务请求 · 禁用本地模型及外部集成','',...lines,'',
    '仅对隔离的临时安装、合成团队和上述操作进行验收。服务通过项目的正式启动器启动和停止。恢复使用同一命令实现，测试时通过进程内适配器接收恢复码，未录制交互终端。测试不覆盖生产网络、断电、操作系统账号失陷、文件系统快照和 Windows 权限。','',
    '复现命令为 `node test/codex-deployment-audit.mjs`。先完成 `npm run build`。',''].join('\n')
  noSecrets(report,'验收记录')
  await writeFile('.local/qa-codex-deployment.md',report,{mode:0o600})
  console.log(report)
}
