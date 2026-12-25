// Strict RFC-style quoted cells, including embedded newlines and double quotes.
// The same parser populates the UI and validates the actual interpreter input.
export function readTable(raw:string,separator=','){
  const text=raw.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n')
  const rows:string[][]=[]
  let row:string[]=[],cell='',quote=false,closed=false,cells=0
  for(let i=0;i<=text.length;i++){
    const c=text[i]??'\n'
    if(quote){
      if(c==='"'){
        if(text[i+1]==='"'){cell+='"';i++}
        else{quote=false;closed=true}
      }else cell+=c
    }else if(c===separator||c==='\n'){
      row.push(cell.trim())
      if(++cells>120_000||row.length>128||rows.length>20_001)throw Error('请截取至两万行、128 列和十二万个单元格以内。')
      cell='';closed=false
      if(c==='\n'){
        if(row.length!==1||row[0])rows.push(row)
        row=[]
      }
    }else if(closed||c==='"'&&cell)throw Error('表格的引号格式不正确。')
    else if(c==='"')quote=true
    else cell+=c
  }
  if(quote)throw Error('表格有未闭合的引号。')
  const headers=rows.shift()
  if(!headers?.length||headers.some(s=>!s||s.length>80)||new Set(headers).size!==headers.length)
    throw Error('首行应是唯一且非空的字段名，每列最多 80 字。')
  if(!rows.length||rows.some(row=>row.length!==headers.length))throw Error('表格为空或各行列数不一致，请检查分隔符。')
  return {headers,rows}
}
