import {createHash} from 'node:crypto'
import {z} from 'zod'
import {fileName,type FileInfo} from '../../shared/workspace.ts'
import {maxText,operations,comparisons,type Recipe} from '../../shared/computer.ts'
import {readTable} from '../../shared/computer-table.ts'
import {sensitive} from '../chat/content.ts'

type Directory={list:()=>Promise<FileInfo[]>;get:(name:string)=>Promise<Buffer>}
const field=z.string().trim().min(1).max(80)
const schema=z.strictObject({
  source:z.string().refine(s=>fileName(s)&&/\.(?:csv|tsv)$/i.test(s)),
  groupBy:field.optional(),
  where:z.strictObject({column:field,test:z.enum(comparisonsKeys()),value:z.string().min(1).max(120)}).optional(),
  operation:z.enum(Object.keys(operations) as (keyof typeof operations)[]),
  column:field.optional(),expression:z.string().trim().min(1).max(240).optional()
})
function comparisonsKeys(){return Object.keys(comparisons) as (keyof typeof comparisons)[]}
export function recipe(raw:unknown):Recipe{
  const result=schema.safeParse(raw)
  if(!result.success)throw Error('分析方案格式不正确。请选择本目录的 CSV 或 TSV 文件和一个受支持的计算方法。')
  const r=result.data
  if((r.operation==='count'?0:1)!==Number(!!r.column)+Number(!!r.expression))
    throw Error('行数统计不需要指标，其他统计需要一个数值列或算式。')
  return r
}
const checked=(x:number)=>{
  if(!Number.isFinite(x)||Math.abs(x)>Number.MAX_SAFE_INTEGER)throw Error('无法计算除零或超出可用精度的数字。')
  return x
}
function numeric(value:string){
  if(!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value))throw Error('待计算列包含空值、单位或非数值，请先核对原始表格。')
  return checked(Number(value))
}
const show=(x:number)=>String(Number.isInteger(x)?x:Number(x.toPrecision(15)))
function index(headers:string[],name:string){
  const i=headers.indexOf(name)
  if(i<0)throw Error('找不到所选字段，请先检查表头。')
  return i
}
// A small arithmetic language. No eval, global variables, methods, property
// access, jumps, loops or arbitrary names. Compile once before scanning rows.
type Formula=(row:string[])=>number
export function formula(text:string,headers:string[]=[]):Formula{
  if(text.length>240)throw Error('算式最长 240 字。')
  const parts=text.match(/\[[^[\]\r\n]+\]|(?:\d+\.?\d*|\.\d+)|[^\s]/g)??[]
  let i=0
  const bad=()=>{throw Error('请输入四则算式，表格列使用 [列名] 引用。')}
  const atom=():Formula=>{
    const part=parts[i++]
    if(!part)return bad()
    if(part==='('){
      const child=expression()
      if(parts[i++]!==')')return bad()
      return child
    }
    if(part==='-'||part==='+'){
      const child=atom()
      return part==='-'?row=>-child(row):child
    }
    if(part[0]==='['&&part.endsWith(']')){
      const column=index(headers,part.slice(1,-1))
      return row=>numeric(row[column])
    }
    if(!/^[\d.]+$/.test(part))return bad()
    const n=numeric(part)
    return ()=>n
  }
  const product=()=>{
    let left=atom()
    while(['*','/','%'].includes(parts[i])){
      const op=parts[i++],a=left,b=atom()
      left=row=>checked(op==='*'?a(row)*b(row):op==='/'?a(row)/b(row):a(row)%b(row))
    }
    return left
  }
  const expression=()=>{
    let left=product()
    while(['+','-'].includes(parts[i])){
      const op=parts[i++],a=left,b=product()
      left=row=>checked(op==='+'?a(row)+b(row):a(row)-b(row))
    }
    return left
  }
  const fn=expression()
  if(parts.length!==i)return bad()
  return fn
}
function csvCell(raw:string){
  // Quoting alone does not prevent a spreadsheet from executing an expression.
  const value=/^[=+\-@\t\r]/.test(raw)&&!/^[-+]?\d+(\.\d+)?$/.test(raw)?"'"+raw:raw
  return /[",\r\n]/.test(value)?'"'+value.replaceAll('"','""')+'"':value
}
export async function analyze(input:Recipe,files:Directory){
  const r=recipe(input)
  const {headers,rows}=readTable((await files.get(r.source)).toString('utf8'),/\.tsv$/i.test(r.source)?'\t':',')
  const group=r.groupBy?index(headers,r.groupBy):-1
  const filter=r.where?index(headers,r.where.column):-1
  const value=r.column?index(headers,r.column):-1
  const calculate=r.expression?formula(r.expression,headers):undefined
  const groups=new Map<string,{count:number;sum:number;min:number;max:number}>()
  const keep=(row:string[])=>{
    if(!r.where)return true
    const {test,value}=r.where
    if(test==='eq'||test==='ne')return (row[filter]===value)===(test==='eq')
    const a=numeric(row[filter]),b=numeric(value)
    return test==='gt'?a>b:test==='gte'?a>=b:test==='lt'?a<b:a<=b
  }
  for(const row of rows){
    if(!keep(row))continue
    const key=group<0?'全部':row[group]
    if(!key)throw Error('分组列存在空值，无法确认归属。')
    const n=calculate?calculate(row):value>=0?numeric(row[value]):1
    const totals=groups.get(key)??{count:0,sum:0,min:n,max:n}
    totals.count++
    totals.sum=checked(totals.sum+n)
    totals.min=Math.min(totals.min,n)
    totals.max=Math.max(totals.max,n)
    groups.set(key,totals)
    if(groups.size>1000)throw Error('分组超过一千个，请缩小范围。')
  }
  if(!groups.size)throw Error('没有符合筛选条件的记录。')
  const columns=r.operation==='stats'?['count','sum','avg','min','max'] as const:[r.operation]
  const output=[[r.groupBy||'范围',...columns.map(k=>operations[k]+(k==='count'?'':'（'+(r.column||r.expression)+'）'))]]
  for(const [key,row] of groups){
    output.push([key,...columns.map(k=>show(k==='avg'?row.sum/row.count:row[k]))])
  }
  const csv=output.map(row=>row.map(csvCell).join(',')).join('\n')+'\n'
  if(Buffer.byteLength(csv)>maxText||sensitive(csv))throw Error('结果过大或含受限内容，请缩小范围。')
  return csv
}
function words(raw:string){
  const chunks=raw.match(/"[^"]*"|'[^']*'|[^\s"']+/g)??[]
  if(chunks.join('').replace(/\s/g,'')!==raw.replace(/\s/g,''))throw Error('请检查引号。')
  return chunks.map(s=>/^["']/.test(s)?s.slice(1,-1):s)
}
const usage=()=>{throw Error('不支持这条命令或参数。输入 help 查看受限命令。')}
export async function execute(line:string,files:Directory){
  if(!line.trim()||line.length>480||/[\r\n\x60;&<>$\\]/.test(line)||sensitive(line))throw Error('不接受脚本、重定向、换行或凭据。')
  const stages=line.split('|')
  if(stages.length>4)throw Error('命令最多四段。')
  let data=''
  for(const [i,stage] of stages.entries()){
    const [cmd,...args]=words(stage)
    const file=async()=>{
      if(i)return args.length?usage():data
      if(args.length!==1||!fileName(args[0]))return usage()
      return (await files.get(args[0])).toString('utf8')
    }
    const lines=async()=>{
      const text=await file()
      return text?text.replace(/\n$/,'').split(/\r?\n/):[]
    }
    if(i&&['pwd','date','ls','du','calc','echo','run','help'].includes(cmd))usage()
    switch(cmd){
      case 'help':
        data='仅限 /work 目录，最多四段管道。\npwd · ls [-l] · du · date · echo · calc (125+5)*8\ncat 名称 | grep 文字 | sort | uniq\nhead [-n 10] · tail [-n 10] · wc [-l|-c|-m|-w] · sha256sum\ncut -d, -f2 · sort [-n|-r] · run 方案.json\n'
        break
      case 'pwd':case 'date':case 'ls':case 'du':{
        if(args.length&&!(args.length===1&&cmd==='ls'&&args[0]==='-l'))usage()
        if(cmd==='pwd'){data='/work\n';break}
        if(cmd==='date'){data=new Date().toISOString()+'\n';break}
        const list=await files.list()
        data=list.map(f=>(args.length||cmd==='du'?f.size+'\t':'')+f.name+'\n').join('')
        break
      }
      case 'echo':data=args.join(' ')+'\n';break
      case 'calc':data=show(formula(args.join(' '))([]))+'\n';break
      case 'cat':data=await file();break
      case 'sha256sum':data=createHash('sha256').update(await file()).digest('hex')+'\n';break
      case 'wc':{
        const flag=args[0]?.startsWith('-')?args.shift():'-l'
        const text=await file()
        data=String(flag==='-l'?(text.match(/\n/g)??[]).length:flag==='-c'?Buffer.byteLength(text):
          flag==='-m'?[...text].length:flag==='-w'?(text.match(/\S+/g)??[]).length:usage())+'\n'
        break
      }
      case 'run':{
        if(args.length!==1||!fileName(args[0])||!/\.json$/i.test(args[0]))usage()
        const bytes=await files.get(args[0])
        if(bytes.length>4096)throw Error('分析方案不能超过 4 KB。')
        let raw:unknown
        try{raw=JSON.parse(bytes.toString('utf8'))}catch{throw Error('分析方案必须是有效的 JSON 文件。')}
        data=await analyze(recipe(raw),files)
        break
      }
      case 'head':case 'tail':{
        let n=10
        if(args[0]==='-n'){args.shift();n=Number(args.shift())}
        if(!Number.isInteger(n)||n<1||n>10000)usage()
        const rows=await lines()
        data=(cmd==='head'?rows.slice(0,n):rows.slice(-n)).map(s=>s+'\n').join('')
        break
      }
      case 'grep':case 'sort':case 'uniq':case 'cut':{
        const needle=cmd==='grep'?args.shift():''
        const sort=cmd==='sort'&&args[0]?.startsWith('-')?args.shift():''
        if(!['','-n','-r'].includes(sort??''))usage()
        const delimiter=cmd==='cut'&&args[0]?.startsWith('-d')?args.shift()!.slice(2):'\t'
        const col=cmd==='cut'?args.shift()?.match(/^-f(\d{1,3})$/)?.[1]:'1'
        if(!col||+col<1||delimiter.length!==1||cmd==='grep'&&!needle)usage()
        let rows=await lines()
        if(cmd==='grep')rows=rows.filter(s=>s.includes(needle!))
        if(cmd==='sort'){
          if(sort==='-n')rows.sort((a,b)=>numeric(a)-numeric(b))
          else rows.sort()
          if(sort==='-r')rows.reverse()
        }
        if(cmd==='uniq')rows=rows.filter((s,j)=>!j||s!==rows[j-1])
        if(cmd==='cut')rows=rows.map(s=>s.split(delimiter)[Number(col)-1]??'')
        data=rows.map(s=>s+'\n').join('')
        break
      }
      default:usage()
    }
    if(Buffer.byteLength(data)>maxText)throw Error('命令输出过大。')
  }
  if(sensitive(data))throw Error('命令结果含受限内容，已隐藏。')
  return data
}
