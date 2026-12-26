import assert from 'node:assert/strict'
import test from 'node:test'
import type {Ref,Thread,Turn} from '../shared/chat.ts'
import {comparisonAddress,comparisonDraft} from '../src/WebComparisonSources.ts'

const video='https://www.bilibili.com/video/BV11example1/'
const guide='https://docs.example.org/maintenance/3.12/release-notes.html'
const article=(url:string):Ref=>({id:'结果 2',title:'维护手册',quote:url+'\n停机检查传动装置。复核控制面板与传感器读数，登记设备编号。'})
function pair():Turn{
  const time=Date.parse('2026-01-01T02:03:04Z')
  return {key:'turn',created:new Date(time+5000).toISOString(),elapsed:250,workspace:'private-desk',
    text:'对比刚才看的两条',model:'本机浏览器',kind:'answer',desk:'general',title:'',output:'仅核对两段材料。',
    steps:[{title:'已并排核对两条已读内容',detail:'',web:{state:'verified',scope:'page',selected:2,canCompare:true,
      marker:'private-marker',epoch:1,comparison:[{rank:1,kind:'video',readAt:time},{rank:2,kind:'article',readAt:time+1000}]}}],
    refs:[{id:'结果 1',title:'机械臂维护',quote:video+'\n每周检查轴承磨损，观察电流变化，并记录测量温度。'},article(guide)]}
}
const view=(turn=pair()):Thread=>({id:'thread',rev:3,turns:[turn]})

test('对照转入调查 · 仅转入用户勾选的原网址，空白目标与周期，不复制资料或授权',async()=>{
  const old=view()
  const transfer=(urls:string[])=>comparisonDraft(old,structuredClone(old),old.turns[0],urls)
  for(const urls of [[guide],[video],[video,guide]]){
    const draft=await transfer(urls)
    assert.ok(draft)
    assert.deepEqual(draft,{goal:'',minutes:0,urls,cadenceNote:draft.cadenceNote})
    assert.match(draft.cadenceNote,/核对.*周期/)
  }
  for(const urls of [[],[guide,guide],[guide,video,guide],[guide,'https://example.org/'],[guide+'?']])
    assert.equal(await transfer(urls),undefined)
  // A streamed reply uses JS insertion order. Reading it through JSONB can
  // reorder nested object keys without changing the comparison receipt.
  const stored=JSON.parse(JSON.stringify(old),(_key,value)=>value&&typeof value==='object'&&!Array.isArray(value)?
    Object.fromEntries(Object.entries(value).reverse()):value)
  assert.deepEqual((await comparisonDraft(old,stored,old.turns[0],[guide]))?.urls,[guide])
  old.turns[0].refs[0].quote=old.turns[0].refs[0].quote.replace(video,video+'?from=search')
  assert.deepEqual((await transfer([guide]))?.urls,[guide])
  assert.equal(await transfer([video]),undefined)
  assert.equal(await transfer([video+'?from=search']),undefined)
})

test('对照转入调查 · 不删除查询或片段，不推断被截短、受限或不完整的地址',()=>{
  for(const url of [guide,video,'https://example.org/','https://www.python.org/downloads/release/python-3131/'])
    assert.equal(comparisonAddress(article(url)).url,url)
  for(const url of [
    'http://example.org/page','https://qa:fixture@example.org/','https://qa@example.org/','https://example.org:444/',
    'https://example.org:443/','https://example.org','https://example.org/../public','https://example.org/a//b',
    'https://start.nexus.test/','https://intranet/','https://127.0.0.1/','https://[::1]/','https://10.1.2.3/',
    'https://files.internal/','https://printer.local/','https://login.example.org/page','https://example.org/sign-in',
    'https://example.org/sso/auth','https://example.org/payment/confirm','https://example.org/token/fixture',
    'https://example.org/users/me','https://example.org/track/abc-def-12','https://example.org/my/orders',
    'https://example.org/file/4db8505c-667a-4cf5-84ea-73584f1c4233','https://example.org/verify/fixture',
    'https://example.org/share/7vWyvEQDeCi4PAohJtM27qMNNcP0DqBv','https://example.org/file/%2e%2e',
    'https://example.org/%E2%80%A6','https://example.org/path...','https://example.org/a…',
    'https://example.org/a@b.test','https://example.org/download.bin','https://www.bilibili.com/video/BV11exam/',
    guide+'?',guide+'#',guide+'?utm_source=fixture',guide+'?token=q',guide+'#top',guide+' ','https://example.org/'+'x/'.repeat(1000),
  ])assert.equal(comparisonAddress(article(url)).url,undefined,url)
  for(const extra of ['请登录后查看全文','需登录后访问','需要验证身份','仅会员可见','Access denied','Sign in to continue','请完成安全验证',
    '请先登录','没有权限查看','仅在登录状态下可见','请完成验证','Subscribe to read the full article','Login','仅限已登录用户'])
    assert.equal(comparisonAddress({...article(guide),title:extra}).url,undefined,extra)
  assert.equal(comparisonAddress({...article(guide),quote:guide}).url,undefined)
})

test('对照转入调查 · 本机复读发现过期、换岗、回执或摘录不一致，整次停止',async()=>{
  const old=view(),source=old.turns[0]
  for(const change of [
    (t:Thread)=>{t.expired=true},(t:Thread)=>{t.id='other'},(t:Thread)=>{t.rev++},(t:Thread)=>{t.turns=[]},
    (t:Thread)=>{t.turns[0].refs[1]=article(guide+'2')},(t:Thread)=>{t.turns[0].refs[0].quote+='有更正'},
    (t:Thread)=>{t.turns[0].steps=[]},(t:Thread)=>{t.turns[0].steps[0].web!.marker='other'},
    (t:Thread)=>{t.turns[0].model='其他'},(t:Thread)=>{t.turns[0].workspace='other'},
  ]){
    const current=structuredClone(old)
    change(current)
    assert.equal(await comparisonDraft(old,current,source,[guide]),undefined)
  }
  const legacy=view()
  legacy.turns[0].steps=[]
  assert.equal(await comparisonDraft(legacy,structuredClone(legacy),legacy.turns[0],[guide]),undefined)
  assert.equal(await comparisonDraft(view(),view(),source,[guide]),undefined)
})
