import test from 'node:test'
import assert from 'node:assert/strict'
import {runAgent} from '../server/kernel/agent.ts'
import type {TraceEntry} from '../shared/kernel.ts'

type Options=Parameters<typeof runAgent>[0]
const table='产线,产量\n甲,3\n甲,5'
function fixture(sequence:string[],value=table){
  const trace:Omit<TraceEntry,'at'>[]=[],menus:string[][]=[],requests:string[]=[],reviews:string[]=[]
  const options:Options={
    input:{mode:'agent',model:'local',goal:'按产线汇总产量',source:{kind:'note',text:value}},
    material:{title:'生产',value,version:'1'},signal:AbortSignal.timeout(10000),
    step:async e=>{trace.push(e)},
    net:{resolve:async()=> '93.184.216.34',read:async url=>{
      requests.push(url.href)
      return {status:200,headers:{'content-type':'text/plain'},body:Buffer.from('生产日报，行业产量为 300 件。')}
    }},
    ask:async(messages,schema)=>{
      if(schema){
        const choices=(schema.properties as {action:{enum:string[]}}).action.enum
        menus.push(choices)
        const action=sequence.shift()
        assert.ok(action,'非预期的额外规划调用')
        return JSON.stringify({action})
      }
      const payload=JSON.parse(messages[1].content)
      if(payload.sample)return 'return rows.reduce((n,r)=>n+Number(r["产量"]),0)'
      reviews.push(messages[1].content)
      return payload.computed?'试算结果为 8 [C]。'+(payload.public?'行业产量为 300 件 [P1]。':''):'原文中甲线有 3 [D]。'
    }
  }
  return {options,trace,menus,requests,reviews}
}
test('执行中心 · 命中内置公式仍能自编程序，复核引用实际试算，不套用未执行的模板',async()=>{
  const {options,trace,menus}=fixture(['author','review'])
  const r=await runAgent(options)
  assert.deepEqual(menus[0].sort(),['author','compute','profile','review'])
  assert.ok(!menus[1].includes('compute'))
  assert.ok(menus[1].includes('finish'))
  assert.equal(r.computed,'8')
  assert.equal(r.answer,'试算结果为 8 [C]。')
  assert.ok(!trace.some(e=>['compute','profile'].includes(e.tool)))
})
test('执行中心 · 目标中有「平均」也能只核对口径，无需强制写程序',async()=>{
  const {options,menus}=fixture(['review'])
  options.input.goal='读一下产量表，只解释如何理解平均口径'
  const result=await runAgent(options)
  assert.ok(menus[0].includes('author')&&menus[0].includes('review'))
  assert.equal(result.computed,undefined)
  assert.equal(result.answer,'原文中甲线有 3 [D]。')
})
test('执行中心 · 可以先算再查，显式的公开查证仍须取得原文并复核',async()=>{
  const {options,trace,menus,requests}=fixture(['compute','research','review'])
  options.input.public={urls:['https://industry.org/news'],query:'',confirmed:true}
  const result=await runAgent(options)
  assert.ok(menus[0].includes('research')&&menus[0].includes('compute'))
  assert.ok(!menus[1].includes('finish')&&!menus[1].includes('review'))
  assert.deepEqual(trace.filter(e=>e.status==='ok'&&['compute','research','review'].includes(e.tool)).map(e=>e.tool),['compute','research','review'])
  assert.deepEqual(requests,['https://industry.org/news'])
  assert.match(result.answer!,/300 件/)
})
test('执行中心 · 无授权的动作仅纠正选择，不自动降级执行另一项',async()=>{
  const {options,requests,trace}=fixture(['research','mcp'])
  await assert.rejects(runAgent(options),/模型未选中有效操作/)
  assert.deepEqual(requests,[])
  assert.ok(!trace.some(e=>['profile','sandbox','review','finish'].includes(e.tool)))
})
test('执行中心 · 规划修正不重做观察，能从纯文本直接选择编程',async()=>{
  const {options,menus,trace}=fixture(['profile','profile','author','finish'],'产量三件')
  options.input.goal='只提取中文量词'
  const ask=options.ask
  options.ask=async(m,s,n,a)=>s?ask(m,s,n,a):'return text.slice(-1)'
  const result=await runAgent(options)
  assert.deepEqual(menus[1],menus[2])
  assert.equal(trace.filter(e=>e.tool==='profile').length,1)
  assert.equal(result.computed,'"件"')
})
