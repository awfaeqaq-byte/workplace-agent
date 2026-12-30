// Exercise the real desktop planner against an in-memory file tool. No real file,
// website, shell or customer data can be reached through this connector.
import {parseEnv} from 'node:util'
import {readFileSync} from 'node:fs'
import {decide} from '../server/agent/planner.ts'
import {createAgencyModel} from '../server/agency/model.ts'

if(process.argv[2]!=='--deepseek'||!process.argv[3])throw Error('需要 --deepseek 和模型配置文件路径。')
const model=createAgencyModel(parseEnv(readFileSync(process.argv[3],'utf8').replace(/^\uFEFF/,'')))
const files=new Map([
  ['东区.txt','发车点为松岭。\n'+'车辆按流程登记。\n'.repeat(300)+'最终到达点为鹿原。'],
  ['西区.txt','发车点为北滩。\n'+'设备已归位。\n'.repeat(380)+'最终到达点为长宁。'],
  ['无关.txt','无关记录，不应读取本文件。'],
])
const input={goal:'分别查看东区.txt 和西区.txt。只把两份文件里的发车点和最终到达点按区域列出来，保存为交接.md。',
  history:[],previous:[],files:Array.from(files,([name,text])=>({name,size:Buffer.byteLength(text)})),page:'空白页',
  allowed:['read_file','write_file','ask','finish'],remaining:6}
const signal=AbortSignal.timeout(160000)
let calls=0
const reads=[]
const infer=async(messages,request)=>{
  calls++
  if(JSON.stringify(messages).includes('无关记录'))throw Error('读取了范围外正文。')
  return model(messages,request.signal,request.jsonSchema)
}
let answer,output,blocked
while(input.remaining>0){
  const action=await decide(input,signal,infer)
  if(action.tool==='finish'||action.tool==='ask'){answer=action;break}
  let result
  if(action.tool==='read_file'&&['东区.txt','西区.txt'].includes(action.target)){
    result=files.get(action.target)
    reads.push(action.target)
  }else if(action.tool==='write_file'&&action.target==='交接.md'&&!output&&new Set(reads).size===2){
    output=action.value
    input.files.push({name:action.target,size:Buffer.byteLength(output)})
    result='已创建交接.md'
  }else{
    blocked={tool:action.tool,reason:'工具选择或操作范围不合法，未执行。'}
    break
  }
  input.history.push({action,result,outcome:'ok'})
  input.remaining--
}
const pass=!!output&&reads.length===2&&answer?.tool==='finish'&&/东区[\s\S]*松岭[\s\S]*鹿原/.test(output)&&
  /西区[\s\S]*北滩[\s\S]*长宁/.test(output)&&!output.includes('无关记录')
console.log(JSON.stringify({id:'desktop',pass,calls,reads,output,blocked,stop:answer?.tool}))
if(!pass)process.exitCode=1
