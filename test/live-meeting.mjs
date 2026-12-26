// Run against a local build: NEXUS_PORT=4321 node test/live-meeting.mjs
// Real UI, session, worker and database. Speech is a text-only test double.
import assert from 'node:assert/strict'
import {setTimeout as wait} from 'node:timers/promises'
import {chromium} from 'playwright'

const port=Number(process.env.NEXUS_PORT||4321)
assert.ok(Number.isInteger(port)&&port>=1024&&port<=65535)
const base='http://127.0.0.1:'+port
const browser=await chromium.launch({channel:'chrome'}).catch(()=>chromium.launch())
const ctx=await browser.newContext({
  locale:'zh-CN',timezoneId:'Asia/Shanghai',viewport:{width:1440,height:1000},
  permissions:[],serviceWorkers:'block',
})
const page=await ctx.newPage()
const errors=[],external=[],mutations=[]
const button=name=>page.getByRole('button',{name,exact:true})
const legal=page.locator('.meet-card').filter({hasText:'核对合同'})
const sales=page.locator('.meet-card').filter({hasText:'回复客户'})
let revision,submittedNotes,createdId

async function jobs(){
  const r=await ctx.request.get(base+'/v1/live',{headers:{'x-session-revision':String(revision)},maxRedirects:0})
  assert.equal(r.status(),200)
  return (await r.json()).jobs
}
async function active(){
  const until=Date.now()+120000
  while(Date.now()<until){
    const job=(await jobs()).find(j=>j.id===createdId)
    if(job?.status==='failed')throw Error('首轮调查失败：'+job.error)
    if(job?.status==='active'&&job.runs.length)return job
    await wait(400)
  }
  throw Error('会议职责未按时完成首轮调查。')
}
async function cleanup(){
  if(!revision||!submittedNotes)return
  // The exact evidence includes a fresh per-meeting UUID. A failed response
  // may leave a committed job whose id was not yet observed in the browser.
  for(let attempt=0;attempt<4;attempt++){
    const job=(await jobs()).find(j=>j.notes===submittedNotes&&(!createdId||j.id===createdId))
    if(!job)return
    const r=await ctx.request.post(base+'/v1/live',{
      headers:{'x-session-revision':String(revision)},maxRedirects:0,
      data:{op:'delete',id:job.id,rev:job.rev},
    })
    if(r.status()===409){await wait(250);continue}
    assert.equal(r.status(),200)
    assert.ok(!(await jobs()).some(j=>j.id===job.id))
    return
  }
  throw Error('测试职责仍在变更，清理时未取得可用版本。')
}
async function draft(time){
  await legal.getByRole('button',{name:'核对并跟进'}).click()
  const proceed=button('继续到职责草稿')
  assert.ok(await proceed.isDisabled(),'核对许可之前不得转交')
  await page.locator('.meet-allow input').check()
  await proceed.click()
  await button('开始调查').waitFor()
  assert.equal(await page.inputValue('#lv-review'),time)
  assert.equal(await page.inputValue('#lv-urls'),'')
  assert.equal(await page.inputValue('#lv-query'),'')
  const notes=await page.inputValue('#lv-notes')
  assert.match(notes,/^会议跟进 [\da-f-]+\//)
  assert.match(notes,/许宁/)
  assert.match(notes,/核对合同/)
  assert.doesNotMatch(notes,/回复客户|先别往外发/,'不得转交另一条候选的原文')
  return notes
}

try{
  // No microphone permissions or network-based recognizer, even if installed.
  await ctx.addInitScript(()=>{
    window.meetingMicStarts=0
    class FakeSpeech{
      start(){window.meetingMicStarts++;window.fakeSpeech=this}
      abort(){window.fakeSpeech=null}
    }
    for(const name of ['SpeechRecognition','webkitSpeechRecognition']){
      Object.defineProperty(window,name,{configurable:true,value:FakeSpeech})
    }
  })
  await ctx.route('**/*',route=>{
    const req=route.request()
    if(new URL(req.url()).origin!==base){external.push(new URL(req.url()).origin);return route.abort()}
    if(req.url()===base+'/v1/live'&&req.method()==='POST'){
      const cmd=req.postDataJSON()
      mutations.push(cmd.op)
      if(cmd.op==='create'&&(cmd.input.urls.length||cmd.input.query||cmd.input.feed))return route.abort()
    }
    return route.continue()
  })
  page.on('pageerror',e=>errors.push(e.message))
  const session=await ctx.request.get(base+'/v1/session',{maxRedirects:0})
  assert.equal(session.status(),200)
  revision=(await session.json()).rev
  assert.deepEqual(await jobs(),[],'测试需要全新会话')
  await page.goto(base+'/#/meeting-desk')
  const year=new Date().getUTCFullYear()+1
  const day=year+'-10-13',tomorrow=year+'-10-14'
  const first=tomorrow+'T15:00'
  await page.getByLabel('会议日期').fill(day)
  await page.locator('.meet-transcript').fill('许宁：我来核对合同，明天下午三点前给林岚意见。\n林岚：收到意见后我来回复客户，先别往外发。')
  await sales.getByText('承诺',{exact:true}).waitFor()
  assert.match(await sales.innerText(),/收到意见后/)
  assert.match(await legal.innerText(),/15:00/)
  const notes=await draft(first)
  assert.deepEqual(await jobs(),[],'转成草稿不得自动创建职责')
  assert.deepEqual(mutations,[])
  submittedNotes=notes
  await button('开始调查').click()
  await page.locator('.live-current').waitFor()
  const created=(await jobs()).filter(j=>j.notes===notes)
  assert.equal(created.length,1)
  createdId=created[0].id
  const done=await active()
  assert.equal(done.reviewAt,new Date(first+':00+08:00').toISOString())
  console.log('已确认首个职责，原时间 15:00，完成首轮调查。')

  // Stay in the same tab. Unfinished candidates must survive the detour.
  await page.evaluate(()=>{location.hash='/meeting-desk'})
  await button('暂停原职责').waitFor()
  assert.equal(await page.locator('.meet-card').count(),2)
  assert.equal(await sales.getByRole('button',{name:'核对并跟进'}).count(),1)
  assert.equal(await legal.locator('a').getAttribute('href'),'#/live?job='+createdId)
  await button('浏览器听写（可能联网）').click()
  await page.getByText(/浏览器可能把音频发送给其语音识别服务商处理/).waitFor()
  assert.equal(await page.evaluate(()=>window.meetingMicStarts),0)
  await button('已获许可并同意，开始听写').click()
  assert.equal(await page.evaluate(()=>window.meetingMicStarts),1)
  await page.evaluate(()=>{
    const result={resultIndex:0,results:[{0:{transcript:'许宁：更正一下，明天下午两点前给。'},isFinal:true}]}
    window.fakeSpeech.onresult(result)
    window.fakeSpeech.onresult(result)
  })
  await button('停止听写').click()
  assert.equal(await page.evaluate(()=>window.fakeSpeech),null)
  await legal.getByText('已更正',{exact:true}).waitFor()
  assert.equal(await legal.locator('blockquote').count(),2,'同句重复回调不可重复写入')
  assert.match(await legal.innerText(),/14:00/)
  assert.match(await legal.innerText(),/原职责仍在运行/)
  await page.screenshot({path:'.local/agency-check/meeting.png',fullPage:true,animations:'disabled'})
  await button('暂停原职责').click()
  const before=(await jobs()).find(j=>j.id===createdId)
  assert.equal(before.status,'active')
  assert.equal(before.reviewAt,done.reviewAt)
  assert.deepEqual(mutations,['create'],'更正和打开确认框不能改写原职责')
  await button('确认暂停').click()
  await legal.getByText('原职责已停止',{exact:true}).waitFor()
  const paused=(await jobs()).find(j=>j.id===createdId)
  assert.equal(paused.status,'paused')
  assert.equal(paused.nextAt,null)
  const amended=await draft(tomorrow+'T14:00')
  assert.match(amended,/三点前/)
  assert.match(amended,/两点前/)
  assert.deepEqual(mutations,['create','pause'])
  assert.equal((await jobs()).length,1,'新时间仍为草稿，不得产生第二个职责')
  assert.deepEqual(errors,[])
  assert.deepEqual(external,[])
  console.log('已保留其他候选。更正至 14:00 后，经确认暂停原职责，新时间仅写入草稿。')
}finally{
  try{
    await page.close().catch(()=>{})
    await cleanup()
  }finally{await browser.close()}
}
