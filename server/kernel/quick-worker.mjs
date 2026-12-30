// Never evaluate user code in Node. Each invocation gets a fresh QuickJS WASM
// runtime inside a disposable worker. No module loader or host callbacks.
import {parentPort,workerData} from 'node:worker_threads'
import {getQuickJS} from 'quickjs-emscripten'

const Q=await getQuickJS()
const rt=Q.newRuntime()
rt.setMemoryLimit(24*1024*1024)
rt.setMaxStackSize(384*1024)
const end=performance.now()+500
rt.setInterruptHandler(()=>performance.now()>end)
const vm=rt.newContext()
const data=JSON.stringify(JSON.stringify(workerData.input))
const script=[
  '"use strict";',
  '(()=>{',
  '  const {rows,text,headers}=JSON.parse('+data+');',
  '  const stringify=JSON.stringify, finite=Number.isFinite;',
  '  const computed=(function(rows,text,headers){',
  workerData.code,
  '  })(rows,text,headers);',
  '  if(computed==null||typeof computed==="function")throw Error("NO_RESULT");',
  '  if(computed&&typeof computed.then==="function")throw Error("ASYNC");',
  '  const out=stringify(computed,(_k,v)=>{',
  '    if(typeof v==="number"&&!finite(v))throw Error("INVALID_NUMBER");',
  '    if(["symbol","function","undefined","bigint"].includes(typeof v))throw Error("NO_RESULT");',
  '    return v;',
  '  });',
  '  if(!out)throw Error("NO_RESULT");',
  '  if(out.length>48000)throw Error("LARGE");',
  '  return out;',
  '})()'
].join('\n')
try{
  const res=vm.evalCode(script,'analysis.js',{type:'global'})
  if(res.error){
    let error='INVALID'
    let at
    // Error properties can have getters; never transfer an arbitrary object.
    try{
      const description=vm.getString(res.error)
      // Only forward fixed categories and in-bounds locations, never the
      // script's own message or a cell value.
      const cell=/^Error: (CELL_NUMBER|CELL_PRECISION|CELL_GROUP):([1-9]\d{0,4}):(\d{1,3})$/.exec(description)
      if(cell&&Number(cell[2])<=workerData.input.rows.length&&Number(cell[3])<=workerData.input.headers.length){
        error=cell[1]
        at={record:Number(cell[2]),column:Number(cell[3])}
      }else if(/interrupted/i.test(description))error='TIME'
      else if(/out of memory|stack overflow/i.test(description))error='MEM'
      else if(/SyntaxError/i.test(description))error='SYNTAX'
      else if(/ReferenceError/i.test(description))error='NAME'
      else if(/TypeError/i.test(description))error='TYPE'
      else error=description.match(/^(?:Error: )?(NO_RESULT|ASYNC|INVALID_NUMBER|LARGE|TOTAL_PRECISION)$/)?.[1]||'INVALID'
    }finally{res.error.dispose()}
    parentPort.postMessage({error,at})
  }else{
    try{
      if(vm.typeof(res.value)!=='string')parentPort.postMessage({error:'INVALID'})
      else parentPort.postMessage({output:vm.getString(res.value)})
    }finally{res.value.dispose()}
  }
}finally{vm.dispose();rt.dispose()}
