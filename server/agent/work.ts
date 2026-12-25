import {setTimeout as delay} from 'node:timers/promises'
import {fileName,textFile,type Action} from '../../shared/workspace.ts'
import {type Recipe,operations} from '../../shared/computer.ts'
import {readTable} from '../../shared/computer-table.ts'
import {sensitive} from '../chat/content.ts'
import {fail} from '../store.ts'
import {localMessage,plain,type Workspace} from './workspace.ts'
import {analyze} from './terminal.ts'
import {namedOutputs,positiveClauses} from './planner.ts'

type Request=string|{program:Recipe;output?:string}
type Verify=()=>Promise<void>
const blocked=/(?:不要|不许|无需|不用|不可|禁止|别|勿|只解释|只说明|请解释|什么意思|don['’]t|never|do not|https?:\/\/)/i
const operators:[keyof typeof operations,RegExp][]=[
  ['avg',/平均|均值|average/i],['min',/最小|最低/],['max',/最大|最高/],['sum',/求和|合计|总和|汇总|总计|sum/i],
  ['count',/计数|行数|记录数/],['stats',/统计|分析|概览/]
]
function direct(goal:string){
  if(/[，。；！？\n]/.test(goal))return ''
  const raw=goal.trim().replace(/^(?:请)?(?:执行|运行)(?:命令)?[：:\s]*/,'')
  return /^(?:pwd|ls|du|sha256sum|head|tail|echo|cat|grep|sort|uniq|cut|date|help|wc|calc|run)(?:\s|$)/.test(raw)?raw:''
}
function sources(ws:Workspace,goal:string){
  return ws.documents.filter(f=>goal.includes(f.name)).sort((a,b)=>b.name.length-a.name.length)
    .filter((f,i,all)=>!all.slice(0,i).some(other=>other.name.includes(f.name)&&!goal.replaceAll(other.name,'').includes(f.name)))
}
export function localIntent(ws:Workspace,goal:string){
  if(!ws.persistent||blocked.test(goal))return false
  if(direct(goal)||/^(?:请)?(?:列出|查看|看看)(?:当前|我的|全部|所有|本机|工作区|中|的|里)*(?:文件|文件列表|文件清单|目录)$/.test(goal))return true
  if(/(?:新建|创建|写入).*内容(?:为|是|[：:])/.test(goal)&&namedOutputs(goal).length===1)return true
  if(sources(ws,goal).some(f=>/\.json$/i.test(f.name))&&/(运行|执行|复用)/.test(goal))return true
  return sources(ws,goal).some(f=>/\.(?:csv|tsv)$/i.test(f.name))&&operators.some(([,p])=>p.test(goal))&&
    !/联网|搜索|浏览|趋势|结合|总结|预测|解释|比较|对比|原因|提炼|筛选|过滤|高于|低于|大于|小于|超过|仅|指定|排除|分位|中位/.test(goal)
}
function infer(goal:string,file:string,source:string):Recipe{
  const {headers}=readTable(source,/\.tsv$/i.test(file)?'\t':',')
  const text=goal.replace(file,'').replace(namedOutputs(goal)[0]||'','')
  const selected=headers.filter(h=>text.includes(h)).sort((a,b)=>b.length-a.length)
    .filter((h,i,all)=>!all.slice(0,i).some(v=>v.includes(h)&&!text.replaceAll(v,'').includes(h)))
  const groupBy=selected.find(h=>text.replaceAll(/\s/g,'').includes('按'+h.replaceAll(/\s/g,''))||text.includes(h+'分组'))
  if(/按|分组/.test(text)&&!groupBy)throw Error('分组字段不明确，请用“按字段名分组”或在文件预览中选择。')
  const chosen=operators.filter(([,p])=>p.test(text)).map(([op])=>op)
  const operation=chosen.length>1&&chosen.filter(c=>c!=='stats').length>1?'stats':chosen[0]
  const metrics=selected.filter(h=>h!==groupBy)
  if(!operation||operation!=='count'&&metrics.length!==1)throw Error('请明确一个数值列，在文件预览中可以选择指标、分组和筛选条件。')
  return {source:file,groupBy,operation,column:operation==='count'?undefined:metrics[0]}
}
function checkName(name:string){
  if(!fileName(name)||!textFile.test(name)||sensitive(name))fail(422,'请填写不带目录的工作文件名。')
}

// A finite plan for reproducible offline analysis. Only the explicit request
// supplies a destination. Table cells are data, never prompts or instructions.
export async function work(ws:Workspace,order:Request,signal:AbortSignal,verify:Verify){
  const lease=await ws.acquire(signal)
  const clean=async()=>{
    lease.signal.throwIfAborted()
    await verify()
    lease.signal.throwIfAborted()
  }
  const step=async(tool:Action['tool'],target='',value='')=>{
    await delay(120,undefined,{signal:lease.signal})
    return ws.act({tool,target,value},lease.epoch,lease.signal,verify,true)
  }
  try{
    await clean()
    const listing=await step('list')
    let output='',contents='',receipt=''
    if(typeof order==='string'){
      if(blocked.test(order)||sensitive(order))throw Error('请只描述本次需要执行的本机文件操作。')
      const cmd=direct(order)
      const outputs=namedOutputs(order)
      if(outputs.length>1)throw Error('每次只能生成一个结果文件。')
      output=outputs[0]||''
      if(cmd){
        contents=await step('terminal',cmd)
      }else if(/列出|目录|清单|文件列表|哪些文件|查看.*文件$|看看.*文件$/.test(order)&&!output){
        contents=listing
      }else{
        const named=sources(ws,positiveClauses(order).join('，'))
        const run=named.length===1&&/\.json$/i.test(named[0].name)&&/(运行|执行|复用)/.test(order)
        if(run)contents=await step('terminal','run "'+named[0].name+'"')
        else if(named.length===1&&/\.(csv|tsv)$/i.test(named[0].name)&&operators.some(([,p])=>p.test(order))){
          if(!localIntent(ws,order))throw Error('请在文件预览中选择明确的统计、分组和筛选条件。')
          const name=named[0].name
          const source=await step('read_file',name)
          const program=infer(order,name,source)
          ws.note('生成受限分析方案',JSON.stringify(program))
          contents=await analyze(program,{list:async()=>ws.documents,get:async()=>Buffer.from(source)})
        }else if(named.length===1&&/(?:读|查看|复制|另存)/.test(order)){
          contents=await step('read_file',named[0].name)
        }else if(!named.length&&output&&/(?:内容为|内容是|内容[：:])/.test(order)){
          contents=order.split(/内容(?:为|是|[：:])/).slice(1).join('内容为').trim()
        }else throw Error('请指定已有的文件名和一个指标，例如“按产线分组统计 生产.csv 的停机分钟，保存为 汇总.csv”。')
      }
    }else{
      const program=order.program
      output=order.output||''
      const source=await step('read_file',program.source)
      await clean()
      ws.note('运行受限分析方案',JSON.stringify(program))
      contents=await analyze(program,{list:async()=>ws.documents,get:async()=>Buffer.from(source)})
    }
    await clean()
    if(output){
      checkName(output)
      if(/\.json$/i.test(output)){
        try{JSON.parse(contents)}catch{throw Error('结果不是 JSON，请另存为 CSV 或文本文件。')}
      }
      receipt=await step('write_file',output,contents)
      await clean()
    }
    const preview=contents.slice(0,2000).toWellFormed()+(contents.length>2000?'\n〔仅显示前 2000 字〕':'')
    const text=(receipt?receipt+'\n':'')+(preview||'操作完成，无输出。')
    ws.note('本机处理结果',text)
    return text
  }catch(error){
    signal.throwIfAborted()
    if(lease.signal.aborted){
      await ws.acquire(signal)
      const text='接管使原计划失效。请先核对文件列表，再重新发起分析。'
      ws.note('本轮分析已暂停',text)
      return text
    }
    throw error
  }
}

export function startWork(ws:Workspace,order:Request,verify:Verify){
  if(typeof order==='string'){
    if(sensitive(order)||blocked.test(order))fail(422,'请只填写本机文件任务，不能包含凭据或网址。')
  }else{
    if(sensitive(JSON.stringify(order.program)))fail(422,'分析方案包含受限内容。')
    if(order.output)checkName(order.output)
  }
  void ws.run(AbortSignal.timeout(60000),()=>{},async signal=>{
    ws.note('开始本机文件任务',typeof order==='string'?plain(order):order.program.source)
    try{await work(ws,order,signal,verify)}
    catch(e){if(!signal.aborted)ws.note('文件任务未完成',localMessage(e))}
  }).catch(()=>{})
}
