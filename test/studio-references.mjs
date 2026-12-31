// Confirmed request to an isolated loopback protocol peer with a fixed reply.
// The public-page and computed references below are a UI fixture only.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {withTestWorkbench} from './meeting-server.mjs'
import {launchPeer} from './studio-servers.mjs'
import {nxSelectOption} from './nexus-select.mjs'


for(const key of Object.keys(process.env))if(key.startsWith('NEXUS_')&&key!=='NEXUS_UI_DIR')delete process.env[key]
const peer=await launchPeer()
peer.setMode('review')
try{await withTestWorkbench(async({p,root,btn,api,out})=>{
  const response=p.locator('.st-response')
  const cite=btn('核对依据 · 本次资料').first()
  const dialog=p.getByRole('dialog')
  const note='周五 B 仓确认 24 套，另 6 套待核实。原文代号 蓝鲸'
  const source=p.getByLabel('本次资料',{exact:true})
  await p.goto(root+'/#/studio')
  await btn('核对交付承诺').click()
  await nxSelectOption(p.getByLabel('使用的引擎',{exact:true}),'lab')
  await source.fill(note)
  await btn('交给管家').click()
  await btn('仅本次允许').click()
  await response.waitFor()
  assert.equal(peer.prompts.length,1)
  assert.match(await response.innerText(),/24 套/)
  assert.doesNotMatch(await response.innerText(),/\[D\]|蓝鲸/)
  const url=p.url()
  assert.match(url,/studio\?run=/)
  assert.equal(await p.locator('.st-cite').count(),2)
  await cite.focus()
  await p.keyboard.press('Enter')
  await dialog.waitFor()
  assert.equal(await dialog.locator('blockquote').innerText(),note)
  await p.keyboard.press('Escape')
  assert.ok(await cite.evaluate(e=>document.activeElement===e))
  const ready=p.waitForEvent('download')
  await btn('下载结果').click()
  const dl=await ready
  const result=await readFile(await dl.path(),'utf8')
  assert.match(result,/\[D\] 本次资料 · 本次提供的资料/)
  assert.doesNotMatch(result,/蓝鲸/)
  await btn('存到工作区').click()
  await p.locator('.st-report').getByText(/已保存为 Nexus-/).waitFor()
  const state=await api('studio')
  assert.equal(state.files.length,1)
  assert.doesNotMatch(JSON.stringify(state),/蓝鲸/)
  assert.equal((await api('live')).jobs.length,0)
  await btn('返回委托').click()
  await source.fill('另一份未提交的资料 海星')
  await p.goto(url)
  await cite.click()
  assert.doesNotMatch(await dialog.innerText(),/海星|蓝鲸/)
  assert.match(await dialog.innerText(),/没有保留输入原文/)
  await p.keyboard.press('Escape')
  await p.reload()
  await cite.click()
  assert.doesNotMatch(await dialog.innerText(),/海星|蓝鲸/)
  await p.keyboard.press('Escape')
  // Replace this test-only read projection, never the database or the model.
  await p.route('**/v1/studio?*',async route=>{
    const http=await route.fetch()
    const actual=await http.json()
    const record=actual.runs[0]
    record.answer=['**已知事实**','','- 核实**需求 [D]**，差额 [C]。','- 另见供应方原文 [P1] 与需复查的 [P2]。',
      '## 下一步','2. 先确认可调拨量','4. 再核对承诺时间','','| 设备 | 数据 |','|:--|--:|','| 数量 | 6 套 |',
      '<a href="https://not-from-reader.example">不可点击</a>','![商业图片](https://not-from-reader.example/a.png)'].join('\n')
    record.computed='[{"合计":6}]'
    record.trace.unshift({tool:'research',status:'ok',title:'[P1] 供应方发货通知',at:record.started,detail:'周五可发货',source:'https://public.example.org/notice'})
    await route.fulfill({response:http,json:actual})
  })
  await p.reload()
  const web=btn('核对依据 · 网页 1')
  await web.waitFor()
  assert.deepEqual(await response.locator('h4').allTextContents(),['已知事实','下一步'])
  assert.equal(await response.locator('ul li').count(),2)
  assert.deepEqual(await response.locator('ol li').evaluateAll(rows=>rows.map(r=>r.value)),[2,4])
  assert.equal(await response.locator('table tbody tr td').last().innerText(),'6 套')
  assert.equal(await response.locator('strong .st-cite').count(),1)
  assert.equal(await response.locator('img,iframe,a').count(),0)
  assert.match(await response.innerText(),/不可点击/)
  assert.doesNotMatch(await response.innerText(),/\*\*已知事实|## 下一步/)
  for(const width of [1440,900,390,320]){
    await p.setViewportSize({width,height:width<700?770:940})
    if(width===390||width===1440)await response.screenshot({path:out+'/studio-formatted-'+width+'.png'})
    await web.click()
    assert.equal(await dialog.getByRole('link').getAttribute('href'),'https://public.example.org/notice')
    assert.match(await dialog.innerText(),/周五可发货/)
    assert.ok(await dialog.evaluate(n=>n.scrollWidth<=n.clientWidth+1))
    if(width===320)await dialog.screenshot({path:out+'/studio-reference-320.png'})
    await p.keyboard.press('Escape')
    await btn('核对依据 · 计算结果').click()
    assert.match(await dialog.locator('table').innerText(),/合计\s+6/)
    await p.keyboard.press('Escape')
    assert.equal(await response.locator('a').count(),0)
    assert.equal(await btn('核对依据 · 网页 2').count(),0)
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
  }
  assert.equal(peer.prompts.length,1)
  assert.equal(peer.calls.length,0)
  await p.unroute('**/v1/studio?*')
  await p.setViewportSize({width:1440,height:920})
  await p.getByRole('button',{name:/当前身份.*切换身份/}).click()
  await dialog.getByRole('button',{name:/林岚/}).click()
  await p.getByRole('button',{name:/当前身份 林岚/}).waitFor()
  await p.goto(url)
  await p.getByText('当前岗位找不到这条委托').waitFor()
  assert.equal(await p.locator('.st-cite').count(),0)
  assert.doesNotMatch(await p.locator('body').innerText(),/海星|蓝鲸|B 仓周五确认/)
  console.log('PASS 原文绑定本次未改表单，草稿切换、刷新、下载和服务端存档不串用。网页与结果投影通过 4 档尺寸，无外联。')
},{studioPeer:peer})}finally{await peer.close()}
