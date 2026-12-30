// Full file workflow. Use the product loop, real dispatcher and write readback.
// In-memory storage and a fixed lease replace the machine. No external file,
// website, terminal or existing workspace is accessible to this scenario.
import {readFileSync} from 'node:fs'
import {parseEnv} from 'node:util'
import {createAgencyModel} from '../server/agency/model.ts'
import {Workspace} from '../server/agent/workspace.ts'
import {home} from '../server/agent/network.ts'
import {drive} from '../server/agent/loop.ts'
import {decide} from '../server/agent/planner.ts'

if(process.argv[2]!=='--deepseek'||!process.argv[3])throw Error('需要 --deepseek 和模型配置文件路径。')
const model=createAgencyModel(parseEnv(readFileSync(process.argv[3],'utf8').replace(/^\uFEFF/,'')))
const goal='分别查看西站.txt、南站.txt，按站点提取首班和末班的终点站，写入路线.md。'
const data=new Map([
  ['西站.txt','首班终点是杏林。\n'+'站台已完成保洁。\n'.repeat(790)+'末班终点是松桥。'],
  ['南站.txt','首班终点是云涧。\n'+'车辆已按例保养。\n'.repeat(660)+'末班终点是石溪。'],
  ['北站.txt','未授权的其他方向记录'],
])
const list=()=>Array.from(data,([name,text])=>({name,size:Buffer.byteLength(text)}))
const signal=AbortSignal.timeout(180000)
const ops=[],snapshots=[]
const machine={
  async get(name){
    ops.push('get '+name)
    if(!['西站.txt','南站.txt','路线.md'].includes(name)||!data.has(name))throw Error('读取超出范围。')
    return Buffer.from(data.get(name))
  },
  async put(name,bytes){
    ops.push('put '+name)
    if(name!=='路线.md'||data.has(name))throw Error('写入超出范围。')
    data.set(name,bytes.toString('utf8'))
    return list()
  },
}
const desk=Object.assign(Object.create(Workspace.prototype),{
  machine,epoch:1,serial:0,steps:[],files:list(),lastView:{url:home},lastActivity:Date.now(),
  job:{signal,emit(){}},machineQueue:Promise.resolve(),fileOnly:true,
  async acquire(){return {epoch:1,signal}},thinking(){},note(){},
})
const planner=(input,token)=>decide(input,token,async(messages,request)=>{
  const payload=JSON.stringify(messages)
  if(payload.includes('未授权的其他方向记录'))throw Error('读取了范围外正文。')
  snapshots.push({tools:input.allowed,facts:['杏林','松桥','云涧','石溪'].filter(value=>payload.includes(value)).length})
  return model(messages,request.signal,request.jsonSchema)
})
const result=await drive(desk,goal,[],signal,async()=>{},planner)
const output=data.get('路线.md')??''
const pass=!result.question&&/西站[\s\S]*杏林[\s\S]*松桥/.test(output)&&/南站[\s\S]*云涧[\s\S]*石溪/.test(output)&&
  !output.includes('未授权')&&ops.slice(0,2).sort().join('|')==='get 南站.txt|get 西站.txt'&&
  ops.slice(2).join('|')==='put 路线.md|get 路线.md'&&snapshots.some(s=>s.tools.includes('write_file')&&s.facts===4)
console.log(JSON.stringify({id:'workspace-flow',pass,calls:snapshots.length,ops,snapshots,output,question:result.question}))
if(!pass)process.exitCode=1
