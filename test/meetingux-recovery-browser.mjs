// Disposable local workspace. Simulate both a lost acknowledgement and an
// undelivered write, then check the actual archive and requests independently.
import assert from 'node:assert/strict'
import {withTestWorkbench} from './meeting-server.mjs'

await withTestWorkbench(async({p,root,api,btn,clip})=>{
  const raw='许宁：我明天下午三点核对库存。'
  const text=p.getByLabel('会议原文',{exact:true})
  const pick=p.locator('.meet-card input[type=checkbox]')
  const save=async()=>{
    await btn('保存到本机').click()
    await btn('确认保存纪要').click()
  }
  const writes=[],reads=[],ack=Promise.withResolvers()
  let mismatch=true
  await p.route('**/v1/meetings/archive**',async route=>{
    const request=route.request()
    if(request.method()==='POST'){
      writes.push(request.postDataJSON())
      if(writes.length===1){
        assert.equal((await route.fetch({maxRedirects:0})).status(),200)
        await ack.promise
        return route.abort()
      }
      if(writes.length===2)return route.abort()
    }else{
      reads.push(request.url())
      if(mismatch){
        mismatch=false
        const result=await (await route.fetch({maxRedirects:0})).json()
        return route.fulfill({json:{...result,content:'不相符的存档'}})
      }
    }
    await route.continue()
  })
  await p.goto(root+'/#/meeting-desk')
  await text.fill(raw)
  await pick.check()
  await btn('生成会议纪要').click()
  await btn('改标题和补充').click()
  await p.getByLabel('纪要标题').fill('交付复盘')
  await p.getByLabel('我的补充').fill('提货前再核对')
  await btn('收起编辑').click()
  await save()
  try{
    await btn('正在保存').waitFor()
    assert.ok(await btn('新建会后记录').isDisabled())
  }finally{ack.resolve()}
  await btn('核对保存结果').waitFor()
  await btn('新建会后记录').click()
  await btn('取消').click()
  assert.equal(await text.inputValue(),raw)
  await btn('新建会后记录').click()
  await btn('保留本场并新建').click()
  assert.equal(await text.inputValue(),'')
  assert.equal(await pick.count(),0)
  await text.fill('张明：会议决定分批交付。')
  await btn('切到本场核对').click()
  assert.equal(await text.inputValue(),raw)
  assert.ok(await pick.isChecked())
  const minutes=p.locator('.mm').filter({hasText:'交付复盘'})
  await minutes.getByText('提货前再核对',{exact:true}).waitFor()
  await p.setViewportSize({width:360,height:820})
  const verify=btn('核对保存结果')
  await verify.click()
  await minutes.getByText(/内容不一致/).waitFor()
  assert.equal(await btn('已保存到本机').count(),0)
  await minutes.getByRole('button',{name:'改标题和补充'}).click()
  const notes=minutes.getByLabel('我的补充')
  await notes.fill('追加一条更正')
  await verify.click()
  await minutes.getByText(/已保存此前版本/).waitFor()
  assert.equal(await notes.inputValue(),'追加一条更正')
  assert.equal(await btn('已保存到本机').count(),0)
  await notes.fill('提货前再核对')
  await btn('已保存到本机').waitFor()
  assert.equal(writes.length,1)
  assert.deepEqual(reads,Array(2).fill(root+'/v1/meetings/archive/'+writes[0].id))
  assert.ok(await minutes.evaluate(n=>n.scrollWidth<=n.clientWidth+1))
  assert.equal((await api('meetings/archive')).records.length,1)
  await notes.fill('追加一条更正')
  await save()
  await verify.click()
  await minutes.getByText(/未查到这份纪要/).waitFor()
  assert.equal(writes.length,2)
  await save()
  await btn('已保存到本机').waitFor()
  assert.equal(writes.length,3)
  assert.notEqual(writes[0].id,writes[1].id)
  assert.deepEqual(writes[1],writes[2])
  assert.equal((await api('meetings/archive')).records.length,2)

  // A background refresh can invalidate an open editor. Keep the user's
  // wording while making them check the updated state before proceeding.
  const edit=p.getByRole('dialog',{name:'核对跟进内容'})
  const consent=edit.locator('.meet-allow input')
  const action=edit.getByLabel('跟进事项',{exact:true})
  const submit=btn('继续到职责草稿')
  await btn('核对已选').click()
  await action.fill('核对北区库存和实际到货量')
  await consent.check()
  assert.ok(await submit.isEnabled())
  const grant=Promise.withResolvers()
  await p.route('**/v1/meetings/followup',async route=>{
    const {notes}=route.request().postDataJSON()
    await grant.promise
    await route.fulfill({json:{notes:notes+'\n演练回执'}}).catch(()=>{})
  })
  const staged=p.waitForRequest('**/v1/meetings/followup')
  await submit.click()
  await staged
  await p.route('**/v1/live',r=>r.fulfill({status:503,json:{message:'离线演练'}}))
  await p.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')))
  const retry=edit.getByRole('button',{name:'重新核对职责'})
  try{await retry.waitFor()}finally{grant.resolve()}
  assert.ok(await submit.isDisabled())
  assert.ok(await consent.isDisabled())
  await clip('meetingux-retry',edit)
  await p.unroute('**/v1/live')
  await retry.click()
  await edit.getByRole('checkbox').waitFor()
  await p.waitForFunction(()=>!document.querySelector('.meet-allow input')?.disabled)
  assert.equal(await action.inputValue(),'核对北区库存和实际到货量')
  assert.equal(await consent.isChecked(),false)
  assert.ok(await submit.isDisabled())
  await consent.check()
  assert.ok(await submit.isEnabled())
  await p.keyboard.press('Escape')
  await btn('新建会后记录').click()
  await clip('meetingux-reset',p.getByRole('dialog',{name:'新建会后记录'}))
  await btn('清空并开始').click()
  assert.equal(await text.inputValue(),'')
  assert.equal(await minutes.count(),0)
  assert.equal((await api('live')).jobs.length,0)
  console.log('PASS 新建保留原文、私注、勾选与待核对编号 · 丢失回执后只读核对 · 拒绝错版 · 缺失后同号重试 · 断线保留跟进修改并重核权限 · 窄屏与显式清空')
})
