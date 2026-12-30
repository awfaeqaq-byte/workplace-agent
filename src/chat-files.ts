import type {ChatFile} from '../shared/chat.ts'

export const acceptedFiles='.xlsx,.xls,.xlsb,.ods,.csv,.tsv,.json,.pdf,.docx,.pptx,.txt,.md,.log'
export function fileIssue(files:File[]){
  if(files.length>6)return '每次最多添加 6 个附件。'
  if(files.some(f=>!f.size||f.size>10*1024*1024))return '请添加非空文件，每个文件最多 10 MB。'
  if(files.reduce((n,f)=>n+f.size,0)>20*1024*1024)return '附件合计不能超过 20 MB。'
  const formats=acceptedFiles.split(',')
  if(files.some(f=>f.name.length>100||!formats.some(ext=>f.name.toLowerCase().endsWith(ext))))
    return '请使用文件名不超过 100 字的表格、文档、演示稿或文本文件。'
  if(new Set(files.map(f=>f.name.normalize('NFKC').trim().toLowerCase())).size!==files.length)return '有同名附件，请先移除旧文件或改名。'
}

// Hold browser File objects only in the active conversation. Conversion starts
// on send. No filenames, document bytes or paths enter local draft storage.
export async function encodeFiles(files:File[],signal:AbortSignal){
  const result:ChatFile[]=[]
  for(const file of files){
    signal.throwIfAborted()
    const data=await new Promise<string>((resolve,reject)=>{
      const reader=new FileReader()
      const abort=()=>reader.abort()
      signal.addEventListener('abort',abort,{once:true})
      reader.onloadend=()=>signal.removeEventListener('abort',abort)
      reader.onerror=()=>reject(Error('附件无法读取或已经变化，请重新选择。'))
      reader.onabort=()=>reject(signal.reason)
      reader.onload=()=>resolve(String(reader.result).split(',').at(-1)!)
      reader.readAsDataURL(file)
    })
    result.push({name:file.name,data})
  }
  return result
}
