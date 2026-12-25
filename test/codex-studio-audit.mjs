// Independent black-box acceptance. Fresh PostgreSQL and real loopback HTTP.
// No chat endpoint, model inference, external URL, browser profile or MCP.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempDisposable,mkdir,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as delay} from 'node:timers/promises'

await using dir=await mkdtempDisposable(join(tmpdir(),'codex-studio-audit-'))
process.env.NEXUS_UI_DIR??='dist'
Object.assign(process.env,{NEXUS_DATA_DIR:dir.path,NEXUS_DISABLE_LOCAL_MODEL:'1',NEXUS_LIVE_MODEL:'0'})
for(const name of ['NEXUS_PUBLIC_ORIGIN','NEXUS_INTEGRATIONS','NEXUS_BRIDGE_CONFIG','NEXUS_LOCAL_REVIEW','NEXUS_LOCAL_EVAL'])delete process.env[name]
const {openCluster,localRoot}=await import('../server/postgres.ts')
const {initSchema}=await import('../server/store.ts')
const {createApi}=await import('../server/api.ts')
assert.equal(localRoot,dir.path)
const db=await openCluster()
assert.equal(db.reused,false)
let app,base
const results=[],issues=[]
let requests=0,models=0
const note=(name,detail)=>results.push([name,detail])
const mark=(name,detail)=>issues.push([name,detail])
async function start(){
  app=await createApi(db.pool,0)
  base=await app.listen({host:'127.0.0.1',port:0})
}
async function client(){
  let cookie='',rev=1
  async function api(path,data,status=200){
    if(data?.input){
      assert.equal(data.input.model,'rules')
      assert.ok(['agent','custom','skill'].includes(data.input.mode))
      assert.equal(data.input.source.kind,'note')
      for(const key of ['public','external','remote'])assert.ok(!data.input[key])
    }
    requests++
    const response=await fetch(base+'/v1/'+path,{
      method:data?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(15_000),
      headers:{cookie,'x-session-revision':String(rev),...(data?{'content-type':'application/json'}:{})},
      body:data?JSON.stringify(data):undefined,
    })
    const set=response.headers.get('set-cookie')
    if(set)cookie=set.split(';')[0]
    const answer=await response.json()
    if(path==='session'||path==='demo/actor')rev=answer.rev
    assert.ok([status].flat().includes(response.status),path+' '+(data?.op??'GET')+' HTTP '+response.status+' '+(answer.message||''))
    return {...answer,http:response.status}
  }
  await api('session')
  const studio=(cmd,status)=>api('studio',cmd,status)
  const current=async id=>(await studio()).runs.find(r=>r.id===id)
  async function wait(id,allowed=['done','failed','cancelled','unknown']){
    const start=Date.now()
    while(Date.now()-start<20_000){
      const record=await current(id)
      assert.ok(record)
      if(allowed.includes(record.status)){
        models+=record.modelCalls??0
        assert.equal(record.modelCalls??0,0)
        assert.ok(!record.trace.some(t=>['model','mcp','research'].includes(t.tool)))
        return record
      }
      await delay(55)
    }
    assert.fail('超过 20 秒未达到预期状态')
  }
  async function task(input,status='done'){
    const job=await studio({op:'create',key:randomUUID(),input})
    const done=await wait(job.id)
    assert.equal(done.status,status,done.issue||'状态不符')
    return done
  }
  return {api,studio,current,wait,task}
}
const stamp=({id,rev})=>({id,rev})
const noteInput=text=>({kind:'note',text})
const csv='工位,受检数,不良数,批注\nA,80,4,早班\nB,20,6,晚班'
const program=[
  'let inspected=0,failures=0;',
  'for (const row of rows){',
  '  if (!String(row.受检数??"").trim() || !String(row.不良数??"").trim()) throw Error("missing");',
  '  const n=Number(row.受检数),bad=Number(row.不良数);',
  '  if(!Number.isInteger(n)||!Number.isInteger(bad)||bad<0||bad>n) throw Error("count");',
  '  inspected+=n; failures+=bad;',
  '}',
  'if(inspected<1) throw Error("empty");',
  'return {受检:inspected,不良:failures,良品率:100*(inspected-failures)/inspected};',
].join('\n')
const examples=[
  {input:'工位,受检数,不良数,批注\nC,20,1,首件',expected:'{"受检":20,"不良":1,"良品率":95}'},
  {input:'[{"工位":"D","受检数":100,"不良数":0,"批注":"首件"}]',expected:'{"受检":100,"不良":0,"良品率":100}'},
]
const custom={mode:'custom',model:'rules',goal:'按受检数加权计算整线良品率',source:noteInput(csv),code:program,examples}
const auto=(goal,text)=>({mode:'agent',model:'rules',goal,source:noteInput(text)})
const use=(skill,text)=>({mode:'skill',model:'rules',goal:'核对新一批受检记录',skill:stamp(skill),source:noteInput(text)})
const computed=r=>JSON.parse(r.computed)
try{
  await initSchema(db.pool)
  await start()
  const a=await client(),b=await client()
  const state=await a.studio()
  assert.ok(!state.runs.length&&!state.skills.length&&!state.files.length)
  assert.ok(state.models.find(m=>m.id==='rules')?.available)
  assert.ok(!state.models.some(m=>m.location!=='builtin'&&m.available))
  const graded=await a.task(auto('按车间合计返工费','车间,返工费\n甲,1200\n乙,300\n甲,-200'))
  assert.deepEqual(computed(graded),[{组:'甲',合计:1000,记录数:2},{组:'乙',合计:300,记录数:1}])
  note('按车间汇总','甲车间 1200 减 200 等于 1000，乙车间 300。规则引擎返回两组共三条，与手算一致。')

  const cmd={op:'create',input:custom,key:randomUUID()}
  const [first,replay]=await Promise.all([a.studio(cmd),a.studio(cmd)])
  assert.equal(first.id,replay.id)
  const done=await a.wait(first.id)
  assert.equal(done.status,'done',done.issue)
  assert.deepEqual(computed(done),{受检:100,不良:10,良品率:90})
  assert.equal(done.checks,2)
  assert.equal((await a.studio(cmd)).id,done.id)
  await a.studio({...cmd,input:{...custom,goal:'替换为其他口径'}},409)
  assert.equal((await a.studio()).runs.length,2)
  note('加权口径','两工位分别是 80 件中 4 件不良、20 件中 6 件不良。合计 100 件中 10 件不良，整线良品率 90%。另两个独立样例得到 95% 和 100%。')
  note('重复点击','同一操作号并发请求、完成后重试均返回原任务。改用同号提交不同目标得到 409。')

  const save={op:'save',...stamp(done),title:'整线良品率',description:'按受检件数汇总'}
  await a.studio(save)
  await a.studio(save,409)
  const skill=(await a.studio()).skills[0]
  assert.ok(skill?.enabled)
  assert.equal(skill.checks,2)
  const after=await a.current(done.id)
  await a.studio({op:'export',...stamp(after)})
  const exported=await a.current(done.id)
  assert.ok((await a.studio()).files.some(f=>f.name===exported.artifact?.name))
  await a.studio({op:'export',...stamp(exported)},409)
  note('保存和导出','试跑工具保存后可见，重复保存不产生第二份。导出结果在工作区文件清单中，重复导出被拒绝。')

  const empty=await b.studio()
  assert.ok(!empty.skills.length&&!empty.runs.length&&!empty.files.length)
  await b.studio({op:'toggle',...stamp(skill),enabled:false},404)
  await b.studio({op:'delete',...stamp(exported)},404)
  await b.studio({op:'create',key:randomUUID(),input:use(skill,csv)},404)
  await a.api('demo/actor',{actor:'lin'})
  const switched=await a.studio()
  assert.ok(!switched.skills.length&&!switched.runs.length&&!switched.files.length)
  await a.api('demo/actor',{actor:'director'})
  note('隔离','另一浏览器会话不可见，凭工具编号不能停用、读取或使用原工具。原浏览器切换岗位也不显示旧任务、文件或工具。')

  await app.close();app=undefined
  await start()
  const loaded=(await a.studio()).skills[0]
  assert.equal(loaded.id,skill.id)
  const newData='批注,不良数,受检数,工位\n复检,1,25,C\n复检,1,25,D'
  const second=await a.task(use(loaded,newData))
  assert.deepEqual(computed(second),{受检:50,不良:2,良品率:96})
  assert.equal(second.checks,2)
  note('重启换数据','关闭后重新初始化 API 和执行队列，保持数据库在线。同一岗位仍能复用工具，列顺序改变后，50 件中 2 件不良得到 96%，两个对照样例仍通过。')

  const short=await a.wait((await a.studio({op:'create',key:randomUUID(),input:use(loaded,'受检数,不良数\n50,2')})).id)
  assert.equal(short.status,'done','未读取的工位、批注两列不应成为复算必填项')
  assert.deepEqual(computed(short),{受检:50,不良:2,良品率:96})
  assert.deepEqual([...loaded.columns].sort(),['受检数','不良数'].sort())
  const missing=await a.task(use(loaded,'工位,受检数\nE,50'),'failed')
  assert.match(missing.issue,/缺少|字段|表头/)
  assert.ok(!missing.computed)
  note('复验必需字段','移除原始批注和工位列仍能算出 96%，保存的必需字段仅为受检数与不良数。去掉不良数列会拒绝计算。')
  await a.studio({op:'toggle',...stamp(loaded),enabled:false})
  const off=(await a.studio()).skills[0]
  assert.equal(off.enabled,false)
  await a.studio({op:'create',key:randomUUID(),input:use(off,newData)},409)
  await a.studio({op:'toggle',...stamp(loaded),enabled:true},409)
  await a.studio({op:'toggle',...stamp(off),enabled:true})
  const on=(await a.studio()).skills[0]
  assert.deepEqual(computed(await a.task(use(on,newData))),{受检:50,不良:2,良品率:96})
  note('暂停与恢复','停用后无法再运行。旧版本重新启用返回 409，使用当前版本启用后能正常复算。')

  const failed=await a.task({...custom,examples:[{...examples[0],expected:'42'}]},'failed')
  assert.ok(!failed.computed)
  await a.studio({...save,...stamp(failed),title:'未过样例'},409)
  const malformed=await a.task({...custom,source:noteInput('工位,受检数,不良数,批注\nA,20,,缺值')},'failed')
  assert.ok(!malformed.computed)
  await a.task({...custom,code:'return { 缺少括号: 1'},'failed')
  const recovered=await a.task({...custom,source:noteInput('工位,受检数,不良数,批注\nC,25,2,复检')})
  assert.deepEqual(computed(recovered),{受检:25,不良:2,良品率:92})
  note('失败后纠正','错误对照样例、缺失数字、语法错误都显示失败，无法将失败结果保存成工具。随后用更正数据重跑，25 件中 2 件不良得到 92%。')

  const cancel=await a.studio({op:'create',key:randomUUID(),input:{...custom,examples:[...examples,...examples]}})
  let cancelled=false
  for(let attempt=0;attempt<20&&!cancelled;attempt++){
    const run=await a.current(cancel.id)
    if(!['queued','running'].includes(run.status))break
    cancelled=(await a.studio({op:'cancel',...stamp(run)},[200,409])).http===200
  }
  assert.ok(cancelled,'未能在任务完成前取消')
  await a.task(custom)
  const stopped=await a.current(cancel.id)
  assert.equal(stopped.status,'cancelled')
  assert.ok(!stopped.computed&&!stopped.artifact)
  await a.studio({...save,...stamp(stopped),title:'取消的任务'},409)
  note('取消','在队列或执行期间取消，等待下一单完整执行后重新读取，原任务仍为已取消，无结果或工作区文件。')

  const money=await a.task(auto('合计金额','单号,金额\nA,0.10\nB,0.20'))
  const total=computed(money)[0].合计
  assert.equal(total,0.3,'金额合计不能出现浮点尾差')
  const refund=await a.task(auto('合计金额','单号,金额\nA,0.10\nB,-0.07'))
  assert.equal(computed(refund)[0].合计,0.03,'冲账后的金额需要保留分币精度')
  note('复验金额小数','0.10 加 0.20 得到 0.30，0.10 冲减 0.07 得到 0.03。两项都断言原始数值，不靠显示格式隐藏尾差。')
  const unknown=await a.task(auto('剔除退件后按车间统计合计金额','车间,金额,状态\n甲,50,正常\n甲,30,退件'),'failed')
  assert.ok(!unknown.computed)
  note('能力边界','复杂筛选条件未能被本地规则解释时直接拒绝，没有忽略过滤条件给出错误总额。')
  const final=await a.studio()
  assert.equal(models,0)
  assert.ok(final.runs.every(r=>r.model==='rules'&&!r.modelCalls))
  note('模型调用','所有业务任务都选本地规则。运行记录模型调用次数为 0，没有请求公开搜索、企业接口或远程工具。')
}catch(e){
  mark('回归中断',String(e.message).slice(0,400).replaceAll('\n',' '))
  process.exitCode=1
}finally{
  await app?.close()
  await db.stop()
  await mkdir('.local',{recursive:true})
  const lines=['# 执行中心独立验收','',new Date().toISOString()+' · 临时 PostgreSQL · 两个独立会话 · 真实 HTTP · '+requests+' 次请求','',
    '由 Codex 独立编写业务输入和预期值。入口是应用公开 API。没有启动本机模型，没有调用外部服务。','',
    '## 已核实','',...results.map(([title,body])=>'- **'+title+'**　'+body),'',
    '## 观察到的限制','',...(issues.length?issues.map(([title,body])=>'- **'+title+'**　'+body):['本轮未发现差异。']),'',
    '本轮覆盖规则模式和自写程序的后端行为。未验证 UI、生成模型质量、真实企业接口或生产容量。','',
    '复现命令为 `node test/codex-studio-audit.mjs`。','']
  await writeFile('.local/qa-codex-studio.md',lines.join('\n'),{mode:0o600})
  console.log(lines.join('\n'))
}
