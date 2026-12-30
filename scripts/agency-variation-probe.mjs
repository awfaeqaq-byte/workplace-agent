// Offline component checks. Vary both the data and the expected answer.
// No model, network, project files or persistent database are used.
import assert from 'node:assert/strict'
import {tableCapabilities,operateTable} from '../server/agency/table.ts'
import {catalogFor,issueFor} from '../server/agency/catalog.ts'
import {evidenceMatches} from '../server/agency/ledger.ts'
import {coverageGap,matchesTableText,outputGap} from '../server/agency/live/coverage.ts'
import {blank,collect,derive,iso,relevant} from '../server/companion/derive.ts'
import {cutMiddle,recentMessages} from '../server/upstream/deepseek/checkpoint.ts'

const seed=Number(process.argv[2]??20261229)
assert.ok(Number.isSafeInteger(seed)&&seed>0&&seed<=0xffffffff)
let state=seed
function next(){
  state^=state<<13
  state^=state>>>17
  state^=state<<5
  return state>>>0
}
function shuffled(input){
  const copy=input.slice()
  for(let end=copy.length-1;end>0;end--){
    const i=next()%(end+1)
    const last=copy[end]
    copy[end]=copy[i]
    copy[i]=last
  }
  return copy
}
function render(columns,rows,json){
  const fields=shuffled(columns)
  const values=shuffled(rows).map(row=>fields.map(k=>row[columns.indexOf(k)]))
  return json?JSON.stringify(values.map(r=>Object.fromEntries(fields.map((k,i)=>[k,r[i]])))):
    [fields,...values].map(row=>row.join(',')).join('\n')
}
// Use the actual catalogue to decide which receipt fields can be cited.
function read(text,action,goal){
  const tools=tableCapabilities(text)
  assert.equal(issueFor(action,catalogFor(tools)),undefined)
  const {evidencePaths,exactEvidencePaths}=tools.find(t=>t.name===action.op)
  const result=operateTable(text,action,goal)
  assert.equal(result.error,undefined)
  const quote=(result.namedLines??result.statements)[0]
  const receipt={entries:[
    {seq:1,effect:'read',action,event:{type:'open',time:'1'}},
    {seq:2,resultFor:1,event:{type:'decision',time:'2',response:result},evidencePaths,exactEvidencePaths},
  ],lastPlan:{basis:[{event:2,quote}],pending:[]}}
  assert.ok(evidenceMatches(receipt.entries[1],quote))
  assert.equal(coverageGap(receipt,text.length,goal),undefined)
  const accepts=body=>matchesTableText(receipt,text,body,goal)&&!outputGap(receipt,body,goal,undefined,text)
  return {result,accepts}
}

function variant(i){
  const key=next().toString(36)
  const columns=['对象'+key,'量'+key,'单位']
  const groups=['A'+key,'B'+key]
  const units=shuffled(['mL','L'])
  const metric=['min','sum','max'][i%3]
  const numbers=groups.map((_,j)=>[0,1,2].map(()=>j?1000+next()%1900:-(100+next()%700)))
  const rows=numbers.flatMap((values,j)=>values.map(v=>[groups[j],String(v/100),units[j]]))
  const action={op:'summarize_table',group:[columns[0]],value:columns[1],unit:columns[2],metrics:[metric]}
  const expected=numbers.map((values,j)=>({
    key:[groups[j]],unit:units[j],
    [metric]:String((metric==='sum'?values.reduce((a,b)=>a+b,0):Math[metric](...values))/100),
  }))
  const keyOrder=(a,b)=>a.key[0].localeCompare(b.key[0])
  for(const json of [false,true]){
    const text=render(columns,rows,json)
    const {result,accepts}=read(text,action,'按组核算单项指标')
    assert.deepEqual(result.rows.toSorted(keyOrder),expected)
    assert.ok(accepts(shuffled(result.statements).join('\n')))
    assert.ok(!accepts(result.statements[0]))
    const wrong=result.statements.join('\n').replace(JSON.stringify(groups[0]),JSON.stringify(groups[1]))
    assert.ok(!accepts(wrong))
    assert.ok(operateTable(text,{...action,group:[]}).error)
  }

  const code='编号'+key,side='序列'+key
  const ids=shuffled(['00'+i,'AB'+key,'CD'+key])
  const records=[[ids[0],'a'],[ids[0],'b'],[ids[1],'a'],[ids[2],'b']]
  const source=render([code,side],records,i%2===0)
  for(const reverse of [false,true]){
    const [left,right]=reverse?['b','a']:['a','b']
    const [one,two]=reverse?[ids[2],ids[1]]:[ids[1],ids[2]]
    const a='差项甲'+key,b='差项乙'+key
    const query={op:'compare_sets',keys:[code],left:[{column:side,value:left}],right:[{column:side,value:right}],
      names:{leftOnlyKeys:a,rightOnlyKeys:b}}
    const {result,accepts}=read(source,query,'只列双方独有的编号，标题分别为'+a+'和'+b+'。')
    assert.equal(result.common,1)
    assert.deepEqual(result.namedLines.toSorted(),[a+'='+one,b+'='+two].sort())
    assert.ok(accepts(a+'='+one+'\n'+b+'='+two))
    assert.ok(!accepts(a+'='+two+'\n'+b+'='+one))
    assert.ok(!accepts(a+'='+one))
  }

  const book=blank(),now=Date.now()
  book.settings.recall=true
  const first='A-'+(next()%9000+1000)
  const second=first+'0'
  for(const name of shuffled([first,second])){
    const entry=collect(book,derive({ref:name,source:'note',quote:'我关注'+name+'的进度',at:iso(now)}),now)
    assert.ok(entry)
    entry.status='saved'
  }
  for(const name of [first,second]){
    assert.deepEqual(relevant(book,'核实'+name.toLowerCase()+'的进度',now).map(v=>v.text),[name+'的进度'])
    assert.deepEqual(relevant(book,'本轮别用我的记忆，核实'+name+'的进度',now),[])
  }
  assert.equal(relevant(book,'核实'+first+'和'+second+'的进度',now).length,2)

  const limit=40+next()%200
  const sourceText='开头'+'🟢资料'.repeat(limit)+'结尾'
  const short=cutMiddle(sourceText,limit)
  assert.ok(short.length<=limit&&short.isWellFormed()&&short.startsWith('开头')&&short.endsWith('结尾'))
  const costs=Array.from({length:20},()=>next()%30+1)
  const kept=recentMessages(costs,limit,v=>v)
  const sum=kept.reduce((a,b)=>a+b,0)
  assert.deepEqual(kept,costs.slice(costs.length-kept.length))
  assert.ok(sum<=limit&&(kept.length===costs.length||sum+costs[costs.length-kept.length-1]>limit))
}
const runs=48
for(let i=0;i<runs;i++){
  try{variant(i)}catch(error){console.error(JSON.stringify({seed,index:i}));throw error}
}
console.log(JSON.stringify({seed,runs,pass:true,summaries:runs*2,comparisons:runs*2,notebooks:runs,contextBudgets:runs}))
