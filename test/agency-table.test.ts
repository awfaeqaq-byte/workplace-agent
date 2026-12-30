import {test} from 'node:test'
import assert from 'node:assert/strict'
import {tableCapabilities,operateTable} from '../server/agency/index.ts'
import {catalogFor,issueFor} from '../server/agency/catalog.ts'
import type {AgencyAction} from '../shared/agency.ts'
import {recordListIssue} from '../server/agency/table.ts'

test('工具发现 · 多句正文不能把首句当成表头，保留明确的单列表格',()=>{
  for(const text of ['快递已到楼下。\n签收人待查。','Order is pending.\nCheck again.'])
    assert.deepEqual(tableCapabilities(text),[])
  for(const text of ['工资\n10\n22','[{"分类":"已送达。"},{"分类":"已撤销。"}]'])
    assert.ok(tableCapabilities(text).some(t=>t.name==='summarize_table'))
})

test('自定义字段 · 计算时就告知无法使用的拼接标题，保留原始方向与明确指定的字段',()=>{
  const raw='批次,仓\nA,甲\nB,乙'
  const a={op:'compare_sets',keys:['批次'],left:[{column:'仓',value:'甲'}],right:[{column:'仓',value:'乙'}],
    names:{leftOnlyKeys:'甲仓待盘批次',rightOnlyKeys:'待查'}}
  const projection=operateTable(raw,a,'核对甲仓与乙仓批次，乙仓单独出现的键标作待查。')
  assert.deepEqual(projection.named,[{field:'rightOnlyKeys',heading:'待查',metric:'仅右侧的键'}])
  assert.match(String(projection.notice),/未启用/)
  assert.deepEqual(projection.reportLines,['仅左侧的键=A','仅右侧的键=B'])
  assert.deepEqual(projection.namedLines,['待查=B'])
  const typed=operateTable(raw,{...a,names:{leftUnique:'件数',leftOnlyKeys:'甲独有',rightOnlyKeys:'乙独有'}},
    '只列件数、甲独有、乙独有')
  assert.deepEqual(typed.namedLines,['件数=1','甲独有=A','乙独有=B'])
  assert.equal(operateTable(raw,a,'不设置标题').namedLines,undefined)
})

test('统计投影 · 本人只要指定指标时，原始计算结果和整行凭证都不夹带其他指标',()=>{
  const text='仓,体积,单位\n南,7.5,升\n南,3.6,升\n北,125,毫升'
  const catalog=catalogFor(tableCapabilities(text))
  const query={op:'summarize_table',group:['仓'],value:'体积',unit:'单位',metrics:['max']}
  assert.equal(issueFor(query,catalog),undefined)
  const r=operateTable(text,query)
  assert.deepEqual(r.rows,[{key:['南'],unit:'升',max:'7.5'},{key:['北'],unit:'毫升',max:'125'}])
  assert.deepEqual(r.statements,['["南"] · 最大值=7.5 "升"','["北"] · 最大值=125 "毫升"'])
  assert.doesNotMatch(JSON.stringify(r.reportLines),/行数|最小值|合计|undefined/)
  const multi=operateTable(text,{...query,metrics:['min','sum']})
  assert.match(JSON.stringify(multi.reportLines),/体积合计=11\.1 升.*体积最小值=3\.6 升/)
  assert.doesNotMatch(JSON.stringify(multi.reportLines),/行数|最大值|undefined/)
  for(const metrics of [[],['sum','sum'],['median'],['count','illegal']]){
    assert.ok(issueFor({...query,metrics},catalog))
    assert.ok(operateTable(text,{...query,metrics}).error)
  }
  assert.ok(operateTable(text,{op:'summarize_table',metrics:['max']}).error)
})

test('JSON 台账保留原始数值含义，重键和非安全的数字不得按整数放行',()=>{
  const query={op:'summarize_table',value:'q'}
  for(const record of ['{"q":1,"q":2}','{"q":1,"\\u0071":"3"}','{"q":1.0000000000000001}',
    '{"q":1e-500}','{"q":9007199254740991.1}','{"q":9007199254740992}','{"q":"\\u0000"}']){
    const raw='\uFEFF\n['+record+']'
    assert(recordListIssue(raw),record)
    assert.deepEqual(tableCapabilities(raw),[])
    assert(operateTable(raw,query).error)
  }
  const exact='[{"q":"9007199254740991.1"},{"q":-1}]'
  assert.equal(recordListIssue(exact),undefined)
  assert.deepEqual(operateTable(exact,query).rows,[{key:[],count:2,sum:'9007199254740990.1',min:'-1',max:'9007199254740991.1'}])
  assert.equal(recordListIssue('[说明] 普通文本。'),undefined)
  assert.equal(recordListIssue('[{"q":"内容含 \\"x\\": 1e-500"}]'),undefined)
})

const sample=[
  '批次,编号,事件,撤回','A,001,出,否','A,002,出,否','A,003,出,否','A,001,入,否',
  'A,001,入,否','A,002,入,否','A,003,入,是','A,003,在途,否','B,003,入,否',
].join('\n')
const where=(name:string)=>[{column:'事件',value:name},{column:'撤回',value:'是',not:true}]
const match={op:'compare_sets',keys:['批次','编号'],left:where('出'),right:where('入')}
test('按实际列名复核，不能用行数或跨批同名蒙混',()=>{
  const all=tableCapabilities(sample)
  assert.equal(all.length,3)
  assert.equal(issueFor(match,catalogFor(all)),undefined)
  const result=operateTable(sample,match)
  assert.deepEqual(result.left,{unique:3,missingKey:0,extraRows:0})
  assert.deepEqual(result.right,{unique:3,missingKey:0,extraRows:1})
  assert.equal(result.common,2)
  assert.equal(result.leftOnly,1)
  assert.equal(result.rightOnly,1)
  assert.match(JSON.stringify(result.rows),/"A","003"/)
  assert.equal(operateTable(sample+'\nA,003,入,否',match).leftOnly,0)
  const blank=operateTable(sample+'\nA,,出,否\nA,,入,否',match)
  assert.equal(blank.coverage,'unresolved')
  assert.equal(blank.common,2)
})
test('字段重排、名字变化与顺序扰动不改变匹配结论',()=>{
  const raw=sample.split('\n').slice(1).reverse().map(row=>{
    const [batch,id,kind,flag]=row.split(',')
    return {flag,bucket:batch,key:id,mark:kind}
  })
  const remap=(f:typeof match.left)=>f.map(({column,...rest})=>({...rest,column:column==='事件'?'mark':'flag'}))
  const a=operateTable(JSON.stringify(raw),{...match,keys:['bucket','key'],left:remap(match.left),right:remap(match.right)})
  const b=operateTable(sample,match)
  assert.deepEqual(a.left,b.left)
  assert.deepEqual(a.right,b.right)
  assert.equal(a.common,b.common)
  assert.equal(a.leftOnly,b.leftOnly)
})
test('全表计算与明细截断分别报告，分页不丢最后一行',()=>{
  const text='组别,数量\n'+Array.from({length:512},(_,i)=>'A,'+(i===511?'0.1':'0.2')).join('\n')
  const sum=operateTable(text,{op:'summarize_table',value:'数量'})
  assert.deepEqual(sum.rows,[{key:[],count:512,sum:'102.3',min:'0.1',max:'0.2'}])
  let offset=0
  const refs=new Set<string>()
  for(let i=0;i<30;i++){
    const view=operateTable(text,{op:'inspect_table',offset})
    assert.equal(view.totalRows,512)
    assert(JSON.stringify(view).length<=4000)
    for(const r of view.rows as {ref:string}[])refs.add(r.ref)
    if(view.nextOffset===undefined)break
    assert.equal(view.truncated,true)
    offset=Number(view.nextOffset)
  }
  assert.equal(refs.size,512)
  assert(refs.has('第 513 行'))
})
test('不同单位、空值、错列与隐含筛选不得悄悄计入合计',()=>{
  const source='量,单位\n10,kg\n23,g'
  const args:AgencyAction={op:'summarize_table',value:'量',unit:'单位'}
  assert.match(String(operateTable(source,args).error),/单位/)
  assert.match(String(operateTable(source,{...args,unit:'量',group:['量']}).error),/省略 unit/)
  assert.deepEqual(operateTable(source,{...args,group:['单位']}).rows,[
    {key:['kg'],count:1,unit:'kg',sum:'10',min:'10',max:'10'},
    {key:['g'],count:1,unit:'g',sum:'23',min:'23',max:'23'},
  ])
  assert(operateTable('量,单位\n-0.11,kg\n,kg',args).error)
  assert(operateTable(source,{...args,where:[{column:'单位',value:'g',gt:2}]}).error)
  assert(operateTable(source,{...args,where:[{column:'类别',value:'g'}]}).error)
  assert.deepEqual(tableCapabilities('量,量\n1,2'),[])
  assert.deepEqual(tableCapabilities('量,单位\n1'),[])
  assert.deepEqual(tableCapabilities('内容不足'),[])
})
test('保留十进制原精度、文本键前导零、带引号分隔符',()=>{
  const text='ID,总计\n"044,左",9007199254740992.49999\n"044,左",-0.49998'
  const a=operateTable(text,{op:'summarize_table',group:['ID'],value:'总计'})
  assert.deepEqual(a.rows,[{key:['044,左'],count:2,sum:'9007199254740992.00001',
    min:'-0.49998',max:'9007199254740992.49999'}])
})
