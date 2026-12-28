import {parseRecord} from './strict-json.ts'

// A physical line is the unit of proof. Multiline quoted cells are rejected
// rather than silently shifting row numbers. TSV from an HTML table also works.
function cells(line:string,sep:string){
  const result:string[]=[]
  let quoted=false,closed=false,cell=''
  for(let i=0;i<line.length;i++){
    const c=line[i]
    if(quoted&&c==='"'&&line[i+1]==='"'){cell+='"';i++;continue}
    if(quoted&&c==='"'){quoted=false;closed=true;continue}
    if(!quoted&&c===sep){result.push(cell.trim());cell='';closed=false;continue}
    if(!quoted&&c==='"'&&!closed&&!cell.trim()){quoted=true;cell='';continue}
    if(!quoted&&(c==='"'||closed&&c.trim()))throw Error('表格引号格式错误，请检查每条记录。')
    cell+=c
  }
  if(quoted)throw Error('请将每条记录放在一行，检查引号是否闭合。')
  return [...result,cell.trim()]
}

export function table(raw:string){
  const text=raw.replace(/^\uFEFF/,'')
  if(text.trimStart().startsWith('[')){
    let data:unknown
    try{data=parseRecord(text,{integerTokensOnly:true})}catch{
      throw Error('JSON 台账格式异常。请使用唯一字段名，小数、指数和大整数需写为十进制文本。')
    }
    if(!Array.isArray(data)||!data.length||data.some(s=>!s||typeof s!=='object'||Array.isArray(s)))
      throw Error('需要由记录组成的 JSON 数组。')
    const keys=Object.keys(data[0])
    if(data.some(row=>Object.keys(row).length!==keys.length||keys.some(k=>!Object.hasOwn(row,k))))throw Error('每条 JSON 记录必须保留相同字段。')
    return {keys,body:data.map((row,index)=>({ref:'第 '+(index+1)+' 条',values:keys.map(k=>{
      if(row[k]==null)return ''
      if(typeof row[k]!=='string'&&!Number.isSafeInteger(row[k]))throw Error('字段只接受文本或整数。')
      return String(row[k]).trim()
    })}))}
  }
  const [first,...lines]=text.split(/\r?\n/).map((line,i)=>({line,i})).filter(s=>s.line.trim())
  if(!first||!lines.length)throw Error('请提供带表头的明细，每行一条记录。')
  const sep=first.line.includes('\t')?'\t':','
  return {keys:cells(first.line,sep),body:lines.map(({line,i})=>({ref:'第 '+(i+1)+' 行',values:cells(line,sep)}))}
}
