import assert from 'node:assert/strict'
import test from 'node:test'
import {validateBrief} from '../server/meetings/brief.ts'
import {identify} from '../shared/meeting-desk.ts'
import {archivedItems,inspectMinutes,localMinutes,minuteReferences,minutesMarkdown} from '../shared/meeting-minutes.ts'
import {day,sample,expected} from './meeting-minutes-sample.ts'

test('合成评审会 · 两份合同、两个改口、两次撤回和未决事项，纪要与存档均核对前后原话',()=>{
  const b=localMinutes(sample,day)
  const lines=sample.split('\n')
  const {items}=b
  assert.doesNotMatch(b.title,/东仓|旧包装|十五万/)
  assert.equal(items.some(r=>r.kind==='decision'),false)
  assert.deepEqual(items.filter(r=>r.kind==='action').map(r=>[r.owner,r.deadline,r.refs]),expected.actions)
  assert.deepEqual(items.filter(r=>r.revision==='corrected').map(r=>r.refs),expected.corrected)
  assert.deepEqual(items.filter(r=>r.revision==='withdrawn').map(r=>r.refs),expected.withdrawn)
  for(const line of expected.pending)assert.ok(items.some(r=>r.kind==='open'&&r.refs.includes(line)))
  assert.equal(items.filter(r=>r.kind==='open'&&r.refs.includes(16)).length,2)
  const {changes,evidence,unlisted}=inspectMinutes(sample,b)
  assert.equal(changes.length,5)
  assert.equal(unlisted.length,0)
  for(const item of changes){
    for(const id of item.fragmentIds!){
      const q=evidence.get(id)!
      assert.ok(lines[q.line-1].includes(q.text))
    }
  }
  const content=minutesMarkdown(b,sample,day)
  assert.doesNotMatch(content,/## 已决定/)
  const refs=minuteReferences(content)
  for(const pair of [...expected.corrected,...expected.withdrawn])for(const index of pair)assert.equal(refs.get(String(index)),lines[index-1])
  const archived=archivedItems({content,day})
  assert.deepEqual(archived.filter(i=>i.kind==='cancelled').map(i=>i.quotes.map(q=>q.line)),[[7,8]])
  assert.equal(archived.some(i=>i.quotes.some(q=>q.line===15)),false)
  assert.deepEqual(archived.filter(i=>i.kind==='revised'||i.kind==='commitment').map(i=>i.owner),['刘工','马蕾'])
})

test('同名同价、同日双单、别人转述、否认撤回，均不猜测哪条旧说法已被替换',()=>{
  const mixed=['陈工：会议决定甲方价格十五万。','陈工：会议决定乙方价格十五万。','陈工：我说错了，不是十五万，是五十万。'].join('\n')
  const items=localMinutes(mixed,day).items
  assert.ok(items.every(i=>i.kind==='open'&&i.refs.length===1))
  const multiple='何洁：我来核对甲合同。\n何洁：我来核对乙合同。\n何洁：我撤回刚才的承诺。'
  assert.ok(!localMinutes(multiple,day).items.some(i=>i.kind==='action'||i.kind==='change'))
  assert.ok(!identify(multiple,day).some(i=>i.kind==='cancelled'||i.kind==='commitment'))
  for(const phrase of ['马工：我刚才说错了，不是东仓，是西仓。','陈工：听说不是东仓，是西仓。','陈工：我没有撤回刚才的决定。','陈工：能不能撤回刚才的决定？','陈工：刚才说错了，不是五十万，是十五万。']){
    const b=localMinutes('陈工：今天决定使用东仓。\n'+phrase,day)
    assert.deepEqual(b.items.filter(i=>i.kind==='decision').map(i=>i.refs),[[1]],phrase)
    assert.ok(!b.items.some(i=>i.refs.length>1),phrase)
  }
  const direct=localMinutes('陈工：会议决定地区预算 115 万。\n陈工：口误，不是15 万，是50 万。',day)
  assert.ok(!direct.items.some(i=>i.refs.length>1))
  const unrelated=localMinutes('陈工：会议决定甲方报价十五万。\n陈工：我说错了，乙方报价不是十五万，是五十万。',day)
  assert.ok(!unrelated.items.some(i=>i.refs.length>1))
  assert.equal(unrelated.items.at(-1)?.kind,'open')
  const renamed=localMinutes('陈工：今天决定采用东仓。\n陈工：不对，不是东仓，是西仓。',day)
  assert.deepEqual(renamed.items[0].refs,[1,2])
  const negative=identify('何洁：我来核对报价。\n何洁：我没有撤回刚才的承诺。',day)
  assert.equal(negative[0].kind,'commitment')
})

test('同一行的更正可按分句对照。口头改时间无确定依据时保持待核，不能沿用原承诺执行',()=>{
  const raw='王宁：会议决定用东仓。等一下，刚才说错了，不是东仓，是西仓。\n李工：我明天下午三点核对报价。\n李工：口误，不是明天下午三点，是后天下午四点。'
  const b=localMinutes(raw,day)
  assert.ok(!b.items.some(i=>i.kind==='action'||i.kind==='decision'))
  assert.deepEqual(b.items[0].refs,[1])
  assert.deepEqual(b.items[0].fragmentIds,['1-0','1-1'])
  assert.equal(b.items[1].kind,'open')
  assert.equal(b.items[1].deadline,undefined)
  assert.deepEqual(b.items[1].refs,[2,3])
})

test('未引用列表按分句核对，折叠、同一行其他内容和多次重复不等于已引用',()=>{
  const raw='小王：外箱拆封后有轻微划痕。\n'.repeat(12)+'陈工：会议决定先试产。风险还没解除。\n陈工：谢谢。'
  const b=localMinutes(raw,day)
  const review=inspectMinutes(raw,b)
  assert.equal(review.unlisted.length,11)
  assert.equal(review.unlisted.at(-1)?.line,12)
  assert.equal(review.evidence.get('13-1')?.text,'风险还没解除。')
  const reduced=inspectMinutes(raw,{...b,items:b.items.filter(i=>i.kind!=='open')})
  assert.equal(reduced.unlisted.at(-1)?.text,'风险还没解除。')
  assert.equal(reduced.unlisted.at(-1)?.line,13)
  const long='陈工：'+('样品检测记录。'.repeat(54))+'提交前必须复核。'
  assert.ok(inspectMinutes(long,localMinutes(long,day)).clipped.has(1))
})

test('仅离线校验固定结构化草稿。内容说反或旧引用失效时不得保留为已决定或行动',()=>{
  const draft=(source:string,text:string,kind='decision',fields={})=>validateBrief(JSON.stringify({title:'评审',items:[
    {kind,refs:[1],text,...fields}
  ]}),source,day).items[0]
  const same='陈工：会议决定不采用东仓。'
  assert.equal(draft(same,'不采用东仓').kind,'decision')
  assert.equal(draft(same,'采用东仓').kind,'open')
  assert.equal(draft(same,'采用西仓').kind,'open')
  const updated='陈工：今天决定使用东仓。\n陈工：我刚才说错了，不是东仓，是西仓。'
  const stale=draft(updated,'使用东仓')
  assert.equal(stale.kind,'open')
  assert.deepEqual(stale.refs,[1,2])
  assert.doesNotMatch(stale.text,/已撤回/)
  assert.equal(draft('李工：我来核对甲方合同。','核对乙方合同','action',{owner:'李工'}).kind,'open')
})
