// Offline acceptance with the actual DSH profile and tokenizer. No credentials,
// HTTP requests or workbench records. Uses only valid-sized synthetic pairs.
import assert from 'node:assert/strict'
import {runChatTurn} from '../server/chat/agency-turn.ts'
import {runtimeFor} from '../server/agency/runtime.ts'

const runtime=runtimeFor('deepseek/deepseek-flash','tokenhub.tencentmaas.com')
const archive=Array.from({length:40},(_,i)=>({text:'第 '+(i+1)+' 轮',output:(i?'原始数据':'首轮凭据')+'㊣'.repeat(8800)}))
const controller=new AbortController()
for(const count of [25,40]){
  const requests=[],steps=[]
  const compact=count===40
  const scripted=[{op:'read_context'},...compact?[{op:'read_history',number:1}]:[],{op:'reply',text:'首轮凭据'}]
  const model=Object.assign(async(messages,signal,schema)=>{
    signal.throwIfAborted()
    requests.push(messages[1].content)
    if(schema.properties?.verdict)return JSON.stringify({facts:['已核对'],recalculated:{},checks:[{finding:'有据',status:'supported'}],verdict:'accept'})
    const action=scripted.shift()
    assert.ok(action)
    return JSON.stringify({criteria:['核对历史记录'],pending:[],basis:action.op==='reply'?[{event:compact?3:2,quote:'首轮凭据'}]:[],
      expected:'核实记录',action})
  },{runtime,title:'离线分词',profile:'offline'})
  const result=await runChatTurn({home:{model,verify:()=>{}},signal:controller.signal,
    turns:archive.slice(0,count),text:'请找出最早一轮的记录标识',kind:'answer',revision:false,
    check:async()=>{},step:(title,detail)=>steps.push({title,detail})})
  assert.equal(result.output,'首轮凭据')
  assert.equal(result.usage.compactions>0,compact)
  assert.equal(requests[1].includes('首轮凭据'),!compact)
  if(compact){
    assert.ok(requests[1].includes('archivedThrough'))
    assert.ok(requests[2].includes('首轮凭据'))
  }
  assert.equal(archive[0].output.length,8804)
  console.log('threshold',runtime.threshold,'turns',count,'folds',result.usage.compactions,'actions',result.usage.actions)
}
