// Against a server started from this repository: NEXUS_PORT=4321 node test/live-feed.mjs
// No "run" command: the page is already blank when every CSV change occurs.
import assert from 'node:assert/strict'
import {lstat,mkdir,open,unlink} from 'node:fs/promises'
import {dirname,join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {setTimeout as wait} from 'node:timers/promises'
import {chromium} from 'playwright'

const port=Number(process.env.NEXUS_PORT||4321)
assert.ok(Number.isInteger(port)&&port>=1024&&port<=65535)
const base='http://127.0.0.1:'+port
const goal='监测产线良品率低于95%'
const directory=fileURLToPath(new URL('../.local/feeds',import.meta.url))
const browser=await chromium.launch({channel:'chrome'}).catch(()=>chromium.launch())
const ctx=await browser.newContext({locale:'zh-CN',serviceWorkers:'block'})
const page=await ctx.newPage()
const errors=[],external=[],writes=[]
let revision,id,filename,file,submitted=false

async function request(path='live',command){
  const options={headers:{'x-session-revision':String(revision)},timeout:10000,maxRedirects:0}
  const response=command?await ctx.request.post(base+'/v1/'+path,{...options,data:command}):
    await ctx.request.get(base+'/v1/'+path,options)
  if(response.status()===409&&command?.op==='delete')return null
  assert.equal(response.status(),200,'请求失败 '+path+' '+response.status())
  return response.json()
}
async function current(){
  const {jobs}=await request()
  const job=jobs.find(j=>j.id===id)
  assert.ok(job,'未找到本次测试职责')
  return job
}
async function change(job,action){
  const {jobs}=await request('live',{...action,id:job.id,rev:job.rev})
  return jobs.find(j=>j.id===job.id)
}

async function reading(value,previous){
  const end=Date.now()+70_000
  let job
  while(Date.now()<end){
    job=await current()
    const latest=job.runs[0]
    if(job.status==='active'&&latest&&latest.at!==previous?.at&&
      latest.metrics.some(m=>m.label.includes('良品率')&&m.unit==='%'&&m.value===value)){
      assert.ok(latest.evidence[0].excerpt.includes(value+'%'))
      if(previous)assert.notEqual(latest.evidence[0].digest,previous.evidence[0].digest)
      return job
    }
    // Missing CSV can fail the first scheduled check before the file exists.
    await wait(450)
  }
  throw Error('70 秒内未读到 '+value+'% 的新一轮结果，状态 '+job?.status+' '+(job?.error??''))
}

// Always write via the original exclusively-created descriptor. Never reopen,
// replace or unlink an existing path, including a substituted link or file.
async function owned(){
  const [entry,handle]=await Promise.all([lstat(filename,{bigint:true}),file.stat({bigint:true})])
  assert.ok(entry.isFile()&&entry.nlink===1n&&entry.dev===handle.dev&&entry.ino===handle.ino,
    '测试文件已被替换或链接，拒绝写入或删除')
}
async function append(text){
  await owned()
  await file.appendFile(text,'utf8')
  await file.sync()
}
async function cleanup(){
  if(!submitted)return
  // This context started empty. If the create response was interrupted, only
  // consider an exact match for the single synthetic duty in that context.
  for(let n=0;n<5;n++){
    const {jobs}=await request()
    const mine=jobs.filter(j=>j.goal===goal&&j.feed&&!j.notes&&!j.urls.length&&!j.query&&(!id||j.id===id))
    if(!mine.length)return
    assert.equal(mine.length,1,'无法唯一确认测试职责，跳过清理')
    const job=mine[0]
    const result=await request('live',{op:'delete',id:job.id,rev:job.rev})
    if(result){assert.ok(!result.jobs.some(j=>j.id===job.id));return}
    await wait(250)
  }
  throw Error('清理时未取得本次职责的最新版本')
}

try{
  page.on('pageerror',e=>errors.push(e.message))
  await ctx.route('**/*',route=>{
    const req=route.request()
    if(new URL(req.url()).origin!==base){external.push(new URL(req.url()).origin);return route.abort()}
    if(req.method()==='POST'&&req.url()===base+'/v1/live'){
      const cmd=req.postDataJSON()
      writes.push(cmd.op)
      if(cmd.op!=='create'||cmd.input.goal!==goal||!cmd.input.feed||cmd.input.urls.length||cmd.input.query||cmd.input.notes)
        return route.abort()
    }
    return route.continue()
  })
  const session=await ctx.request.get(base+'/v1/session',{maxRedirects:0})
  assert.equal(session.status(),200)
  revision=(await session.json()).rev
  assert.deepEqual((await request()).jobs,[],'测试需要全新会话')
  await page.goto(base+'/#/live')
  await page.locator('#lv-goal').fill(goal)
  await page.getByRole('checkbox',{name:'持续读取本机文件'}).check()
  await page.getByRole('checkbox',{name:'文件更新时提前复查'}).check()
  await page.locator('#lv-minutes').fill('1440')
  submitted=true
  await page.getByRole('button',{name:'开始调查',exact:true}).click()
  await page.locator('.live-feed code').waitFor()
  const {jobs}=await request()
  assert.equal(jobs.length,1)
  const initial=jobs[0]
  id=initial.id
  assert.match(id,/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/)
  assert.equal(initial.goal,goal)
  assert.equal(initial.feed,true)
  assert.equal(initial.onFileChange,true)
  assert.equal(initial.everyMinutes,1440)
  assert.equal(await page.innerText('.live-feed code'),'.local/feeds/'+id+'.csv')
  await page.goto('about:blank')
  assert.deepEqual(writes,['create'])

  for(const dir of [dirname(directory),directory]){
    await mkdir(dir,{recursive:true,mode:0o700})
    assert.ok((await lstat(dir)).isDirectory(),'拒绝通过目录链接写入')
  }
  filename=join(directory,id+'.csv')
  file=await open(filename,'wx',0o600)
  await append('日期,产线,良品率\n2026-12-01,A01,98.8%\n2026-12-02,A01,99.1%\n')
  const normal=await reading(99.1)
  assert.ok(!normal.book?.cases.some(c=>c.state==='suggested'))
  assert.ok(Date.parse(normal.nextAt)>Date.now()+70_000,'常规复查不应落在本轮测试时间内')
  console.log('页面已经离开，首轮读取正常良品率 99.1%。')

  await append('2026-12-03,A01,91.3%\n')
  const low=await reading(91.3,normal.runs[0])
  const run=low.runs[0]
  assert.ok(Date.parse(run.at)<Date.parse(normal.nextAt),'异常应在原定周期前发现')
  assert.match(run.attention?.text??'',/良品率/)
  assert.match(run.attention.text,/91\.3%/)
  const candidate=low.book?.cases.find(c=>c.state==='suggested'&&c.origin===run.signal)
  assert.ok(candidate,'异常应生成可接受的跟进候选')
  const badges=await request('live/badges')
  assert.ok(badges.some(b=>b.id===id&&b.at===run.attention.at),'应向当前身份提示异常')
  const accepted=await change(low,{op:'case',key:candidate.key,action:'accept'})
  const progress=job=>job.book?.cases.find(c=>c.key===candidate.key)?.state
  assert.equal(progress(accepted),'tracking')
  console.log('文件变更触发复查，良品率 91.3% 产生提醒，已接受跟进。')

  await append('2026-12-04,A01,97.8%\n')
  const recovered=await reading(97.8,run)
  assert.ok(Date.parse(recovered.runs[0].at)<Date.parse(accepted.nextAt))
  assert.equal(progress(recovered),'tracking','指标恢复不能代替本人确认完成')
  const paused=await change(recovered,{op:'pause'})
  assert.equal(paused.status,'paused')
  assert.equal(paused.nextAt,null)
  await append('2026-12-05,A01,82.5%\n')
  // Cover the ten-second cooldown plus a polling margin.
  for(let n=0;n<15;n++){
    await wait(1000)
    const after=await current()
    assert.equal(after.status,'paused')
    assert.equal(after.runs[0].at,paused.runs[0].at)
    assert.equal(after.book.checks,paused.book.checks)
  }
  assert.deepEqual(errors,[])
  assert.deepEqual(external,[])
  console.log('恢复至 97.8% 后跟进仍保留，暂停后的文件更新没有触发复查。')
}finally{
  try{
    await page.close().catch(()=>{})
    await cleanup()
  }finally{
    try{
      if(file){
        try{await owned();await unlink(filename)}
        finally{await file.close()}
      }
    }finally{await browser.close()}
  }
}
