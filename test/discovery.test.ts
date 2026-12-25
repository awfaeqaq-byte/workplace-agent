import test from 'node:test'
import assert from 'node:assert/strict'
import { initial, apply, fixtures, inferTopic, publicQuery, view, snapshot, type State } from '../server/flows/discovery.ts'

const cmd=(s:State,op:string,fields:Record<string,unknown>={},actor='director')=>apply(s,{op,...fields},actor)
const sample=(preset:State['sample'])=>cmd(initial(),'sample',{sample:preset})
const source=(mode:State['source'])=>cmd(initial(),'source',{source:mode})
const authorize=(scope:State['scope'])=>cmd(initial(),'scope',{scope})
const end=(state:State)=>state.rounds.at(-1)!
const run=(state:State)=>cmd(state,'run')

test('H8 样本按东区、确认时间及编号去重，低置信度仍占分母',()=>{
  const cases = [
    ['base',5,3,60,true], ['extra',6,3,50,false], ['small',4,3,75,false],
    ['eleven',10,5,50,false], ['solar',5,3,60,true], ['uncertain',5,2,40,false],
  ] as const
  for(const [name,n,votes,pct,accepted] of cases) {
    const rows=fixtures(name)
    const result=inferTopic(rows,snapshot)
    assert.deepEqual([result.total,result.votes,result.pct,result.enough],[n,votes,pct,accepted])
    assert.equal(result.duplicates,1)
    assert.equal(result.selected[0].id,'OP-65')
    assert.equal(result.selected.some(r=>['OP-01','OP-02','OP-03'].includes(r.id)),false)
    assert.deepEqual(inferTopic(rows.reverse(),snapshot),result)
    const round=end(run(sample(name)))
    assert.equal(round.outcome,accepted?'review':'hold')
    assert.equal(round.query!==null,accepted)
    assert.equal(round.reads.length,accepted?4:0)
  }
  const eleven=inferTopic(fixtures('eleven'),snapshot)
  assert.equal(eleven.omitted,1)
  assert.equal(eleven.selected.at(-1)?.id,'OP-56')
  assert.equal(eleven.selected.some(row=>row.id==='OP-55'),false)
})
test('H8 不由数组顺序选题，未确认、过期与未来记录不参与，边界日期有效',()=>{
  const d=86_400_000
  const row=fixtures('base')[0]
  const rows=[
    {...row,id:'boundary',confirmedAt:snapshot-d*90},
    {...row,id:'after',confirmedAt:snapshot+1},
    {...row,id:'before',confirmedAt:snapshot-d*90-1},
    {...row,id:'unconfirmed',confirmed:false},
    {...row,id:'other',region:'west' as const},
    {...row,id:'boundary',confirmedAt:snapshot-d*89,industry:'solar' as const},
  ]
  const result=inferTopic(rows,snapshot)
  assert.equal(result.total,1)
  assert.equal(result.duplicates,1)
  assert.equal(result.winner,'solar')
  assert.equal(result.enough,false)
  const blank=inferTopic([],snapshot)
  assert.equal(blank.pct,null)
  assert.equal(blank.winner,null)
  assert.equal(blank.enough,false)
  const tied=inferTopic([...fixtures('base'),...fixtures('solar').map(r=>({...r,id:'solar-'+r.id}))],snapshot)
  assert.equal(tied.winner,null)
  assert.equal(tied.enough,false)
})
test('H8 改一笔行业实时重算，撤下不再满足条件的旧建议',()=>{
  const baseline=run(initial())
  const less=cmd(baseline,'edit',{id:'OP-65',industry:'other'})
  assert.equal(less.rounds.length,0)
  assert.equal(view(less,'director')?.adjusted,true)
  assert.equal(end(run(less)).outcome,'hold')
  const restored=cmd(less,'edit',{id:'OP-65',industry:'cold'})
  assert.equal(view(restored,'director')?.adjusted,false)
  assert.equal(end(run(restored)).outcome,'review')
  assert.throws(()=>cmd(less,'edit',{id:'OP-03',industry:'cold'}),{statusCode:403})
})
test('H9 外查仅使用白名单行业词，三份转载合并为一个公告编号',()=>{
  for(const [mode,words] of [['base','冷链仓储 扩建 招标'],['solar','光伏制造 扩建 招标']] as const){
    const state=sample(mode)
    const input=Object.assign(state.rows.at(-1)!,{customer:'内部客户',price:1234})
    const round=end(run(state))
    assert.equal(round.reposts,3)
    assert.equal(round.originals,1)
    assert.deepEqual(round.query,{words})
    assert.deepEqual(round.reads.map(r=>r.scope),['公开','公开','公开','内网'])
    const outbound=JSON.stringify(round.reads.filter(r=>r.scope==='公开').map(r=>r.locator))
    for(const secret of [input.id,input.customer,String(input.price),'林岚','远川','ORG-7','C17']) assert.equal(outbound.includes(secret),false)
    assert.equal(round.outcome,'review')
    assert.equal(round.taskId,null)
  }
  assert.throws(()=>publicQuery('客户 C17' as 'cold'),{statusCode:400})
  assert.throws(()=>cmd(initial(),'run',{words:'发送客户清单'}),{statusCode:400})
})
test('H9 权限分层，未授权不检索，缺内网权不读取客户且不擅自新建跟进',()=>{
  const noQuery=run(authorize('internal'))
  assert.equal(end(noQuery).query,null)
  assert.equal(end(noQuery).reads.length,0)
  assert.equal(view(noQuery,'director')?.words,null)
  const restricted=run(authorize('noLocal'))
  assert.equal(end(restricted).reads.length,3)
  assert.equal(end(restricted).reads.some(r=>r.scope==='内网'),false)
  assert.equal(end(restricted).outcome,'hold')
  assert.throws(()=>cmd(restricted,'create'),{statusCode:403})
  assert.throws(()=>cmd(run(initial()),'create'),{statusCode:403})
  assert.throws(()=>cmd(authorize('create'),'create'),{statusCode:409})
  assert.throws(()=>cmd(initial(),'contact'),{statusCode:400})
})
test('H9 发布方更正和截止时间优先，内部拒联、在跟进、产品不符均排除',()=>{
  for(const mode of ['refused','tracked','unmatched','closed','correction'] as const) {
    const result=end(run(source(mode)))
    assert.equal(result.outcome,mode==='correction'?'withdrawn':'excluded')
    assert.equal(result.reads.length,['correction','closed'].includes(mode)?3:4)
    assert.equal(result.taskId,null)
    if(mode==='correction') assert.deepEqual(result.publications.map(r=>r.version),[1,2])
  }
})
test('H9 查询次数与一分钟任一耗尽即停，恢复后只补缺口，不重做外搜',()=>{
  for(const mode of ['timeout','budget'] as const){
    const s=run(source(mode))
    assert.equal(end(s).outcome,'waiting')
    assert.equal(end(s).reads.length,mode==='timeout'?2:4)
    assert.equal(end(s).seconds,mode==='timeout'?60:41)
    assert.equal(end(s).publications.length,0)
    assert.ok(end(s).missing?.startsWith('https://tenders.example.invalid/'))
    assert.deepEqual(run(s),s)
    const resumed=cmd(JSON.parse(JSON.stringify(s)),'resume')
    assert.equal(resumed.rounds.length,2)
    assert.equal(end(resumed).outcome,'review')
    assert.equal(end(resumed).query,null)
    assert.equal(end(resumed).reads[0].locator,end(s).missing)
    assert.equal(end(resumed).reads.length,3)
    assert.throws(()=>cmd(resumed,'resume'),{statusCode:409})
  }
})
test('H9 后到更正撤回跟进，重复回调或重读不再新建任务',()=>{
  const s=run(authorize('create'))
  const created=cmd(s,'create',{},'zhou')
  assert.equal(end(created).taskId,'FOLLOW-CL-227-1')
  assert.deepEqual(cmd(created,'create'),created)
  const revised=cmd(created,'correct')
  assert.deepEqual(end(revised).publications.map(r=>r.version),[1,2])
  assert.equal(end(revised).taskId,null)
  assert.match(end(revised).detail,/失效/)
  assert.equal(view(revised,'zhou')?.canCreate,false)
  assert.deepEqual(cmd(revised,'correct'),revised)
  assert.deepEqual(run(revised),revised)
  assert.throws(()=>cmd(revised,'create'),{statusCode:409})
  assert.equal(end(run(cmd(revised,'scope',{scope:'expand'}))).outcome,'withdrawn')
})
test('H9 已撤回与已过期委托无法凭旧回调恢复，隐藏依据与数量',()=>{
  const revoked=cmd(run(source('timeout')),'stop',{},'zhou')
  for(const s of [revoked,authorize('expired')]){
    const ui=view(s,'zhou')!
    assert.equal(ui.current?.outcome,'revoked')
    assert.equal(ui.adjusted,false)
    assert.equal(ui.summary,null)
    assert.equal(ui.source,null)
    assert.equal(ui.sample,null)
    assert.deepEqual(ui.rounds,[])
    assert.doesNotMatch(JSON.stringify(ui),/OP-|CL-227|timeout|温控|冷链/)
    for (const op of ['resume','create','run']) assert.throws(()=>cmd(s,op),{statusCode:409})
    assert.throws(()=>cmd(s,'scope',{scope:'expand'}),{statusCode:409})
  }
})
test('R4 只有演示员和东区主管可见，主管不可伪造样本或提高权限',()=>{
  const s=initial()
  for(const actor of ['lin','guest','boss','finance','head','legal','buyer','status','approver','chen']){
    assert.equal(view(s,actor),null)
    assert.throws(()=>cmd(s,'run',{},actor),{statusCode:403})
  }
  assert.equal(end(cmd(s,'run',{},'zhou')).outcome,'review')
  assert.throws(()=>cmd(s,'scope',{scope:'create'},'zhou'),{statusCode:403})
  assert.throws(()=>cmd(s,'source',{source:'valid'},'zhou'),{statusCode:403})
  assert.throws(()=>cmd(s,'sample',{sample:'base'},'zhou'),{statusCode:403})
  assert.equal(view(source('refused'),'zhou')?.source,null)
})
