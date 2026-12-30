import test from 'node:test'
import assert from 'node:assert/strict'
import type {AgencyAction,AgencyEntry,Bag} from '../shared/agency.ts'
import {calculationNotes,comparisonRecovery,coverageGap,coversSource,matchesSummary,matchesTableText,outputGap} from '../server/agency/live/coverage.ts'
import {operateTable,tableCapabilities} from '../server/agency/index.ts'
import {catalogFor} from '../server/agency/catalog.ts'
import {evidenceMatches} from '../server/agency/ledger.ts'

test('工具派生的凭证只认声明过的完整行，片段、未授权字段和空筛选不能充当引用',()=>{
  const text='岗位,份额\n前台,53\n后勤,69'
  const cap=tableCapabilities(text).find(c=>c.name==='summarize_table')!
  const action={op:cap.name,value:'份额'}
  const r=operateTable(text,action)
  const entry:AgencyEntry={seq:2,inputHash:'r',resultFor:1,event:{type:'decision',time:'2',response:r},
    evidencePaths:cap.evidencePaths,exactEvidencePaths:cap.exactEvidencePaths}
  const entries:AgencyEntry[]=[{seq:1,inputHash:'a',effect:'read',action,event:{type:'open',time:'1'}},entry]
  const covered=(quote:string)=>coversSource({entries,lastPlan:{criteria:[],pending:[],expected:'核验',basis:[{event:2,quote}]}},text.length)
  assert(evidenceMatches(entry,'合计=122')&&covered('合计=122'))
  assert(!evidenceMatches(entry,'合计=12')&&!covered('合计=12'))
  assert(!evidenceMatches(entry,'合计')&&!covered('合计'))
  assert(!evidenceMatches({...entry,exactEvidencePaths:undefined},'合计=122'))
  assert.throws(()=>catalogFor([{...cap,evidencePaths:undefined}]))
  assert.throws(()=>catalogFor([{...cap,exactEvidencePaths:['rows.sum']}]))
  assert.throws(()=>catalogFor([{...cap,exactEvidencePaths:['meta.__proto__']}]))
  assert(!evidenceMatches({...entry,event:{...entry.event,response:{...r,denied:'已失效'}}},'合计=122'))
  assert(!evidenceMatches({...entry,event:{...entry.event,response:{...r,matched:0}}},'合计=122'))
})
test('统计交付 · 指标、分组和单位须来自被引用的同一页，不能换标签或结果',()=>{
  const action={op:'summarize_table',group:['部门'],value:'金额',unit:'币种'}
  const result=operateTable('部门,金额,币种\n维护,5,元\n维护,12,元\n现场,6,美元',action)
  const entries:AgencyEntry[]=[
    {seq:1,effect:'read',event:{type:'open',time:'1'},inputHash:'a',action},
    {seq:2,event:{type:'decision',time:'2',response:result},resultFor:1,inputHash:'b'},
  ]
  const state={entries,lastPlan:{criteria:[],pending:[],expected:'核算',basis:[{event:2,quote:'17'}]}}
  assert.equal(matchesSummary(state,'按原币种统计\n["维护"] · 合计=17 "元"\n["现场"] · 合计=6 "美元"'),true)
  assert.equal(matchesSummary(state,'["维护"] · 合计=2 "元"'),false)
  assert.equal(matchesSummary(state,'["现场"] · 合计=17 "元"'),false)
  assert.equal(matchesSummary(state,'["维护"] · 合计=17 "美元"'),false)
  assert.equal(matchesSummary(state,'["维护"] · 合计=17 "元"\n合计=2'),false)
  assert.equal(matchesSummary(state,'["维护"] · 行数=2'),true)
  assert.equal(matchesSummary(state,'已全部核算'),false)
})
test('正文含书写数字 · 中文数量与计量单位一并取证，不能把原件里的对象移给别的数量',()=>{
  const text='前厅订了四箱。\n楼上订了十一箱。\n南门库存 6 箱。'
  const entries:AgencyEntry[]=[
    {seq:1,effect:'read',event:{type:'open',time:'1'},inputHash:'a',action:{op:'read_source'}},
    {seq:2,resultFor:1,event:{type:'decision',time:'2',response:{offset:0,content:text}},inputHash:'b'},
  ]
  const state={entries,lastPlan:{criteria:[],pending:[],expected:'取证',basis:[{event:2,quote:'前厅'}]}}
  for(const s of ['前厅订了四箱','楼上订了十一箱。','南门库存 6 箱','已登记，需复查。'])assert(matchesTableText(state,text,s))
  for(const s of ['前厅订了十一箱。','前厅订了两箱。','南门库存玖拾玖箱。','南门库存九十九箱。','库存=三'])
    assert(!matchesTableText(state,text,s))
})
test('原件摘录不能替代派生指标，也不能从未读的行借用归属',()=>{
  const text='岗位,额\n北,31\n南,14\n东,31\n西,14'
  const entries:AgencyEntry[]=[
    {seq:1,effect:'read',event:{type:'open',time:'1'},inputHash:'q',action:{op:'read_source'}},
    {seq:2,event:{type:'decision',time:'2',response:{offset:0,content:text}},resultFor:1,inputHash:'r'},
  ]
  const state={entries,lastPlan:{criteria:[],pending:[],expected:'核查',basis:[{event:2,quote:'北'}]}}
  const accepts=(body:string)=>matchesTableText(state,text,body)
  assert.match(outputGap(state,'甲部门与乙部门的额度相同','核验额度',undefined,text)!,/compare_sets/)
  assert.equal(outputGap(state,'北,31\n西,14','核验额度',undefined,text),undefined)
  assert(accepts('北 额=31'))
  assert(accepts('北,31\n西,14'))
  assert(!accepts('总数=31'))
  assert(!accepts('北 额=14'))
  assert(!accepts('合计=14'))
  entries[1].event.response={offset:0,content:text.slice(0,text.indexOf('东'))}
  assert(!accepts('东 额=31'))
  assert(accepts('北 额=31'))
  assert(accepts('北,31'))
  entries[0].action={op:'inspect_table'}
  entries[1].event.response={columns:['岗位','额'],rows:[{values:['北','31']},{values:['西','14']}]}
  assert(!accepts('北额=14'))
  assert(accepts('西额=14'))
  assert(!accepts('其他计算=31'))
})
test('集合差异 · 同一张表中的两个真实标识也不能交换分类或拆散组合键',()=>{
  const text='代码,区域,状态\nX41,东,来\nAA,西,来\nAA,西,去\nAA,西,去\n09,北,去'
  const action={op:'compare_sets',keys:['代码'],left:[{column:'状态',value:'来'}],right:[{column:'状态',value:'去'}],
    names:{leftOnlyKeys:'待核',rightOnlyKeys:'额外',rightRepeatedKeys:'复记'}}
  const result=operateTable(text,action)
  const entries:AgencyEntry[]=[
    {seq:1,effect:'read',event:{type:'open',time:'1'},inputHash:'a',action},
    {seq:2,event:{type:'decision',time:'2',response:result},resultFor:1,inputHash:'b'},
  ]
  const state={entries,lastPlan:{criteria:[],pending:[],expected:'比对',basis:[{event:2,quote:'X41'}]}}
  const accepts=(body:string,goal='列出待核、额外和复记')=>matchesTableText(state,text,body,goal)
  assert(accepts('待核=X41\n额外=09\n复记=AA'))
  assert(accepts('仅左侧的键=X41\n右侧重复的键=AA'))
  assert(!accepts('待核=AA\n复记=X41'))
  assert(!accepts('复记=09'))
  assert(!accepts('额外=X41'))
  assert(!accepts('待核=X41','核实清单'))
  assert(!accepts('随意标签=X41','随意标签'))
  entries[1].event.response=operateTable(text,{...action,keys:['代码','区域']})
  assert(accepts('待核=["X41","东"]'))
  assert(!accepts('待核=X41'))
  assert(!accepts('待核=["X41","西"]'))
})
type Read={action:AgencyAction;result:Bag;quote?:string}
function proof(...pages:Read[]){
  const entries:AgencyEntry[]=[]
  const basis:{event:number;quote:string}[]=[]
  for(const {action,result,quote} of pages){
    const seq=entries.length+1
    entries.push({seq,effect:'read',event:{type:'open',time:'1'},action,inputHash:'request'})
    entries.push({seq:seq+1,event:{type:'decision',time:'2',response:result},resultFor:seq,inputHash:'result'})
    if(quote)basis.push({event:seq+1,quote})
  }
  return {entries,lastPlan:{basis,criteria:[],expected:'核准',pending:[]}}
}
function check(total:number,...pages:Read[]){
  return coversSource(proof(...pages),total)
}
const sheet=(text:string,action:AgencyAction,quote?:string)=>({action,result:operateTable(text,action),quote})

test('字段恢复 · 计数错作明细时只提示已登记的类型，不猜答案、不交换方向',()=>{
  const text='货架,区\n北栈,东\n偏仓,西'
  const goal='核对货架，字段用东侧独有、西侧独有。'
  const query={op:'compare_sets',keys:['货架'],left:[{column:'区',value:'东'}],right:[{column:'区',value:'西'}]}
  const first=proof(sheet(text,{...query,names:{leftOnly:'东侧独有'}},'北栈'))
  const body='东侧独有=北栈\n西侧独有=偏仓'
  assert.equal(matchesTableText(first,text,body,goal),false)
  const recovery=comparisonRecovery(first,body,goal)!
  assert.deepEqual(recovery.current,[{heading:'东侧独有',issuedAs:'仅左侧（计数）'},{heading:'西侧独有',issuedAs:'没有映射'}])
  assert.doesNotMatch(JSON.stringify(recovery),/北栈|偏仓/)
  const corrected=proof(sheet(text,{...query,names:{leftOnlyKeys:'东侧独有',rightOnlyKeys:'西侧独有'}},'北栈'))
  assert.equal(matchesTableText(corrected,text,body,goal),true)
  assert.equal(matchesTableText(corrected,text,'东侧独有=偏仓\n西侧独有=北栈',goal),false)
})

test('集合归属 · 非数值差异也要绑定比较页，原件或统计行不能代为证明',()=>{
  const raw='键,阶段\n甲,入\n乙,退\n丙,缓'
  const page:Read={action:{op:'read_source'},result:{offset:0,content:raw,length:raw.length},quote:'甲'}
  const comparison=sheet(raw,{op:'compare_sets',keys:['键'],left:[{column:'阶段',value:'入'}],
    right:[{column:'阶段',value:'退'}],names:{leftOnlyKeys:'备料',rightOnlyKeys:'归还'}},'乙')
  const summary=sheet(raw,{op:'summarize_table'},'3')
  const accepts=(line:string,...pages:Read[])=>matchesTableText(proof(...pages),raw,line,'仅列备料与归还')
  for(const line of ['仅右侧的键=甲','仅右侧的键 =甲','仅右侧的键=错误','仅右侧的键：甲']){
    assert(!accepts(line,page))
    assert(!accepts(line,page,comparison))
    assert(!accepts('行数=3\n'+line,page,comparison,summary))
  }
  assert(!accepts('仅右侧的键=乙',page))
  assert(!accepts('归还=甲',page,{...comparison,quote:undefined}))
  assert(!accepts('归还=乙',page,{...comparison,quote:undefined}))
  assert(accepts('键=甲',page))
  const renamed=(name:string)=>sheet(raw,{...comparison.action,names:{rightOnlyKeys:name}})
  const alias=renamed('按列：退库')
  assert(!matchesTableText(proof(page,alias),raw,'按列：退库=甲','按列：退库'))
  assert(accepts('键=甲',page,renamed('键')))
  assert(accepts('仅右侧：靠墙可放置。',page))
  assert(accepts('归还=乙',page,comparison))
  assert(accepts('行数=3\n仅右侧的键=乙',page,comparison,summary))
  assert(!accepts('行数=4\n仅右侧的键=乙',page,comparison,summary))
})

test('通用资料核对 · 缺页、元数据引用和孤立筛选不能代表全部',()=>{
  const raw=(offset:number,content:string,quote?:string):Read=>({
    action:{op:'read_source',offset},result:{offset,content,length:12},quote,
  })
  const start=raw(0,'abc123','abc')
  const rest=raw(6,'def456','def')
  assert.equal(check(12,start,raw(6,'def456')),false)
  assert.equal(check(12,raw(0,'abc123'),rest),false)
  assert.equal(check(12,start,rest),true)
  assert.equal(check(12,rest,start),true)
  assert.equal(check(12,start,start),false)
  assert.equal(check(12,start,raw(8,'f456')),false)
  assert.equal(check(12,raw(0,'abcdefghijkl','12')),false)
  assert.equal(check(12,raw(0,'abcdefghijkl','0')),false)
  const text='代码,分区,数量\nA01,东,2\nB02,西,3'
  const full=sheet(text,{op:'summarize_table',value:'数量'},'5')
  assert.equal(check(text.length,full),true)
  assert.equal(check(text.length,sheet(text,{op:'summarize_table',value:'数量',where:[{column:'分区',value:'南'}]},'0')),false)
  assert.equal(check(text.length,sheet(text,{op:'summarize_table',value:'数量',where:[{column:'分区',value:'东'}]},'2')),false)
  assert.equal(check(text.length,sheet(text,{op:'inspect_table'},'A01')),true)
  assert.equal(check(text.length,sheet(text,{op:'inspect_table'},'第 2 行')),false)
})

test('受限统计 · 只允许本人明确写出的全部等值条件，需同时核对原件与计算，收据展示实际范围',()=>{
  const text='工段,阶段,箱数\n甲,合格,8\n甲,合格,5\n乙,合格,3\n甲,待核,2'
  const where=[{column:'阶段',value:'合格'},{column:'工段',value:'甲'}]
  const action={op:'summarize_table',value:'箱数',where,metrics:['sum']}
  const result=sheet(text,action,'13')
  const raw:Read={action:{op:'read_source'},result:{offset:0,content:text,length:text.length},quote:'待核'}
  const state=proof(raw,result)
  const goal='先检查原件。请仅汇总工段 = 甲 且 阶段=合格 的箱数。只给一行「合计=数值」。'
  assert.equal(coverageGap(state,text.length,goal),undefined)
  assert.equal(coverageGap(proof(result),text.length,goal)?.reason,'missing_original')
  assert.equal(coverageGap(proof({...raw,quote:undefined},result),text.length,goal)?.reason,'missing_original')
  assert.match(calculationNotes(state).join(' '),/匹配 2 \/ 4 行.*阶段.*合格.*工段.*甲/)
  assert.equal(outputGap(state,'合计=13',goal,undefined,text),undefined)
  assert.ok(outputGap(state,'所有工段\n合计=13',goal,undefined,text))
  for(const other of ['核算全表合计','仅汇总工段=甲的箱数','只统计阶段=合格且工段=甲方的箱数',
    '只统计阶段=合格且工段=甲或工段=乙','不要只统计阶段=合格且工段=甲','只统计阶段=合格，工段=甲',
    '只统计工段=甲 且 阶段=合格 且 负责人=李','只统计阶段=合格且工段=甲。另给全表合计。'])
    assert.equal(coverageGap(state,text.length,other)?.reason,'partial_summary',other)
  const wrong=sheet(text,{...action,where:[where[1]]},'15')
  assert.equal(coverageGap(proof(raw,wrong),text.length,goal)?.reason,'partial_summary')
  for(const other of ['只统计工段=甲，阶段=合格','阶段＝合格。只统计工段=甲 的箱数。',
    '只统计工段=甲。另需满足阶段=合格。','只统计工段=甲，且只看合格品。']){
    assert.equal(coverageGap(proof(raw,wrong),text.length,other)?.reason,'partial_summary',other)
  }
  const whole=sheet(text,{...action,where:[]},'18')
  assert.equal(coverageGap(proof(raw,whole),text.length,goal)?.reason,'partial_summary')
  const negated=sheet(text,{...action,where:[where[0],{...where[1],not:true}]},'3')
  assert.equal(coverageGap(proof(raw,negated),text.length,goal)?.reason,'partial_summary')
})

test('通用资料核对 · 集合比较要求有效键、非空双方、无重叠且引用有效',()=>{
  const left=[{column:'状态',value:'出'}],right=[{column:'状态',value:'回'}]
  const diff={op:'compare_sets',keys:['代码'],left,right}
  const rows='代码,状态\nA12,出\nA12,回\nB41,出'
  const good=sheet(rows,diff,'B41')
  assert.equal(check(rows.length,good),true)
  assert.equal(check(rows.length,sheet(rows,{...diff,right:left},'2')),false)
  assert.equal(check(rows.length,sheet(rows,{...diff,left:[],right:[]},'2')),false)
  assert.equal(check(rows.length,sheet(rows,{...diff,right:[{column:'状态',value:'未登记'}]},'A12')),false)
  assert.equal(check(rows.length,sheet(rows+'\n,回',diff,'B41')),false)
  assert.equal(check(rows.length,sheet(rows+'\nX,不明',diff,'B41')),false)
  assert.equal(check(rows.length,sheet(rows+'\nA12,出'.repeat(10),diff,'B41')),false)
  assert.equal(check(rows.length,sheet(rows,diff,'代码')),false)
})

test('缺口定位 · 区分原件缺页、筛选与问题键，提示不提供尚未取证的值',()=>{
  const rows='架号,位置\nXX,一层\nXX,三层\nAB,三层\n隐藏标记,二层'
  const left=[{column:'位置',value:'一层'}],right=[{column:'位置',value:'三层'}]
  const action={op:'compare_sets',keys:['架号'],left,right}
  const compare=sheet(rows,action,'AB')
  const raw=(offset:number,end:number,quote?:string):Read=>({
    action:{op:'read_source',offset},result:{offset,content:rows.slice(offset,end),length:rows.length},quote,
  })
  const gap=(...p:Read[])=>coverageGap(proof(...p),rows.length)
  const first=gap(compare)
  assert.equal(first?.reason,'missing_original')
  assert.equal(first?.op,'read_source')
  assert.equal(first?.offset,0)
  assert(!JSON.stringify(first).includes('隐藏标记'))
  const middle=rows.indexOf('AB')
  const start=raw(0,middle,'XX'),end=raw(middle,rows.length,'AB')
  assert.equal(gap(compare,start)?.offset,middle)
  assert.equal(gap(compare,start,{...end,quote:undefined})?.offset,middle)
  assert.equal(gap(compare,{...start,quote:undefined},end)?.offset,0)
  assert.equal(gap(compare,start,end),undefined)
  assert.equal(gap(sheet(rows,{...action,right:left},'XX'),start,end)?.reason,'ambiguous_keys')
  const filtered=sheet(rows,{op:'summarize_table',where:left},'1')
  assert.equal(gap(filtered,start,end)?.reason,'partial_summary')
  const hidden=proof(compare,start,end)
  assert.equal(coverageGap({...hidden,evidenceFrom:5},rows.length)?.reason,'missing_page')
})

test('通用资料核对 · 翻页按原始查询条件归并，不以局部重复冒充完整范围',()=>{
  const text='验收编号,数量\n'+Array.from({length:60},(_,i)=>'X'+(i+100)+','+i).join('\n')
  const page=sheet(text,{op:'inspect_table'},'X100')
  const offset=page.result.nextOffset
  assert.equal(typeof offset,'number')
  assert.equal(check(text.length,page),false)
  assert.equal(check(text.length,page,page),false)
  const later='X'+String(100+Number(offset))
  assert.equal(check(text.length,page,sheet(text,{op:'inspect_table',offset})),false)
  assert.equal(check(text.length,page,sheet(text,{op:'inspect_table',offset},later)),true)
  assert.equal(check(text.length,page,sheet(text,{op:'inspect_table',offset,where:[]},later)),false)
})

test('分组凭证 · 同行指标可直接交付，交换分组、度量、单位或来源不可通过',()=>{
  const raw='区,工时,费率,单位\n东,0.75,20,时\n南,1.2,23,时\n东,1.25,35,时'
  const action={op:'summarize_table',group:['区'],value:'工时',unit:'单位'}
  const page=sheet(raw,action,'东')
  const lines=page.result.reportLines as string[]
  assert.equal(lines.length,2)
  assert.equal(lines[0],'分组「区」=东 | 行数=2 | 工时合计=2 时 | 工时最小值=0.75 时 | 工时最大值=1.25 时')
  const state=proof(page)
  const entry=state.entries[1]
  entry.evidencePaths=['rows.sum','rows.key']
  entry.exactEvidencePaths=['statements','reportLines']
  const body=lines.join('\n')
  const can=(text:string)=>matchesTableText(state,raw,text)
  assert(can(body))
  assert(!can(body.replace('东','南')))
  assert(!can(body.replace('「区」','「分类」')))
  assert(!can(body.replace('0.75','1.25')))
  assert(!can(body.replace(' 时',' 分')))
  assert(evidenceMatches(entry,lines[0]))
  assert(!evidenceMatches(entry,lines[0].slice(0,-2)))
  state.lastPlan.basis[0].quote=lines[0]
  assert(coversSource(state,raw.length))
  const other=sheet(raw,{...action,value:'费率'},'南')
  assert(!matchesTableText(proof(page,other),raw,'["南"] · 行数=1'))
  delete entry.exactEvidencePaths
  assert(!can(body))
  assert(!coversSource(state,raw.length))
})
test('量纲与范围 · 不让遗漏单位、伪定位、反向对比或数组形键改变结果',()=>{
  const mixed='代码,重量,计量单位,区\n壹,7,克,乙\n贰,12,箱,乙'
  const summarize={op:'summarize_table',value:'重量'}
  assert(operateTable(mixed,summarize).error)
  assert(operateTable(mixed,{...summarize,unit:'区'}).error)
  assert(!operateTable(mixed,{...summarize,group:['计量单位'],unit:'计量单位'}).error)
  const txt='位置,附注,数量\n上,下,1\n下,上,3'
  const seen=proof(sheet(txt,{op:'inspect_table'},'上'))
  assert(!matchesTableText(seen,txt,'下 数量=1'))
  assert(matchesTableText(seen,txt,'位置=上 数量=1'))
  assert(!matchesTableText(seen,txt,'位置=下 数量=1'))
  const src=JSON.stringify([{编号:'南\n风',类别:'入'},{编号:'["南\\n风"]',类别:'出'}])
  const left=[{column:'类别',value:'入'}],right=[{column:'类别',value:'出'}]
  const op={op:'compare_sets',left,right,keys:['编号']}
  const page=sheet(src,op,'入')
  const lines=page.result.reportLines as string[]
  assert.equal(lines.length,2)
  assert.notEqual(lines[0].split('=')[1],lines[1].split('=')[1])
  assert(matchesTableText(proof(page),src,lines.join('\n')))
  const flipped=sheet(src,{...op,left:right,right:left},'出')
  assert(!matchesTableText(proof(page,flipped),src,lines.join('\n')))
})

test('交付范围 · 整组指标、差异成员与本人要求的单侧明细分别核实',()=>{
  const raw='轨道,工序,时长\n白,初,55\n黑,终,13\n紫,初,12\n灰,终,33'
  const action={op:'summarize_table',group:['工序'],value:'时长'}
  const page=sheet(raw,action,'初')
  const lines=page.result.reportLines as string[]
  const items=page.result.statements as string[]
  const group=(s:string)=>outputGap(proof(page),s,'每组都要',undefined)
  assert(group(lines[0]))
  assert(!group(lines.join('\n')))
  assert(!group([items[1],items[5]].join('\n')))
  assert(group([items[1],items[6]].join('\n')))
  const diff=sheet(raw,{op:'compare_sets',keys:['轨道'],left:[{column:'工序',value:'初'}],
    right:[{column:'工序',value:'终'}],names:{leftOnlyKeys:'早班'}},'初')
  const missing=diff.result.reportLines as string[]
  const goal='只列左侧的早班独有轨道'
  const check=(body:string,scope?:unknown)=>outputGap(proof(diff),body,goal,scope)
  const selected={side:'left',instruction:'只列左侧'}
  assert(!check(missing.join('\n')))
  assert(check(missing[0]))
  assert(check(missing[0],selected))
  const both='早班=白\n早班=紫'
  assert(check(both))
  assert(!check(both,selected))
  assert(check(both,{side:'right',instruction:'只列左侧'}))
  assert(check(both,{side:'left',instruction:'别人要求'}))
})

test('单独引用计算或表格明细须有对应原值，不能用说明替代结果',()=>{
  const txt='园区,数量\n南,30\n北,7'
  const base=proof(sheet(txt,{op:'inspect_table'},'北'))
  const total=proof(sheet(txt,{op:'summarize_table',value:'数量'},'37'))
  assert(outputGap(base,'手续已办妥','检查数量',undefined))
  assert(outputGap(base,'北','检查数量',undefined))
  assert(!outputGap(base,'园区=北 数量=7','检查数量',undefined))
  assert(!outputGap(base,'南,30','检查数量',undefined))
  assert(!outputGap(total,'合计=37','检查数量',undefined))
  assert(outputGap(total,'合计=37\n已由他人批准','检查数量',undefined))
})
