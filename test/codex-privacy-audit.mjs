// No language model, external account, network research or simulated clock.
// API observations are supplemented by explicit pin/retention checks.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempDisposable,mkdir,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as delay} from 'node:timers/promises'

await using dir=await mkdtempDisposable(join(tmpdir(),'codex-privacy-audit-'))
process.env.NEXUS_UI_DIR??='dist'
Object.assign(process.env,{NEXUS_DATA_DIR:dir.path,NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LIVE_MODEL:'0'})
for(const name of ['NEXUS_PUBLIC_ORIGIN','NEXUS_INTEGRATIONS','NEXUS_BRIDGE_CONFIG','NEXUS_LOCAL_REVIEW','NEXUS_LOCAL_EVAL'])delete process.env[name]
const {openCluster,localRoot}=await import('../server/postgres.ts')
const {initSchema,scoped}=await import('../server/store.ts')
const {createApi}=await import('../server/api.ts')
const {companionContext}=await import('../server/companion/chat.ts')
const {readThread,storeThread,checkPins}=await import('../server/chat/history.ts')
assert.equal(localRoot,dir.path)
const db=await openCluster()
assert.equal(db.reused,false)
let app,base,requests=0
const lines=[]
const note=(title,detail)=>lines.push('- **'+title+'**　'+detail)
async function start(){
  const port=base?Number(new URL(base).port):0 // Maintain the exact device-cookie origin on restart.
  app=await createApi(db.pool,0)
  base=await app.listen({host:'127.0.0.1',port})
}
async function browser(){
  let cookie='',session
  const api=async(path,body,status=200)=>{
    assert.ok(['session','team','companion','companion/badge','chat','chat/reset','live','live/badges'].includes(path))
    if(body?.input){
      assert.deepEqual(body.input.urls,[])
      assert.equal(body.input.query,'')
      assert.ok(!body.input.feed)
    }
    requests++
    const response=await fetch(base+'/v1/'+path,{method:body?'POST':'GET',headers:{cookie,
      'x-session-revision':String(session?.rev??1),...(body?{'content-type':'application/json'}:{})},
      body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(10_000),redirect:'error'})
    if(Array.isArray(status)){
      assert.ok(status.includes(response.status))
      return {status:response.status,body:await response.json()}
    }
    assert.equal(response.status,status,path+' '+(body?.op??'GET'))
    const set=response.headers.get('set-cookie')
    if(set)cookie=set.split(';')[0]
    const value=await response.json()
    if(path==='session')session=value
    return value
  }
  await api('session')
  const identity=async()=>{
    const profile=await api('session')
    const {rows:[found]}=await db.pool.query('SELECT id AS device,tenant,actor,rev FROM team_devices WHERE id=$1',[profile.team.device])
    assert.equal(found.actor,session.actor)
    return found
  }
  const inbox=async(cmd,status=200)=>{
    const view=await api('companion')
    return cmd?api('companion',{rev:view.rev,...cmd},status):view
  }
  const live=async()=> (await api('live')).jobs
  return {api,inbox,live,identity}
}
const none={refs:[],prompt:'',pin:''}
const old='我喜欢按发票日核对海运费'
const revised='我喜欢按提单日核对海运费'
const other='我喜欢把争议条款放在封面'
const until=()=>new Date(Date.now()+7*86_400_000).toISOString()
const includes=(obj,word)=>JSON.stringify(obj).includes(word)

async function setup(role,owner,name,pair=false){
  const device=await browser()
  const {code}=await owner.api('team',pair?{op:'pair'}:{op:'invite',actor:role})
  await device.api('team',{op:'join',label:name,code})
  const s=await device.identity()
  assert.equal(s.actor,role)
  return device
}
async function save(device,text){
  const first=await device.inbox({op:'add',text})
  assert.equal(first.items[0].status,'pending')
  const saved=await device.inbox({op:'save',id:first.items[0].id,text,expiresAt:until()})
  await device.inbox({op:'configure',settings:{...saved.settings,recall:true,collect:true,quiet:false}})
  return saved.items[0]
}

async function waitJobs(device,expect){
  const start=Date.now()
  while(Date.now()-start<12_000){
    const jobs=await device.live()
    for(const j of jobs)if(j.status==='failed')assert.fail(j.error)
    if(expect(jobs))return jobs
    await delay(110)
  }
  assert.fail('未在预期时间看到复查结果')
}
function sampleTurn(refs,output='合成引用记录，不涉及模型。'){
  return {key:randomUUID(),text:'核查时按什么日期归类？',desk:'general',kind:'answer',title:'引用记录测试夹具',
    refs,steps:[],output,model:'test-fixture',elapsed:1,created:new Date().toISOString()}
}
async function persistSyntheticReference(s,mem,turns=[sampleTurn(mem.refs)]){
  const prior=await readThread(db.pool,s)
  return storeThread(db.pool,s,prior,{id:prior.id,pins:{companion:mem.pin},turns})
}

try{
  await initSchema(db.pool)
  await start()
  const owner=await browser()
  await owner.api('team',{op:'create',actor:'boss',name:'独立验收团队',label:'管理机'})
  const admin=await owner.identity()
  const buyer=await setup('buyer',owner,'采购电脑')
  const counsel=await setup('legal',owner,'法务电脑')
  const paired=await setup('buyer',buyer,'采购手机',true)
  const [b,l,p]=await Promise.all([buyer.identity(),counsel.identity(),paired.identity()])
  assert.equal(b.tenant,l.tenant)
  assert.equal(b.actor,p.actor)
  assert.notEqual(b.device,p.device)
  const item=await save(buyer,old)
  await save(counsel,other)
  const recall=s=>companionContext(db.pool,s,'我的偏好有哪些？')
  const freight=s=>companionContext(db.pool,s,'海运费复核按哪个日期？')
  assert.deepEqual(await freight(l),none)
  assert.deepEqual((await freight(p)).refs.map(r=>r.quote),[old])
  assert.deepEqual((await recall(l)).refs.map(r=>r.quote),[other])
  assert.deepEqual(await recall(admin),none)
  assert.ok(!includes(await owner.inbox(),old))
  assert.ok(!includes(await counsel.inbox(),old))
  assert.ok(!includes(await buyer.inbox(),other))
  const oldMem=await recall(p)
  assert.deepEqual(oldMem.refs.map(r=>r.quote),[old])
  await counsel.inbox({op:'forget',id:item.id},409)
  await owner.inbox({op:'withdraw',id:item.id},409)
  assert.deepEqual(await recall(p),oldMem)
  note('分岗与配对','一个真实团队下建立管理、采购、法务三个岗位。采购两台设备共享记忆，法务和管理员都看不到。其他岗位拿着采购记录编号也不能删除或撤回。')

  await persistSyntheticReference(b,oldMem)
  assert.equal((await paired.api('chat')).turns.length,1)
  const stale=(await paired.inbox()).rev
  const changed=await buyer.inbox({op:'edit',id:item.id,text:revised,expiresAt:until()})
  assert.equal(changed.items[0].text,revised)
  assert.equal(changed.items[0].citations[0].quote,old)
  await paired.inbox({op:'withdraw',rev:stale,id:item.id},409)
  await assert.rejects(checkPins(db.pool,p,{companion:oldMem.pin}))
  const expired=await paired.api('chat')
  assert.ok(expired.expired&&!expired.turns.length&&!includes(expired,old))
  const currentMem=await recall(p)
  assert.ok(currentMem.prompt.includes(revised)&&!currentMem.prompt.includes(old))
  assert.deepEqual(currentMem.refs.map(r=>r.quote),[revised])
  assert.notEqual(currentMem.pin,oldMem.pin)
  note('更正','采购把海运费核对日期从发票日改为提单日。另一设备的上下文只出现提单日，旧对话失效，过期标签页写入返回 409。本人仍能在建议的原始引用中核对旧话。')

  const withdrawn=await paired.inbox({op:'withdraw',id:item.id})
  assert.equal(withdrawn.items[0].status,'pending')
  assert.deepEqual(await recall(b),none)
  await assert.rejects(checkPins(db.pool,b,{companion:currentMem.pin}))
  await buyer.inbox({op:'forget',id:item.id})
  const forgotten=await paired.inbox()
  assert.equal(forgotten.items.length,0)
  assert.ok(!includes(forgotten,old)&&!includes(forgotten,revised))
  await buyer.inbox({op:'add',text:old},422)
  await buyer.inbox({op:'add',text:revised},422)
  note('撤回与删除','撤回后建议回到待确认，两台设备均无法再引用。删除后收件箱不再返回旧原文与改写内容。立即重复添加两个版本都被忽略期拦下。')

  await save(buyer,'我喜欢把对账差额按船次汇总')
  const held=await recall(b)
  assert.ok(held.pin)
  await paired.inbox({op:'clear'})
  assert.deepEqual(await recall(b),none)
  await assert.rejects(checkPins(db.pool,b,{companion:held.pin}))
  const fresh=await buyer.inbox()
  assert.equal(fresh.items.length,0)
  assert.ok(!fresh.settings.collect&&!fresh.settings.recall&&!fresh.settings.decisions)
  const stored=scope=>scoped(db.pool,b,scope,async c=>(await c.query('SELECT body FROM flows WHERE scope=$1',[scope])).rows[0].body)
  const privateBook=await stored('companion-buyer')
  assert.ok(!privateBook.entries.length&&!privateBook.ignored.length)
  assert.ok(!includes(privateBook,old)&&!includes(privateBook,revised)&&!includes(privateBook,'对账差额'))
  const priorThread=await stored('conversation-buyer')
  assert.ok(includes(priorThread,old))
  const oldChat=await buyer.api('chat')
  assert.ok(oldChat.expired&&!oldChat.turns.length)
  assert.equal(fresh.historyRev,oldChat.rev)
  const removed=await paired.inbox({op:'clear',history:{confirmed:true,rev:fresh.historyRev}})
  assert.equal(removed.removedTurns,1)
  assert.ok(!includes(await stored('conversation-buyer'),old))
  assert.equal((await buyer.api('chat')).turns.length,0)
  assert.deepEqual((await recall(l)).refs.map(r=>r.quote),[other])
  note('清空范围','默认清空停用后续采集与引用，移除收件箱正文、依据和去重记录。检查数据库时旧问答仍保留，API 已隐藏旧对话。再次清空并明确确认同时清除历史后，数据库中的旧问答已删除。')

  const first=await save(buyer,'我喜欢按抵港时间汇总仓储成本')
  const second=await save(buyer,'我喜欢按箱号复核滞箱费')
  const mem=await recall(b)
  const aRef=mem.refs.find(r=>r.quote===first.text),bRef=mem.refs.find(r=>r.quote===second.text)
  assert.ok(aRef&&bRef)
  const ordinary=sampleTurn([],'无记忆引用的日常核对')
  const targeted=sampleTurn([aRef],first.text)
  const unaffected=sampleTurn([bRef],second.text)
  const mixed=sampleTurn([aRef,bRef],first.text+'与'+second.text)
  const latest=sampleTurn([],'新追加的普通问题')
  const turns=[ordinary,targeted,unaffected,mixed]
  await persistSyntheticReference(b,mem,turns)
  await persistSyntheticReference(l,await recall(l))
  const legalThread=await counsel.api('chat')
  const draft=await paired.inbox()
  const previousThread=await persistSyntheticReference(b,mem,[...turns,latest])
  const erase=(item,v)=>({op:'withdraw',rev:v.rev,id:item.id,history:{confirmed:true,rev:v.historyRev}})
  await paired.api('companion',erase(first,draft),409)
  await buyer.api('companion',{...erase(first,draft),history:{confirmed:false,rev:previousThread.rev}},400)
  assert.equal((await buyer.api('chat')).turns.length,5)
  assert.deepEqual(await recall(p),mem)
  const version=await paired.inbox()
  const newNote=await buyer.inbox({op:'add',text:'我喜欢按提单分类保费'})
  await paired.api('companion',erase(first,version),409)
  const current=await paired.inbox()
  assert.equal(current.rev,newNote.rev)
  const race=await Promise.all([buyer,paired].map(d=>d.api('companion',erase(first,current),[200,409])))
  assert.deepEqual(race.map(r=>r.status).sort(),[200,409])
  const single=race.find(r=>r.status===200).body
  assert.equal(single.removedTurns,2)
  assert.ok(single.historyRev>previousThread.rev)
  assert.equal(single.items.find(i=>i.id===first.id).status,'pending')
  assert.equal(single.items.find(i=>i.id===second.id).status,'saved')
  assert.equal(single.items.find(i=>i.id===newNote.items[0].id).text,'我喜欢按提单分类保费')
  await assert.rejects(storeThread(db.pool,b,previousThread,{id:previousThread.id,turns,pins:previousThread.pins}))
  const retained=await stored('conversation-buyer')
  assert.ok(!includes(retained,first.text)&&!includes(retained,aRef.id))
  assert.equal(retained.pins.companion,(await recall(b)).pin)
  assert.deepEqual((await paired.api('chat')).turns,[ordinary,unaffected,latest])
  assert.deepEqual((await counsel.api('chat')).turns,legalThread.turns)
  note('逐项删除','采购有两条已记住偏好。撤回一条并勾选同时清除后，其单独引用和两条共用的整轮问答均从数据库移除。另一个偏好的独立问答、前后两轮普通问答、法务问答仍可见。撤回条目按约定回到待确认。')
  note('并发保护','仅有过期聊天版本、仅有过期收件箱版本均返回 409，未明确确认返回 400。两台设备同时确认同一撤回，只有一次成功。旧聊天版本不能写回，另一设备最新添加的建议仍保留。')
  const all=await paired.inbox({op:'clear',history:{confirmed:true,rev:single.historyRev}})
  assert.equal(all.removedTurns,1)
  const clean=await stored('conversation-buyer')
  assert.deepEqual(clean.turns,[ordinary,latest])
  assert.ok(!includes(clean,'personal-')&&!includes(clean,first.text)&&!includes(clean,second.text))
  assert.ok(!Object.hasOwn(clean.pins,'companion'))
  assert.deepEqual((await buyer.api('chat')).turns,[ordinary,latest])
  assert.ok(!includes(await stored('companion-buyer'),second.text))
  assert.deepEqual((await counsel.api('chat')).turns,legalThread.turns)
  note('全量删除','明确确认后移除了剩余一轮记忆问答和会话引用版本，数据库和普通对话页仍保留两轮无关问答。删除按引用编号匹配，不检索普通问答中的相似文字。')

  const due=new Date(Date.now()+7000).toISOString()
  const mission={goal:'核对供应商签收单原件是否已归档',notes:'批次,原件份数\nP314,0',urls:[],query:'',everyMinutes:1440}
  const {jobs:[job]}=await buyer.api('live',{op:'create',input:{...mission,reviewAt:due}})
  await buyer.api('live',{op:'create',input:{...mission,notes:'批次,原件份数\nP315,0'}})
  const initial=await waitJobs(paired,jobs=>jobs.length===2&&jobs.every(j=>j.status==='active'&&j.runs.length===1))
  const focus=initial.find(j=>j.id===job.id)
  const control=initial.find(j=>j.id!==job.id)
  assert.equal(focus.nextAt,due)
  assert.ok(!focus.reviewedAt&&!focus.pendingDue&&Date.parse(due)>Date.now())
  assert.ok(Date.parse(control.nextAt)>Date.now()+23*3600_000)
  assert.deepEqual(await counsel.live(),[])
  assert.deepEqual(await owner.live(),[])
  await app.close();app=undefined
  await start()
  // No browser, stream, API poll or user action until after the wall-clock deadline.
  await delay(Math.max(0,Date.parse(due)-Date.now()+1800))
  const after=await waitJobs(buyer,jobs=>jobs.some(j=>j.id===job.id&&j.status==='active'&&j.runs.length===2))
  const rechecked=after.find(j=>j.id===job.id)
  const [run,prev]=rechecked.runs
  assert.equal(after.find(j=>j.id===control.id).runs.length,1)
  assert.equal(rechecked.reviewedAt,due)
  assert.equal(run.reviewAt,due)
  assert.equal(rechecked.notes,focus.notes)
  assert.equal(rechecked.rev>focus.rev,true)
  assert.equal(run.evidence[0].digest,prev.evidence[0].digest)
  assert.deepEqual(run.evidence.map(e=>e.excerpt),prev.evidence.map(e=>e.excerpt))
  assert.match(run.summary,/资料没有变化/)
  assert.match(run.next[0],/凭证/)
  assert.ok(!run.model&&!prev.model)
  const late=Date.parse(run.at)-Date.parse(due)
  assert.ok(late>=0&&late<12_000)
  assert.ok(Date.parse(rechecked.nextAt)>Date.now()+23*3600_000)
  const badge=(await paired.api('live/badges')).find(b=>b.id===job.id)
  assert.equal(badge.at,rechecked.pendingDue.at)
  assert.deepEqual(await counsel.api('live/badges'),[])
  assert.deepEqual(await owner.api('live/badges'),[])
  await buyer.api('live',{op:'run',id:job.id,rev:rechecked.rev})
  const [again]= (await waitJobs(buyer,jobs=>jobs.some(j=>j.id===job.id&&j.status==='active'&&j.runs.length===3))).filter(j=>j.id===job.id)
  assert.equal(again.runs.filter(r=>r.reviewAt).length,1)
  assert.equal(again.pendingDue.at,badge.at)
  assert.equal(again.runs[0].evidence[0].digest,prev.evidence[0].digest)
  note('无变化也跟进','同一采购岗位，两个批次的原件份数都为零，常规周期均为 24 小时。只有 P314 设定 7 秒后复查。首次执行后重启 API 与调度器并停止请求。P314 在截止后 '+late+' 毫秒启动第二轮，P315 仍为一轮。')
  note('证据与提醒','复查前后原文与摘要指纹一致。系统提醒仍需确认进度并要求核实凭证。只有采购设备收到角标。手动再查一次后，同一时点仍只有一条到期记录，未产生新提醒。')
  assert.deepEqual(await recall(p),none)
  assert.deepEqual((await recall(l)).refs.map(r=>r.quote),[other])
  assert.equal((await buyer.inbox()).items.length,0)
  assert.deepEqual((await buyer.api('chat')).turns,[ordinary,latest])
  assert.deepEqual((await counsel.api('chat')).turns,legalThread.turns)
  note('重启后复核','采购收件箱仍为空，两轮普通问答均可见，法务偏好及其引用问答仍可在本岗位读取。')
}catch(e){
  note('验收中断',String(e.message).replaceAll('\n',' ').slice(0,450))
  process.exitCode=1
}finally{
  await app?.close()
  await db.stop()
  await mkdir('.local',{recursive:true})
  const report=['# 个人记忆与到点跟进验收','',new Date().toISOString()+' · '+requests+' 次本机 HTTP 请求 · 临时 PostgreSQL · 无模型与外部服务','',...lines,'',
    '验收使用隔离团队、真实系统时钟和静态合成资料。直接检查聊天上下文函数，写入带引用或无引用的合成对话记录，并在行级隔离下复查存储结果。没有发起模型生成。验证范围为应用可读取的当前数据库记录，不涉及旧备份、事务日志、文件副本或磁盘擦除。','',
    '复现命令为 `node test/codex-privacy-audit.mjs`。',''].join('\n')
  await writeFile('.local/qa-codex-privacy.md',report,{mode:0o600})
  console.log(report)
}
