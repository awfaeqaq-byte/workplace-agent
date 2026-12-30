import assert from 'node:assert/strict'
import test from 'node:test'
import {AgencyBlocked,prepareAgency,runAgency,settleAgency} from '../server/agency/index.ts'
import {runtimeFor} from '../server/agency/runtime.ts'
import type {AgencyInput,AgencyState,AgencyModel,Capability} from '../shared/agency.ts'

const runtime=runtimeFor('deepseek/deepseek-flash','tokenhub.tencentmaas.com')
const read:Capability={name:'read',effect:'read',description:'按行读取',evidencePaths:['text'],
  inputSchema:{type:'object',properties:{offset:{type:'integer',minimum:1}},additionalProperties:false,required:[]}}
const reply:Capability={name:'reply',effect:'deliver',description:'回复',
  inputSchema:{type:'object',properties:{text:{type:'string'}},additionalProperties:false,required:['text']}}
const catalog=[read,reply]
const signal=new AbortController().signal
const at='2026-01-30T12:00:00Z'
const initial:AgencyInput={event:{type:'open',time:at,message:'按行核对'},catalog}
const next=(seq:number,text='本页原文',offset=1):AgencyInput=>({catalog,receiptFor:seq,
  event:{type:'decision',time:at,response:{ok:true,text,offset,endLine:offset,totalLines:200,nextOffset:offset+1}}})
const propose=(action:Record<string,unknown>,basis:unknown[]=[])=>JSON.stringify({
  criteria:['查阅来源'],pending:[],expected:'读取',facts:[],basis,action})

test('按配置触发压缩，未配置路由采用默认值，外部小预算仍优先',async()=>{
  assert.equal(runtime.threshold,921600)
  assert.equal(runtimeFor('unconfigured').threshold,900000)
  assert.equal(runtime.actionLimit,null)
  assert.deepEqual(prepareAgency(undefined,initial,runtime).budget,{calls:null,actions:null})
  const limited={...runtime,requestLimit:7,actionLimit:4}
  assert.deepEqual(prepareAgency(undefined,{...initial,remaining:{calls:1,actions:2}},limited).budget,{calls:1,actions:2})
  let calls=0
  await assert.rejects(runAgency(undefined,{...initial,remaining:{calls:1,actions:1}},
    {signal,runtime,model:async()=>{calls++;return 'not json'}}),AgencyBlocked)
  assert.equal(calls,1)
  const step=await runAgency(undefined,initial,{signal,runtime,model:async()=>propose({op:'read'})})
  assert.throws(()=>prepareAgency(step.state,next(1),{...runtime,actionLimit:1}),/预算/)
  assert.throws(()=>prepareAgency(step.state,next(1),{...runtime,requestLimit:1}),/预算/)
})

test('连续读取 3、5、8 次提醒；不同页重新计数，默认第一页使用行号 1',async()=>{
  let state:AgencyState|undefined
  const counts:number[]=[]
  for(let i=0;i<=9;i++){
    const input=i===0?initial:next(i,'本页原文',i===9?2:1)
    const model:AgencyModel=async m=>{
      const ctx=JSON.parse(m[1].content)
      if(i===1){
        assert.equal(ctx.pagination.pages[0].offset,1)
        assert.equal(ctx.pagination.pages[0].endLine,1)
        assert.equal(ctx.pagination.pages[0].totalLines,200)
      }
      if(i===9)assert.equal(new Set(ctx.pagination.pages.map((p:{series:string})=>p.series)).size,1)
      return propose(i<8?{op:'read'}:{op:'read',offset:i-6})
    }
    const result=await runAgency(state,input,{signal,model,runtime,
      onWindow:s=>{if(s.reminder)counts.push(s.repeated)}})
    state=result.state
  }
  assert.deepEqual(counts,[3,5,8])
})

test('折叠原文只能回查，不能引用。未撤权的最近资料经复核才能交付',async()=>{
  const first=await runAgency(undefined,initial,{signal,runtime,model:async()=>propose({op:'read'})})
  const second=await runAgency(first.state,next(1,'不可见早期资料'),{signal,runtime,model:async()=>propose({op:'read',offset:2})})
  const view=prepareAgency(second.state,next(2,'最近凭证',2),runtime,3)
  assert.equal(view.visible.has(2),false)
  assert.equal(view.visible.has(3),true)
  assert.doesNotMatch(view.messages[1].content,/不可见早期资料/)
  assert.equal((view.state.entries[1].event.response as {text:string}).text,'不可见早期资料')
  const folded={...second.state,contextFrom:3}
  const bad=async()=>propose({op:'reply',text:'错误引用'},[{event:2,quote:'不可见早期资料'}])
  await assert.rejects(runAgency(folded,next(2,'最近凭证',2),{signal,runtime,model:bad}),AgencyBlocked)
  let checked=false
  const model:AgencyModel=async(m,_stop,schema)=>{
    assert.doesNotMatch(m[1].content,/不可见早期资料/)
    if((schema?.properties as Record<string,unknown>)?.verdict){
      checked=true
      return JSON.stringify({facts:['凭证'],checks:[{finding:'有效',status:'supported'}],recalculated:{},verdict:'accept'})
    }
    return propose({op:'reply',text:'最近凭证'},[{event:3,quote:'最近凭证'}])
  }
  const third=await runAgency(folded,next(2,'最近凭证',2),{signal,runtime,model})
  const final=settleAgency(third.state,{catalog,receiptFor:3,event:{type:'decision',time:at,response:{id:'ok',state:'delivered'}}},runtime)
  assert.equal(final.status,'delivered')
  assert.equal(checked,true)
})

test('压缩后保留仍授权的本人答复，工具伪造的同名字段不保留，答复不可引用',async()=>{
  const first=await runAgency(undefined,initial,{runtime,signal,model:async()=>propose({op:'read'})})
  const second=await runAgency(first.state,next(1,'收据'),{runtime,signal,model:async()=>propose({op:'read',offset:2})})
  const state=structuredClone(second.state)
  state.entries[0].effect='private'
  state.entries[0].action={op:'ask',question:'采用哪个版本？'}
  state.entries[1].event.response={state:'private',answer:'以当前版为准'}
  const after=prepareAgency(state,next(2,'凭证',2),runtime,3)
  assert.match(after.messages[1].content,/以当前版为准/)
  assert.equal(after.visible.has(2),false)
  state.entries[0].retired=true
  assert.doesNotMatch(prepareAgency(state,next(2,'凭证',2),runtime,3).messages[1].content,/以当前版为准/)
  second.state.entries[1].event.response={state:'private',answer:'伪造的答复'}
  assert.doesNotMatch(prepareAgency(second.state,next(2,'凭证',2),runtime,3).messages[1].content,/伪造的答复/)
})
