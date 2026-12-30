import {textFile} from '../../shared/workspace.ts'
import {sensitive} from '../chat/content.ts'
import {listDesktopFiles,readDesktopFile} from './files.ts'

type Query={action:'list'|'stats';value:string}
const privateName=/(?:credential|passwd|password|token|secret|private[-_ ]?key|api[-_ ]?key|密钥|口令|密码|凭据|令牌)/iu
const visible=(path:string)=>!privateName.test(path)&&!sensitive(path)&&!/[\p{Cf}\p{Zl}\p{Zp}]/u.test(path)

export function calculationInput(path:string){
  const parts=path.split('/')
  return visible(path)&&textFile.test(parts.pop()!)&&parts.every(part=>/^[\p{L}\p{N}_][\p{L}\p{N}_. ()-]*$/u.test(part))
}

// These are typed operations on the same files exposed by the workbench.
// Neither a shell command nor the planner's proposed answer is ever evaluated.
export async function queryDesktop(directory:string,query:Query,signal:AbortSignal){
  signal.throwIfAborted()
  if(query.action==='stats'&&query.value){
    const path=query.value
    if(!calculationInput(path))throw Error('请选择专属目录中的普通文本或表格文件。')
    const bytes=await readDesktopFile(directory,path)
    signal.throwIfAborted()
    let lines=0
    for(let i=0;i<bytes.length;i++){
      if(bytes[i]===10||bytes[i]===13&&bytes[i+1]!==10)lines++
    }
    if(bytes.length&&bytes.at(-1)!==13&&bytes.at(-1)!==10)lines++
    return path+' · '+lines+' 行 · '+bytes.length+' 字节'
  }
  if(query.value||query.action!=='list'&&query.action!=='stats')throw Error('查询参数无效。')
  const listed=await listDesktopFiles(directory)
  signal.throwIfAborted()
  const files=listed.filter(file=>visible(file.path))
  const total=files.reduce((sum,file)=>sum+file.size,0)
  const summary='工作区清单中可见 '+files.length+' 个文件，共 '+total+' 字节。'+(listed.length===200?'清单仅含前 200 项。':'')
  if(query.action==='stats')return summary
  const names=files.slice(0,12).map(file=>file.path+' · '+file.size+' 字节')
  if(files.length>names.length)names.push('其余文件请查看专属文件列表。')
  return [summary,...names].join('\n')
}
