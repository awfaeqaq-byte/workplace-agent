import assert from 'node:assert/strict'
import {test} from 'node:test'
import {grounded, investigate, type RoundInput, type Tools} from '../server/harness.ts'
import type {Decision, Evidence} from '../shared/sales.ts'

const at=3700
const subject='MFG-62X'
const reads=['notice','customer','inquiry'] as const
const steps=[...reads,'verify','save'] as const
const names={notice:'公告',customer:'客户名册',inquiry:'询价',verify:'复核',save:'保存私稿'}
type RecordKind=typeof reads[number]
type Step=typeof steps[number]

// Use independent source identities, versions, line numbers and timestamps.
function records(project:'L1'|'L2'|'L4'='L4'):Record<RecordKind,Evidence> {
  const name={L1:'一号线',L2:'二号线',L4:'四号线'}[project]
  const base={confirmed:true,subject}
  return {
    notice:{...base,id:'plant-update',title:'澄野扩建',source:'园区公报',version:5,line:18,at:-25,project,
      quote:`澄野（${subject}）计划扩建${name}，尚未公布采购清单。`},
    customer:{...base,id:'client-west',title:'澄野',source:'客户名册',version:11,line:8,at:at-10,
      quote:`本人负责澄野（${subject}），客户编号 client-west。`},
    inquiry:{...base,id:'rfq-warehouse',title:`${name}输送机`,source:'询盘台账',version:4,line:32,at,project,
      material:'conveyor',product:'输送机',quote:`客户 client-west（${subject}）曾就${name}输送机询价，项目 ${project}，物料编码 conveyor。`},
  }
}

function round(data=records()) {
  const input:RoundInput={at,scope:'all',caseId:'factory-follow-up',caseRevision:13,previous:[],
    goal:'跟进本人客户的产线扩建计划',triggers:['到期复查','询价回调']}
  const controller=new AbortController()
  const calls:Step[]=[]
  const saved:{content:string,refs:Evidence[]}[]=[]
  const plans:Parameters<NonNullable<Tools['verify']>>[0][]=[]
  const tools:Tools={
    readPublic:async()=>{calls.push('notice');return data.notice},
    readOwn:async kind=>{calls.push(kind);return data[kind]},
    verify:async plan=>{calls.push('verify');plans.push(plan);return {approved:true,reason:'可复核'}},
    saveDraft:async(content,refs)=>{calls.push('save');saved.push({content,refs});return 'local-copy'},
  }
  return {data,input,controller,tools,calls,saved,plans,run:()=>investigate(input,tools,controller.signal)}
}

function noProposal(decision:Decision,calls:Step[]) {
  assert.notEqual(decision.status,'review')
  assert.equal(decision.draft,undefined)
  assert.ok(!calls.includes('verify')&&!calls.includes('save'))
}

test('开放委托按当前公告重查，只有本轮证据进入复核和私稿',async()=>{
  const r=round()
  const old=records('L2')
  old.notice.version--
  old.inquiry.version--
  r.input.previous=Object.values(old)
  const result=await r.run()
  const current=Object.values(r.data)
  assert.equal(result.status,'review')
  assert.deepEqual(r.calls,steps)
  assert.deepEqual(r.plans[0].evidence,current.map(({id,quote})=>({id,quote})))
  assert.deepEqual(r.saved[0].refs,current)
  assert.deepEqual(result.evidence,current)
  assert.equal(result.draft,'local-copy')
  assert.doesNotMatch(r.saved[0].content+' '+result.suggestion,/二号线/)
})

test('只读委托允许给出建议，未授予写入能力时没有私稿',async()=>{
  const r=round(records('L2'))
  r.input.scope='L2'
  delete r.tools.saveDraft
  delete r.tools.verify
  const result=await r.run()
  assert.equal(result.status,'review')
  assert.ok(result.suggestion)
  assert.equal(result.draft,undefined)
  assert.deepEqual(r.calls,reads)
})

test('缩小委托后公告已超范围，即使上一轮有完整询价也不再查客户',async()=>{
  const r=round()
  r.input.scope='L2'
  const old=records('L2')
  old.notice.version--
  old.inquiry.version--
  r.input.previous=Object.values(old)
  const result=await r.run()
  assert.equal(result.status,'silent')
  assert.deepEqual(r.calls,['notice'])
  assert.deepEqual(result.evidence,[r.data.notice])
})

test('上一轮未匹配的询价可在公告更正后重新核实',async()=>{
  const r=round()
  const old=records('L2').notice
  old.version--
  r.input.previous=[old,{...r.data.customer},{...r.data.inquiry,confirmed:false}]
  const before=structuredClone(r.input.previous)
  const result=await r.run()
  assert.equal(result.status,'review')
  assert.deepEqual(result.evidence,Object.values(r.data))
  assert.deepEqual(r.input.previous,before)
})

test('企业名完全相同但主体只差末位，不查询价，也不改写名册原件',async()=>{
  const r=round()
  r.data.customer.subject='MFG-62Y'
  r.data.customer.quote=r.data.customer.quote.replace(subject,r.data.customer.subject)
  const before=structuredClone(r.data)
  const result=await r.run()
  assert.equal(result.status,'silent')
  assert.deepEqual(r.calls,['notice','customer'])
  assert.deepEqual(r.data,before)
})

test('空白主体编号彼此相同也不能解锁询价',async()=>{
  const r=round()
  for(const e of Object.values(r.data)){
    e.subject=' '
    e.quote=e.quote.replace(subject,' ')
  }
  noProposal(await r.run(),r.calls)
  assert.ok(!r.calls.includes('inquiry'))
})

test('本轮询价不可见时，不能沿用旧询价或把回调当作依据',async()=>{
  const r=round()
  r.input.previous=Object.values(records())
  const read=r.tools.readOwn
  r.tools.readOwn=async kind=>kind==='customer'?read(kind):undefined
  const result=await r.run()
  assert.equal(result.status,'waiting')
  noProposal(result,r.calls)
  assert.ok(!result.evidence.some(e=>e.id===r.data.inquiry.id))
})

for(const [name,change] of [
  ['询价指向另一主体',{subject:'MFG-62Y',quote:records().inquiry.quote.replace(subject,'MFG-62Y')}],
  ['产品相同但项目不同',records('L1').inquiry],
  ['品名与物料目录冲突',{material:'crane',quote:records().inquiry.quote.replace('conveyor','crane')}],
  ['项目字段相同但原文是十四号线',{quote:'历史询价为十四号线输送机，物料编码 conveyor。'}],
  ['询价和客户共用引用编号',{id:records().customer.id}],
] as const)test('保留来源原件且不备稿 · '+name,async()=>{
  const r=round()
  Object.assign(r.data.inquiry,change)
  const before=structuredClone(r.data)
  const result=await r.run()
  noProposal(result,r.calls)
  assert.deepEqual(r.data,before)
})

for(const project of ['L1',undefined] as const)test('开放委托不能误认二号线 · '+(project??'未提供项目编号'),async()=>{
  const r=round(records('L1'))
  r.data.notice.project=r.data.inquiry.project=project
  r.data.inquiry.quote=records('L2').inquiry.quote
  noProposal(await r.run(),r.calls)
})

// Keep all structured fields intact. Only the current source text changes.
for(const [kind,label,from,to] of [
  ['notice','公告主体另有其人',subject,subject+'A'],
  ['customer','名册原文标注另一主体',subject,subject+'A'],
  ['inquiry','询价原文标注另一主体',subject,subject+'A'],
  ['notice','明确扩建的是另一产线','四号线','一号线'],
  ['inquiry','询价项目编号不符','项目 L4','项目 L1'],
  ['inquiry','询价物料编码不符','物料编码 conveyor','物料编码 crane'],
  ['inquiry','原文明确否认曾询价','曾就','从未就'],
  ['inquiry','误录的询价已作废','。','。该询价为误录，已作废。'],
  ['notice','当前计划已取消','。','。本次扩建计划已取消。'],
] as const)test('不能仅凭结构化字段推进 · '+label,async()=>{
  const r=round()
  const record=r.data[kind]
  assert.ok(record.quote.includes(from))
  record.quote=record.quote.replace(from,to)
  noProposal(await r.run(),r.calls)
  assert.deepEqual(r.calls,reads.slice(0,reads.indexOf(kind)+1))
})

test('原文省略编号时可采用来源字段，复核引用仍保留原文空格',async()=>{
  const r=round()
  r.data.notice.quote='澄野拟扩建四号线，暂未公布采购清单。'
  r.data.customer.quote='澄野属于本人跟进的客户。'
  r.data.inquiry.quote='该客户曾就四号线 输送机询价。'
  const original=structuredClone(Object.values(r.data))
  const result=await r.run()
  assert.equal(result.status,'review')
  assert.deepEqual(r.plans[0].evidence,original.map(({id,quote})=>({id,quote})))
  assert.deepEqual(r.saved[0].refs,original)
})

test('另一个项目的取消记录不推翻当前明确的扩建公告',async()=>{
  const r=round()
  r.data.notice.quote='上季度一号线改造已取消。'+r.data.notice.quote
  const result=await r.run()
  assert.equal(result.status,'review')
  assert.equal(r.saved.length,1)
})

for(const [index,kind] of reads.entries()){
  test(`${names[kind]}版本回退时不能依据旧版备稿`,async()=>{
    const r=round()
    r.input.previous=structuredClone(Object.values(r.data))
    r.data[kind].version--
    r.data[kind].at--
    noProposal(await r.run(),r.calls)
  })
  for(const [label,change] of [
    ['尚未核实',{confirmed:false}],
    ['超出本轮时间',{at:at+1}],
    ['缺少原文',{quote:'   '}],
  ] as const)test(`${names[kind]}${label}时不能据此继续查证或备稿`,async()=>{
    const r=round()
    Object.assign(r.data[kind],change)
    const result=await r.run()
    noProposal(result,r.calls)
    assert.deepEqual(r.calls,reads.slice(0,index+1))
    assert.ok(result.evidence.every(e=>e.at<=at))
  })
}

test('复核驳回后保持人工处理，不发起私稿写入',async()=>{
  const r=round()
  r.tools.verify=async()=>({approved:false,reason:'资料有歧义'})
  const result=await r.run()
  assert.equal(result.status,'manual')
  assert.equal(result.draft,undefined)
  assert.equal(r.saved.length,0)
})

for(const [index,stage] of steps.entries()){
  for(const mode of ['cancel','fail'] as const)test(`${names[stage]}${mode==='cancel'?'返回时收到取消信号':'抛出异常'}，本轮中止且不再调用下一工具`,async()=>{
    const r=round()
    const finish=<T>(step:Step,value:T)=>{
      r.calls.push(step)
      if(step===stage){
        if(mode==='fail')throw new Error('工具暂时不可用')
        r.controller.abort()
      }
      return value
    }
    r.tools.readPublic=async()=>finish('notice',r.data.notice)
    r.tools.readOwn=async kind=>finish(kind,r.data[kind])
    r.tools.verify=async()=>finish('verify',{approved:true,reason:'通过'})
    r.tools.saveDraft=async()=>finish('save','local-copy')
    await assert.rejects(r.run())
    assert.deepEqual(r.calls,steps.slice(0,index+1))
  })
}

test('决策引用不受读取工具缓存和私稿工具事后改写影响',async()=>{
  const r=round()
  const before=structuredClone(Object.values(r.data))
  const result=await r.run()
  assert.equal(result.status,'review')
  Reflect.set(r.data.customer,'subject','OTHER')
  Reflect.set(r.saved[0].refs[2],'quote','后续改写的片段')
  assert.deepEqual(result.evidence,before)
})

test('同一编号、行和原文不能掩盖对主体、项目、品名、物料和时间的改写',()=>{
  const source=records().inquiry
  assert.ok(grounded({...source},source))
  const changes=[{subject:'OTHER'},{project:'L1'},{material:'crane'},{product:'起重机'},{at:source.at-1}]
  assert.deepEqual(changes.filter(change=>grounded({...source,...change},source)),[])
  assert.equal(grounded(source,{...source,confirmed:false}),false)
})
