import assert from 'node:assert/strict'
import test from 'node:test'
import {createAgencyModel,runAgency} from '../server/agency/index.ts'
import {applyAction,observation,resetWake} from '../server/agency/live/actions.ts'
import {liveModelSource} from '../server/agency/live/http.ts'
import {exhausted,iso,operationHistory,remaining,type Stored} from '../server/agency/live/types.ts'
import {proposalTimeout} from '../server/agency/live/worker.ts'
import {runtimeFor} from '../server/agency/runtime.ts'
import type {AgencyModel} from '../shared/agency.ts'

const planned=runtimeFor('deepseek/deepseek-flash','tokenhub.tencentmaas.com')
function ticket(now=Date.now()):Stored{
  return {
    view:{id:'task',job:'duty',title:'登记表',rev:1,updated:iso(now),status:'queued',profile:'injected',
      goal:'核实签收记录',dueAt:iso(now+3600_000),updates:false,measure:false,operations:[],actionCount:0,callCount:0},
    requestHash:'request',version:'1',binding:'binding',epoch:1,eventId:'open',
    wakeCalls:0,wakeActions:0,failures:0,lastWindow:false,
  }
}

test('实务委托 · 已登记任务保留原配置，旧委托和无参数注入不隐式扩额',async()=>{
  const driver=Object.assign(async()=> 'mock',{profile:'fixed',title:'受控测试模型'})
  const initial=liveModelSource({model:driver,runtime:{...planned,requestLimit:42}})
  const d=ticket()
  d.runtime=structuredClone(initial()!.runtime!)
  const stored:Stored=JSON.parse(JSON.stringify(d))
  const afterRestart=liveModelSource({model:driver,runtime:planned})
  assert.equal(afterRestart()!.runtime?.requestLimit,null)
  assert.equal(afterRestart(stored.runtime)!.runtime?.requestLimit,42)
  assert.equal(afterRestart(null)!.runtime,undefined)
  assert.equal(liveModelSource({model:driver})()!.runtime,undefined)
  assert.equal(await afterRestart(stored.runtime)!([],new AbortController().signal),'mock')
  const testConfig={DEEPSEEK_OPENAI_BASE_URL:'http://127.0.0.1:3999/v1',DEEPSEEK_API_KEY:'local-test-only',DEEPSEEK_MODEL:'fixture'}
  const frozen=createAgencyModel(testConfig,{runtime:stored.runtime})
  assert.equal(frozen.runtime?.requestLimit,42)
  assert.equal(frozen.profile,createAgencyModel(testConfig).profile)
  assert.equal(createAgencyModel(testConfig).runtime,undefined)
})

test('实务委托 · 规划配置不继承旧唤醒和累计限额，指定的有限预算仍跨版本计费',()=>{
  const d=ticket()
  assert.deepEqual(observation(d,'正文').remaining,{calls:13,actions:12})
  d.wakeActions=12
  d.wakeCalls=13
  d.view.callCount=32
  d.view.actionCount=24
  assert.equal(exhausted(d),true)
  assert.equal(exhausted(d,planned),false)
  assert.equal(observation(d,'正文',undefined,planned).remaining,undefined)
  const capped={...planned,requestLimit:35,actionLimit:25}
  assert.deepEqual(observation(d,'正文',undefined,capped).remaining,{calls:3,actions:1})
  resetWake(d)
  assert.deepEqual(remaining(d,capped),{calls:3,actions:1})
  assert.equal(exhausted(d,{...planned,requestLimit:32}),true)
  assert.equal(exhausted(d,{...planned,actionLimit:24}),true)
})

test('实务委托 · 规划配置受本人截止时间约束，有限唤醒时限不因下一步重置',()=>{
  const now=Date.now()
  const d=ticket(now)
  assert.equal(proposalTimeout(d,undefined,now),180_000)
  assert.equal(proposalTimeout(d,planned,now),3_600_005)
  d.wakeStartedAt=now-3_000
  const limited={...planned,turnTimeoutMs:5000}
  assert.equal(proposalTimeout(d,limited,now),2005)
  assert.equal(proposalTimeout(JSON.parse(JSON.stringify(d)),limited,now+200),1805)
  d.view.dueAt=iso(now+500)
  assert.equal(proposalTimeout(d,limited,now),505)
  resetWake(d)
  assert.equal(d.wakeStartedAt,undefined)
  d.view.dueAt=iso(now+30*86_400_000)
  assert.equal(proposalTimeout(d,planned,now),2_147_483_647)
})

test('实务委托 · 超过原累计预算后仍能引用早期读取，经过复核与回执提交',async()=>{
  const d=ticket()
  const signal=new AbortController().signal
  const source='收据已确认。'+'甲'.repeat(4200)
  let reviews=0
  const model:AgencyModel=async(_messages,_signal,schema)=>{
    d.view.callCount++
    d.wakeCalls++
    if((schema?.properties as Record<string,unknown>)?.verdict){
      reviews++
      return JSON.stringify({facts:['已核对'],recalculated:{},
        checks:[{finding:'部分结果有据',status:'supported'}],verdict:'accept'})
    }
    const done=d.view.actionCount===33
    return JSON.stringify({criteria:['核实收据'],pending:[],facts:[],expected:'读取或交付',
      basis:done?[{event:2,quote:'收据已确认'}]:[],action:done?
        {op:'deliver',outcome:'partial',body:'收据已确认，仍缺少登记时间。'}:{op:'read_source',offset:d.view.actionCount}})
  }
  for(let i=0;i<34;i++){
    const input=observation(d,source,undefined,planned)
    const step=await runAgency(d.state,input,{model,signal,runtime:planned})
    applyAction(d,step,source,planned)
  }
  assert.equal(reviews,1)
  assert.equal(d.view.actionCount,34)
  assert.equal(d.view.callCount,35)
  assert.equal(d.view.operations.length,operationHistory)
  assert.equal(d.view.status,'delivered')
  assert.equal(d.state?.receipts.at(-1)?.status,'delivered')
  assert.deepEqual(d.view.delivered?.basis,['收据已确认'])
})
