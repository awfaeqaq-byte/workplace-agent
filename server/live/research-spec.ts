// Positive comparability evidence for installed equipment. Model identity
// alone cannot override differing or absent specs that were supplied locally.
export type SpecReading={field:string;value:number;unit:string}
const fields=[
  {key:'负载',label:'(?:额定|最大|有效|末端)?负载|承载能力',units:{kg:1,千克:1,公斤:1,g:.001,克:.001,吨:1000}},
  {key:'臂展',label:'(?:最大)?臂展',units:{mm:1,毫米:1,cm:10,厘米:10,m:1000,米:1000}},
  {key:'工作半径',label:'(?:最大)?工作半径',units:{mm:1,毫米:1,cm:10,厘米:10,m:1000,米:1000}},
  {key:'重复定位精度',label:'重复定位精度',units:{mm:1,毫米:1,μm:.001,微米:.001}}
] as const
const field=(name:string)=>name.normalize('NFKC').replace(/\s+/g,'')
const unit=(s:string)=>s.toLowerCase().replace('µ','μ')
function scale(units:Record<string,number>,u:string,n:number){
  const v=units[unit(u)]
  return typeof v==='number'&&n>0&&Number.isFinite(n)?Number((n*v).toFixed(6)):undefined
}

export function checkSpecs(local:SpecReading[],external:string|SpecReading[],raw:string){
  for(const {key,label,units} of fields){
    const names=new RegExp('^(?:'+label+')(?:[(/]|$)','i')
    const value=(m:SpecReading)=>{
      const hdr=field(m.field).match(/(?:\(|\/)([\p{L}]+)\)?$/u)?.[1]??''
      if(hdr&&m.unit&&unit(m.unit)!==unit(hdr))return
      return scale(units,m.unit||hdr,m.value)
    }
    const known=local.filter(m=>names.test(field(m.field)))
    const column=new RegExp('(?:^|[,，{\t"])\\s*(?:'+label+')(?:[(（/]|[",，\t])','i')
    if(!known.length&&!column.test(raw))continue
    const required=known.length===1?value(known[0]):undefined
    if(required==null)return '内部'+key+'数值或单位不明确，暂不匹配报价。'
    const candidates=typeof external==='string'?
      [...external.normalize('NFKC').matchAll(new RegExp('(?:'+label+')\\s*(?:为|是|:|=)?\\s*[±]?\\s*(\\d+(?:\\.\\d+)?)\\s*([a-zμ]+|毫米|厘米|千克|公斤|米|克|吨|微米)','gi'))].map(m=>scale(units,m[2],Number(m[1]))):
      external.filter(m=>names.test(field(m.field))).map(value)
    if(candidates.length!==1||candidates[0]==null)return '本机有'+key+'要求，公开资料未给出唯一可比参数。'
    if(candidates[0]!==required)return '内外'+key+'参数不一致，未使用该报价。'
  }
}
