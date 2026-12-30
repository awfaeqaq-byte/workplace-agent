import {spawn} from 'node:child_process'
import {existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {sensitive} from '../content.ts'

// Local deployment of the agent-lab readers. Only bytes from this submission.
export class InputError extends Error{}
function validText(text,limit=6000){
  if(typeof text!=='string'||!text.trim()||text.length>limit||!text.isWellFormed())
    throw new InputError('请输入 1 到 '+limit+' 个字符。')
  if(sensitive(text))throw new InputError('内容可能含有密钥、会议信息或特殊控制字符，请脱敏后再发。')
  return text.trim()
}

const MiB=1024*1024, binary=/\.(xlsx|xls|xlsb|ods|docx|pdf|pptx)$/i
const python=fileURLToPath(new URL(process.platform==='win32'?'../../../.local/home-readers/Scripts/python.exe':'../../../.local/home-readers/bin/python',import.meta.url))
const reader=fileURLToPath(new URL('./readers.py',import.meta.url))

function convert(items,signal){
  if(!existsSync(python))throw new InputError('工作台的文件解析器尚未安装。请按 docs/agency-runtime.md 中的步骤安装。')
  return new Promise((resolve,reject)=>{
    const env=Object.fromEntries(['SystemRoot','WINDIR','TEMP','TMP','LOCALAPPDATA','USERPROFILE','HOME','LANG']
      .filter(k=>process.env[k]).map(k=>[k,process.env[k]]))
    const proc=spawn(python,['-I','-B','-X','utf8',reader],{windowsHide:true,stdio:['pipe','pipe','ignore'],env,signal})
    const timer=setTimeout(()=>proc.kill(),45000)
    const chunks=[]
    let bytes=0
    proc.on('error',()=>reject(new InputError('未能启动文件解析器。')))
    proc.stdin.on('error',()=>{})
    proc.stdout.on('data',chunk=>{
      bytes+=chunk.length
      if(bytes>16*MiB)proc.kill()
      else chunks.push(chunk)
    })
    proc.on('close',code=>{
      clearTimeout(timer)
      if(code!==0)return reject(new InputError('文件读取超时或超出资源限制，请拆分后再试。'))
      try{
        const message=JSON.parse(Buffer.concat(chunks).toString('utf8'))
        if(message.error){
          const [index,reason]=message.error.split(':',2)
          return reject(new InputError('「'+items[index].name+'」'+reason))
        }
        if(message.results?.length!==items.length)throw Error()
        resolve(message.results)
      }catch{reject(new InputError('文件解析结果无效，请检查格式。'))}
    })
    proc.stdin.end(JSON.stringify(items.map(({ext,data})=>({ext,data}))))
  })
}

function decode(bytes){
  for(const encoding of bytes[0]===255&&bytes[1]===254?['utf-16le']:
    bytes[0]===254&&bytes[1]===255?['utf-16be']:['utf-8','gb18030']){
    try{return new TextDecoder(encoding,{fatal:true}).decode(bytes)}catch{}
  }
  throw new InputError('无法读取文字编码，请转存为 UTF-8。')
}

export async function prepareFiles(items,signal){
  if(!Array.isArray(items)||!items.length||items.length>6)throw new InputError('每次最多添加 6 个附件。')
  const files=[],names=new Set(),jobs=[]
  let bytes=0,total=0
  for(const item of items){
    const name=validText(item?.name,100)
    const key=name.normalize('NFKC').toLowerCase()
    if(names.has(key))throw new InputError('同一批次有同名附件，请先改名。')
    names.add(key)
    if(/[\\/:<>"|?*\r\n]/.test(name)||!/^(?!\.+$).+\.(xlsx|xls|xlsb|ods|docx|pdf|pptx|csv|tsv|md|txt|json|log)$/i.test(name))
      throw new InputError('文件名或附件格式不受支持。')
    const {data:encoded}=item
    if(typeof encoded!=='string'||!encoded||encoded.length>Math.ceil(10*MiB/3)*4)
      throw new InputError('附件为空或超过 10 MB。')
    const buf=Buffer.from(encoded,'base64')
    if(buf.length>10*MiB||buf.toString('base64')!==encoded)throw new InputError('附件数据无效或超过 10 MB。')
    bytes+=buf.length
    if(binary.test(name)){
      jobs.push({name,ext:name.split('.').at(-1).toLowerCase(),data:encoded,index:files.length})
      files.push({name})
    }else files.push({name,text:decode(buf)})
  }
  if(bytes>20*MiB)throw new InputError('单次附件合计不能超过 20 MB。')
  if(jobs.length){
    const results=await convert(jobs,signal)
    for(const [i,parts] of results.entries())files[jobs[i].index].parts=parts
  }
  for(const file of files){
    for(const part of file.parts??[file]){
      if(part.sheet!==undefined)validText(part.sheet,128)
      for(const text of [part.text,...(part.formulas?[part.formulas]:[])]){
        total+=text.length
        if(total>3_000_000||text.length>1_500_000)throw new InputError('解析后的文字过长，请拆分后再试。')
        try{validText(text,1_500_000)}
        catch{throw new InputError('「'+file.name+'」没有可用文字或含疑似密钥、会议链接、特殊控制符，请先检查。')}
      }
    }
  }
  return files
}
