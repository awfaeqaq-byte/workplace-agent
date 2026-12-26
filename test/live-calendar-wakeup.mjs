// Wall clock acceptance, no time mocking or application page left open.
// A real work-file event must not move this week's appointment.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {setTimeout as wait} from 'node:timers/promises'
import {withTestWorkbench} from './meeting-server.mjs'

for(const key of Object.keys(process.env))if(key.startsWith('NEXUS_')&&key!=='NEXUS_UI_DIR')delete process.env[key]
await withTestWorkbench(async({p,ctx,api,settled})=>{
  const name='滚动核对.csv'
  const rows='设备,停机分钟\nA,15\nA,11\nA,14\nA,10'
  const {file}=await api('studio/files',{op:'new',name,text:rows})
  // UTC+05:45 differs from both the test browser and the host. Compute the
  // expected instant without reusing the calendar implementation.
  const instant=Math.ceil((Date.now()+43_000)/60_000)*60_000
  const time=new Date(instant+345*60_000)
  const calendar={timeZone:'Asia/Kathmandu',weekdays:[time.getUTCDay()||7],at:time.toISOString().slice(11,16)}
  const input={goal:'每周核对设备的停机分钟',notes:'',urls:[],query:'',everyMinutes:1440,
    workFile:{name,version:file.version,confirmed:true},onFileChange:true,calendar}
  const key=randomUUID()
  const create=await api('live',{op:'create',key,input})
  const first=await settled(j=>j.id===create.createdId&&j.runs.length===1)
  const at=new Date(instant).toISOString()
  assert.equal(first.nextAt,at)
  assert.deepEqual(first.calendar,calendar)
  assert.equal(first.runs[0].workVersion,file.version)
  const {file:changed}=await api('studio/files',{op:'edit',name,text:rows+'\nA,12',version:file.version,confirmed:true})
  const early=await settled(j=>j.id===first.id&&j.runs[0]?.workVersion===changed.version)
  assert.equal(early.runs.length,2)
  assert.equal(early.nextAt,at)
  assert.ok(early.runs[0].trace.some(t=>t.includes('提前复查')))
  assert.equal((await api('live',{op:'create',key,input})).replayed,true)
  await p.close()
  assert.equal(ctx.pages().length,0)
  const left=Date.now()
  assert.ok(instant-left>=12000,'时刻离得过近，无法验证关闭页面后的自主执行')
  console.log('PASS 首次检查和文件更新共两轮，约定复查仍为',at,'最后一次请求后关闭全部页面。')
  await wait(instant+7500-left)
  assert.equal(ctx.pages().length,0)
  const {jobs}=await api('live')
  assert.equal(jobs.length,1)
  const job=jobs[0]
  assert.equal(job.status,'active')
  assert.equal(job.runs.length,3)
  assert.equal(job.runs[0].workVersion,changed.version)
  assert.deepEqual(job.runs[0].changes,[])
  assert.ok(!job.runs[0].trace.some(t=>t.includes('提前复查')))
  assert.equal(job.nextAt,new Date(instant+7*86400000).toISOString())
  const lag=Date.parse(job.runs[0].at)-instant
  assert.ok(lag>=0&&lag<7500,'不能提前或漏掉本轮')
  console.log('PASS 无页面、无轮询',Date.now()-left,'ms。触发延迟',lag,'ms。下次为',job.nextAt)
})
