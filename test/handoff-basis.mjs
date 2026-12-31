// The two departments are disposable accounts on the in-process test API.
// Each uses a separate browser profile. No vendor, model or real team is contacted.
import assert from 'node:assert/strict'
import {setTimeout as wait} from 'node:timers/promises'

export async function checkHandoffBasis(client,base,errors,pool){
  const sales=await client(),legal=await client(),buyer=await client()
  await sales.login({op:'create',actor:'lin',name:'复核轮次隔离',label:'销售模拟设备'})
  for(const [actor,person] of [['legal',legal],['buyer',buyer]]){
    const {code}=await sales.api('team',{op:'invite',actor})
    await person.login({op:'join',code,label:'模拟岗位设备'})
  }
  const name='私有成本依据.csv',goal='核查两条产线机械臂换新成本和维保风险'
  const sheet=cost=>[
    '产线,设备,新机报价(元),旧机残值(元),安装调试费(元),切换停机损失(元),月停机损失(元),月维护费(元),新机月停机损失(元),新机月维护费(元),报价有效至',
    '一线,东仓机械臂 AZ-071,'+cost+',24000,8000,4000,6800,2200,1600,900,2099-03-17',
    '二线,西仓机械臂 BX-271,85190,23210,8200,4800,6800,2200,1600,900,2099-12-15'
  ].join('\n')
  const {file}=await sales.api('studio/files',{op:'new',name,text:sheet(72640)})
  const input={goal,notes:'',urls:[],query:'',workFile:{name,version:file.version,confirmed:true},onFileChange:false,everyMinutes:1440}
  const {createdId:id}=await sales.api('live',{op:'create',input,key:crypto.randomUUID()})
  const current=async()=> (await sales.api('live')).jobs.find(j=>j.id===id)
  const until=async(check,label)=>{
    for(let n=0;n<140;n++){
      const result=await check()
      if(result)return result
      await wait(100)
    }
    throw Error(label+' 未完成')
  }
  const settled=()=>until(async()=>{
    const job=await current()
    assert(job&&!['failed','revoked'].includes(job.status),'测试用本岗工作文件未能按授权读取')
    if(job?.status==='active')return job
  },'本岗调查')
  const initial=await settled()
  const initialReport=JSON.stringify(initial.runs[0])
  for(const key of ['AZ-071','BX-271','72640','85190'])assert(initialReport.includes(key),key)
  const preview=(await sales.handoff({op:'preview',job:id,revision:initial.rev,recipient:'legal',hours:1,
    question:'请核对设备换新验收及维保条款，是否需要签署补充协议？',excerpt:''})).preview
  const stamp=t=>({id:t.id,rev:t.rev})
  const issue=(await sales.handoff({op:'send',...stamp(preview),confirmed:true})).tickets[0]
  const visible=async()=> (await sales.handoff()).tickets.find(t=>t.id===issue.id)
  const page=await sales.context.newPage(),other=await legal.context.newPage()
  for(const p of [page,other]){
    p.setDefaultTimeout(10000)
    p.on('pageerror',e=>errors.push(e.message))
  }
  const ticket=base+'/#/handoff?ticket='+issue.id
  const limit=async()=>{
    const inbound=await legal.handoff()
    assert.equal(inbound.tickets.length,1)
    const received=inbound.tickets[0]
    assert.equal(received.question,preview.question)
    assert.equal(received.excerpt,'')
    assert.deepEqual(Object.keys(received).sort(),['id','rev','sender','recipient','status','question','excerpt','reply','expires','updated'].sort())
    for(const payload of [inbound,await legal.api('today'),await other.locator('body').innerText()]){
      const encoded=JSON.stringify(payload)
      for(const secret of [id,goal,name,'AZ-071','BX-271','72640','72,640','85190','85,190',file.version,'runAt','checked='])
        assert(!encoded.includes(secret),'接收岗位不能查看私有依据 '+secret)
    }
    assert.deepEqual((await buyer.handoff()).tickets,[])
    await legal.api('live/handoffs/replies?job='+id,undefined,404)
    await buyer.api('live/handoffs/replies?job='+id,undefined,404)
  }
  const click=(p,name)=>p.getByRole('button',{name,exact:true}).click()
  await other.goto(ticket)
  await other.locator('.ho-tag.pending').waitFor()
  await limit()
  await click(other,'受理核查')
  await other.getByLabel('可披露的核查意见').fill('保修条款仍需双方书面确认，不代表已批准采购。')
  await click(other,'预览答复')
  assert.equal((await visible()).reply,'')
  await click(other,'确认答复')
  await other.locator('.ho-tag.answered').waitFor()
  const reviewed=await until(async()=>{
    const t=await visible()
    if(t?.review?.state==='done')return t
  },'销售复核')
  const basis=(await settled()).runs[0]
  assert.equal(basis.workVersion,file.version)
  assert.notEqual(basis.at,initial.runs[0].at)
  await limit()
  const {file:changed}=await sales.api('studio/files',{op:'edit',name,version:file.version,confirmed:true,text:sheet(169730)})
  const run=async op=>sales.api('live',{op,...stamp(await current())})
  await run('run')
  const updated=await settled()
  assert.equal(updated.runs[0].workVersion,changed.version)
  assert.equal(updated.runs[1].at,basis.at)
  assert.notEqual(updated.runs[0].at,basis.at)
  await page.goto(ticket)
  const item=page.locator('.ho-item[aria-current=true]')
  await item.locator('.ho-review.done').waitFor()
  assert.equal(reviewed.review.check,'authorization')
  assert.match(await item.locator('.ho-review').innerText(),/签署记录.*审批凭证/)
  assert.equal(await item.getByRole('link',{name:'回到原职责'}).getAttribute('href'),'#/live?job='+id)
  assert.equal(reviewed.review.runAt,basis.at,'复核必须能定位实际采用的一轮，不能以复核完成时间或本岗最新资料代替')
  const href='#/live?job='+id+'&checked='+Date.parse(basis.at)
  const link=page.getByRole('link',{name:'查看本次依据',exact:true})
  assert.equal(await link.getAttribute('href'),href)
  assert.equal(await other.getByRole('link',{name:'查看本次依据'}).count(),0)
  assert(await item.evaluate(n=>n.clientWidth+1>=n.scrollWidth))
  await link.press('Enter')
  const report=page.getByRole('dialog',{name:'调查记录'})
  await report.waitFor()
  const readBasis=async()=>{
    const analysis=report.locator('.live-analysis').first()
    if(!await analysis.evaluate(n=>n.open))await analysis.locator(':scope > summary').click()
    const evidence=report.locator('.live-evidence')
    if(!await evidence.evaluate(n=>n.open))await evidence.locator(':scope > summary').click()
    await report.locator('.live-source summary').first().click()
    const raw=await report.locator('.live-source-body blockquote').first().innerText()
    assert.equal(raw,basis.evidence[0].excerpt)
    assert.match(raw,/72,?640/)
    assert.doesNotMatch(raw,/169,?730/)
    assert((await report.innerText()).includes(file.version.slice(0,8)))
    assert(!(await report.innerText()).includes(reviewed.reply))
  }
  await readBasis()
  await report.getByRole('button',{name:'关闭'}).click()
  const assist=page.locator('.nb-panel details').filter({hasText:'请其他岗位协助'})
  if(!await assist.evaluate(n=>n.open))await assist.locator(':scope > summary').click()
  const replies=assist.locator('details')
  if(!await replies.evaluate(n=>n.open))await replies.locator(':scope > summary').click()
  assert.equal(await link.getAttribute('href'),href)
  await link.click()
  await report.waitFor()
  await readBasis()
  await report.getByRole('button',{name:'关闭'}).click()
  await run('pause')
  await page.goto(ticket)
  await page.locator('.ho-review').getByText(/原职责已暂停/).waitFor()
  assert.equal(await link.count(),0)
  await run('resume')
  await settled()
  await click(page,'刷新')
  await link.waitFor()
  assert.equal(await link.getAttribute('href'),href)
  await limit()

  // Exercise the ordinary ten-run retention window, never point to the
  // latest quote when the older evidence has fallen out of that window.
  let history=await settled()
  for(let i=0;i<10&&history.runs.some(r=>r.at===basis.at);i++){
    await run('run')
    history=await settled()
  }
  assert.equal(history.runs.length,10)
  assert.equal(history.runs.some(r=>r.at===basis.at),false)
  const removed=(await visible()).review
  assert.equal(removed.runAt,undefined)
  assert.equal(removed.basisUnavailable,'missing')
  await click(page,'刷新')
  await page.locator('.ho-review').getByText(/已不在最近 10 轮/).waitFor()
  assert.equal(await link.count(),0)
  await page.goto(base+'/'+href)
  await page.getByText(/这次复查已不在可查看的记录中/).waitFor()
  assert.equal(await report.count(),0)
  await limit()

  // Synthetic migration and deadline fixtures in the disposable cluster.
  // An older marker is never silently attached to the current report.
  await pool.query("UPDATE live_handoffs SET review=review-'runAt' WHERE id=$1",[issue.id])
  await page.goto(ticket)
  await page.locator('.ho-review').getByText(/旧记录未标明依据轮次/).waitFor()
  assert.equal(await link.count(),0)
  await pool.query("UPDATE live_handoffs SET expires=clock_timestamp()+interval '2 seconds' WHERE id=$1",[issue.id])
  await Promise.all([click(page,'刷新'),click(other,'刷新')])
  await Promise.all([page,other].map(async p=>{
    await p.locator('.ho-item').waitFor({state:'detached'})
    assert(!(await p.locator('body').innerText()).includes(reviewed.reply))
    assert.equal(await p.locator('.ho-review').count(),0)
  }))
  assert.equal(await visible(),undefined)
  assert.deepEqual((await legal.handoff()).tickets,[])
  assert.deepEqual((await sales.api('live/handoffs/replies?job='+id)).tickets,[])
  await page.close()
  await other.close()
  console.log('PASS 仅发起岗位可跳至复核实际使用的多机报价。换价、暂停、恢复、旧轮清理、老工单及到期均不借用最新依据')
}
