import {readTable} from '../shared/computer-table.ts'

export type RecordPreview = {
  label:'CSV'|'TSV'|'JSON'
  headers:string[]
  count:number
  rows:string[][]
}

// A bounded local preview, never a source of truth for execution. Raw text is
// submitted untouched and revalidated by the selected tool on the server.
export function recordPreview(raw:string):RecordPreview|undefined {
  if(!raw||raw.length>100000)return
  const text=raw.trim()
  if(text.startsWith('[')){
    try{
      const values:unknown=JSON.parse(text)
      if(!Array.isArray(values)||!values.length||values.length>20000)return
      if(!values[0]||typeof values[0]!=='object'||Array.isArray(values[0]))return
      const headers=Object.keys(values[0])
      if(!headers.length||headers.length>128||headers.some(h=>!h.trim()||h.length>80))return
      const simple=values.every(row=>row&&typeof row==='object'&&!Array.isArray(row)&&Object.keys(row).length===headers.length
        &&headers.every(h=>Object.hasOwn(row,h)&&(row[h]===null||typeof row[h]!=='object')))
      if(!simple)return
      return {label:'JSON',headers,count:values.length,rows:values.slice(0,6).map(row=>headers.map(key=>JSON.stringify(row[key])))}
    }catch{return}
  }
  const head=text.split(/\r?\n/,1)[0]
  if(!head.includes('\t')&&!head.includes(','))return
  try{
    const tab=head.includes('\t')
    const {headers,rows}=readTable(text,tab?'\t':',')
    return {label:tab?'TSV':'CSV',headers,count:rows.length,rows:rows.slice(0,6)}
  }catch{return}
}
