import {Worker} from 'node:worker_threads'
import {isDeepStrictEqual} from 'node:util'
import {readTable} from '../../shared/computer-table.ts'
import {sensitive} from '../chat/content.ts'

export type Rows=Record<string,unknown>[]
export type Example={input:string;expected:string}
export type Data={rows:Rows;text:string;headers:string[]}
class CalculationError extends Error {}
const messages:Record<string,string>={
  TIME:'运行超时，停止了本轮计算。', MEM:'脚本超过内存或递归深度预算。',
  LARGE:'输出太长，请改为汇总或分组。', SYNTAX:'脚本语法有误，需提供合法的 JavaScript 函数体。',
  ASYNC:'只接受同步函数，无法调用异步接口。', NAME:'引用了不存在的变量。请使用 rows、headers 或 text。',
  TYPE:'计算类型或列名不符，请检查原始数据。', INVALID_NUMBER:'结果包含非有限数字，请处理空值或零分母。',
  CELL_NUMBER:'缺少数值或格式有误。请填写有效数字。', CELL_GROUP:'分组字段为空或格式有误。',
  CELL_PRECISION:'数值超出可用精度。请核对小数位数或指数。', TOTAL_PRECISION:'合计超出可安全表示的精度。请核对数值和单位。',
  INVALID:'程序没有返回有效的 JSON 结果，请核对字段和输入。'
}

export function normalizeCode(raw:string){
  const body=raw.trim().replace(/^(?:\x60{3}|~~~)(?:js|javascript)?\s*\n?/i,'').replace(/(?:\x60{3}|~~~)\s*$/,'').trim()
  if(!body||body.length>12000||sensitive(body)||!body.isWellFormed())throw Error('脚本为空、超过 12000 字或含受限内容。')
  if(/^(?:function\s+analyze\s*\(|(?:let|const|var)\s+analyze\s*=)/.test(body)&&!/\breturn\s+analyze\s*\(/.test(body))
    return body+'\nreturn analyze(rows,text,headers)'
  return body
}

export function sourceData(input:string):Data{
  const text=input.replace(/^\uFEFF/,'').trim()
  if(text.length>100000||sensitive(text)||!text.isWellFormed())throw Error('输入超出十万字或含受限内容。')
  if(text.startsWith('[')||text.startsWith('{')){
    let parsed:unknown
    try{parsed=JSON.parse(text)}catch{throw Error('请检查 JSON 格式。')}
    const list=Array.isArray(parsed)?parsed:[parsed]
    if(!list.every(i=>i!==null&&typeof i==='object'&&!Array.isArray(i)))throw Error('请提供对象或对象数组。')
    const headers=[...new Set(list.flatMap(i=>Object.keys(i)))]
    if(headers.length>128||list.length>20000)throw Error('请限制为 128 列和两万行。')
    return {text,rows:list,headers}
  }
  const first=text.split(/\r?\n/,1)[0]
  const delim=first.includes('\t')?'\t':first.includes(',')?',':''
  if(delim&&text.includes('\n')){
    const {headers,rows}=readTable(text,delim)
    return {text,headers,rows:rows.map(row=>Object.fromEntries(headers.map((h,i)=>[h,row[i]])))}
  }
  return {text,headers:[],rows:[]}
}

export function sampleData(sample:Example,index:number){
  try{return sourceData(sample.input)}
  catch(e){
    const hint=e instanceof Error&&/^[\u4e00-\u9fff]/.test(e.message)?e.message:'请检查输入格式。'
    throw Error('第 '+(index+1)+' 个独立样例无法读取。'+hint)
  }
}

let active=0
export async function executeCode(raw:string,input:Data,signal:AbortSignal):Promise<unknown>{
  signal.throwIfAborted()
  const code=normalizeCode(raw)
  if(active>=4)throw Error('分析任务繁忙，稍后重试。')
  if(Buffer.byteLength(JSON.stringify(input))>2_000_000)throw Error('展开后的输入过大，请缩短列名或减少行数。')
  const w=new Worker(new URL('./quick-worker.mjs',import.meta.url),{
    workerData:{code,input},env:{},execArgv:[],resourceLimits:{maxOldGenerationSizeMb:96,stackSizeMb:4}
  })
  active++
  try{
    return await new Promise((resolve,reject)=>{
      const abort=()=>reject(signal.reason)
      signal.addEventListener('abort',abort,{once:true})
      const timer=setTimeout(()=>reject(Error(messages.TIME)),4000)
      const done=()=>{clearTimeout(timer);signal.removeEventListener('abort',abort)}
      w.once('error',()=>{done();reject(Error(messages.INVALID))})
      w.once('exit',()=>{done();reject(Error('计算环境已提前退出。'))})
      w.once('message',({error,output,at})=>{
        done()
        if(error||typeof output!=='string'){
          const location=at?'第 '+at.record+' 条记录'+(at.column?'第 '+at.column+' 列':'')+'，':''
          return reject(new CalculationError(location+(messages[error]||messages.INVALID)))
        }
        if(output.length>48000)return reject(Error(messages.LARGE))
        try{
          const parsed=JSON.parse(output)
          if(parsed===null||sensitive(output)||!output.isWellFormed())throw Error()
          resolve(parsed)
        }catch{reject(Error(messages.INVALID))}
      })
    })
  }finally{active--;await w.terminate()}
}

export async function trialCode(code:string,text:string,examples:Example[],signal:AbortSignal){
  if(examples.length>4)throw Error('最多添加四个核对样例。')
  const input=sourceData(text)
  const output=await executeCode(code,input,signal)
  // Separate workers catch accidental dependence on wall time or global state.
  const repeat=await executeCode(code,input,signal)
  if(!isDeepStrictEqual(output,repeat))throw Error('相同输入的两次结果不同，请移除随机值或时间依赖。')
  for(const [index,item] of examples.entries()){
    let expected:unknown
    try{expected=JSON.parse(item.expected)}catch{throw Error('第 '+(index+1)+' 个独立样例的预期结果应为 JSON。')}
    const actual=await executeCode(code,sampleData(item,index),signal).catch(e=>{
      signal.throwIfAborted()
      if(!(e instanceof CalculationError))throw e
      throw Error('第 '+(index+1)+' 个独立样例运行失败。'+e.message)
    })
    if(!isDeepStrictEqual(actual,expected))throw Error('第 '+(index+1)+' 个独立样例未通过。')
  }
  return {output,cases:examples.length}
}

// Record keys read by a successful program in a third clean instance. No host
// callbacks or sample values leave the VM. Dynamic reads, explicit header
// iteration and property enumeration stay conservative. This is a usability
// check only. It never grants access to a different source.
async function probeColumns(code:string,data:Data,signal:AbortSignal){
  const probe=[
    'const seen = new Set()',
    'const observe = r => new Proxy(r,{',
    '  get(t,k){ if(typeof k==="string")seen.add(k); return Reflect.get(t,k) },',
    '  has(t,k){ seen.add(k);return Reflect.has(t,k) },',
    '  getOwnPropertyDescriptor(t,k){ seen.add(k);return Reflect.getOwnPropertyDescriptor(t,k) },',
    '  ownKeys(t){ headers.forEach(h=>seen.add(h));return Reflect.ownKeys(t) }',
    '})',
    'const result=(function(rows,text,headers){',
    code,
    '})(rows.map(observe), text, new Proxy(headers,{get(t,k){t.forEach(h=>seen.add(h));return Reflect.get(t,k)}}))',
    'JSON.stringify(result)',
    'return headers.filter(h=>seen.has(h))'
  ].join('\n')
  try{
    const found=await executeCode(probe,data,signal)
    if(Array.isArray(found)&&found.every(v=>data.headers.includes(v)))return found as string[]
  }catch{signal.throwIfAborted()}
  return data.headers
}

// A verified example can exercise a branch absent from the first batch.
// Only require fields from the original table, in its original order. Extra
// columns in an example must not make the original input impossible to rerun.
export async function observedColumns(code:string,data:Data,signal:AbortSignal,examples:Example[]=[]){
  signal.throwIfAborted()
  if(!data.headers.length)return []
  const used=new Set(await probeColumns(code,data,signal))
  if(!used.size)return data.headers
  for(const example of examples){
    signal.throwIfAborted()
    if(used.size===data.headers.length)break
    const sample=sourceData(example.input)
    if(!sample.headers.some(h=>data.headers.includes(h)&&!used.has(h)))continue
    for(const h of await probeColumns(code,sample,signal))if(data.headers.includes(h))used.add(h)
  }
  return data.headers.filter(h=>used.has(h))
}

export function missingColumns(columns:string[],headers:string[]){
  const missing=columns.filter(h=>!headers.includes(h))
  if(!missing.length)return ''
  // Keep error details bounded. Never echo a cell, multiline header or URL.
  const names=missing.slice(0,3).map(h=>/^[\p{L}\p{M}\p{N} _%（）()./-]{1,40}$/u.test(h)&&!sensitive(h)
    ?'「'+h+'」':'已用字段第 '+(columns.indexOf(h)+1)+' 项')
  return '缺少工具使用的字段'+names.join('、')+(missing.length>3?'等 '+missing.length+' 项':'')+'。请核对表头。'
}
