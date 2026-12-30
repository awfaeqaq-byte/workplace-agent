// Shift only the advertised server time, never the actual consent or retention
// deadline. All input is synthetic text. No microphone, account or call.
import assert from 'node:assert/strict'
import {withTestWorkbench} from './meeting-server.mjs'

await withTestWorkbench(async({p,ctx,root,btn,api})=>{
  let remaining=4*3600_000,ends=0
  await p.route('**/v1/meetings',async route=>{
    const req=route.request()
    if(req.method()==='GET'){
      const response=await route.fetch(),data=await response.json()
      if(data.room?.state==='listening'){
        assert.ok(Number.isFinite(data.serverTime))
        assert.ok(response.headers()['cache-control'].includes('no-store'))
        data.serverTime=Date.parse(data.room.expires)-remaining
      }
      return route.fulfill({response,json:data})
    }
    if(req.method()==='POST'&&req.postDataJSON()?.op==='end'){
      ends++
      const response=await route.fetch()
      assert.equal(response.status(),200)
      if(ends===1)return route.abort('failed')
      return route.fulfill({response})
    }
    return route.continue()
  })
  await p.goto(root+'/#/meeting-desk')
  await p.getByRole('button',{name:/只用字幕/}).click()
  await p.getByLabel(/我已获准将本场/).check()
  await btn('邀请入会').click()
  const raw='李工：我明天下午三点核对合同。采购风险尚未排除。'
  await p.getByLabel('追加定稿字幕').fill(raw)
  await btn('送入本场').click()
  await p.locator('.mc-lines').getByText(/采购风险/).waitFor()
  await p.getByLabel('追加定稿字幕').fill('未发送的草稿')
  remaining=240_000
  await btn('刷新进度').click()
  await p.getByRole('alert').filter({hasText:/到期前 1 分钟自动收尾/}).waitFor()
  const {room}=await api('meetings')
  const other=await ctx.newPage()
  await other.goto(root+'/#/meeting-desk')
  const hold=await other.evaluateHandle(id=>new Promise(start=>{
    navigator.locks.request('nexus-meeting-audio-'+id,()=>new Promise(done=>start(()=>done())))
  }),room.id)
  remaining=55_000
  await btn('刷新进度').click()
  await p.getByRole('alert').filter({hasText:/另一标签页/}).waitFor()
  assert.equal(ends,0)
  assert.equal((await api('meetings')).room.state,'listening')
  await hold.evaluate(release=>release())
  await other.close()
  await p.evaluate(()=>window.dispatchEvent(new Event('online')))
  await p.getByText(/已自动结束听会/).waitFor()
  assert.equal(ends,2)
  assert.equal(await p.getByLabel('会议原文',{exact:true}).inputValue(),raw)
  assert.equal(await p.getByLabel('未发送的字幕',{exact:true}).inputValue(),'未发送的草稿')
  await api('meetings/transcript/'+room.id,undefined,409)
  assert.equal((await api('meetings')).room.rev,room.rev+1)
  assert.equal((await api('meetings/archive')).records.length,0)
  console.log('PASS 到期预警 · 尊重采集锁 · 自动收尾和回执重试 · 未送入草稿留在本页 · 不自动归档')

  remaining=240_000
  await p.getByLabel(/我已获准将本场/).check()
  await btn('邀请入会').click()
  await p.getByLabel('追加定稿字幕').fill('张明：今天的内容撤回。')
  await btn('送入本场').click()
  await p.locator('.mc-lines').getByText(/今天的内容/).waitFor()
  await btn('撤销会议授权').click()
  remaining=25_000
  await btn('刷新进度').click()
  await p.getByRole('alert').filter({hasText:/到期/}).waitFor()
  await btn('确认撤销并暂停提醒').click()
  await btn('邀请入会').waitFor()
  assert.equal((await api('meetings')).room.state,'revoked')
  assert.equal(ends,2)
  assert.equal(await p.getByLabel('会议原文',{exact:true}).inputValue(),raw)
  assert.equal(await p.getByLabel('未发送的字幕',{exact:true}).count(),0)

  await p.getByRole('button',{name:/独立入会/}).click()
  await p.getByLabel(/结束时生成本机纪要/).uncheck()
  await p.getByLabel(/我已获准将本场/).check()
  await btn('邀请入会').click()
  await p.getByLabel('追加定稿字幕').fill('李工：这段话只做实时转写。')
  await btn('送入本场').click()
  await p.locator('.mc-lines').getByText(/只做实时转写/).waitFor()
  await btn('刷新进度').click()
  await p.getByRole('alert').filter({hasText:/到期后清空本场暂存/}).waitFor()
  assert.equal(ends,2)
  assert.equal((await api('meetings')).room.state,'listening')
  await btn('撤销会议授权').click()
  await btn('确认撤销并暂停提醒').click()
  await btn('邀请入会').waitFor()
  assert.equal(await p.getByLabel('会议原文',{exact:true}).inputValue(),raw)
  assert.equal((await api('meetings/archive')).records.length,0)
  console.log('PASS 未确认的撤销不被倒计时覆盖 · 仅实时转写场次不生成纪要')
})
