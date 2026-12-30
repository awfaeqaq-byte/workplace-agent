import type {Data} from './sandbox.ts'

// Resolve common, unambiguous aggregations from actual column names. No field
// guessing. The generated body is shown verbatim and must pass the same sandbox
// as a user script. More complex goals take the author / review path.
const words=[
  ['mean',/平均值?|均值|\b(?:avg|average|mean)\b/i,'平均值'],
  ['max',/最大值?|最高值?|\bmax\b/i,'最大值'],
  ['min',/最小值?|最低值?|\bmin\b/i,'最小值'],
  ['sum',/合计|总计|汇总|求和|总和|总额|\bsum\b/i,'合计'],
  ['count',/记录数|条数|计数|行数|\bcount\b/i,'记录数']
] as const
const numeric=/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i
export function describeData(data:Data){
  if(!data.headers.length)return '文本 '+data.text.length+' 字'
  const rows=data.rows
  const size=rows.length+' 行、'+data.headers.length+' 列'
  const details=data.headers.slice(0,12).map(h=>{
    const values=rows.map(r=>Object.hasOwn(r,h)?r[h]:null)
    const present=values.filter(v=>v!=null&&String(v).trim()!=='')
    const numbers=present.filter(v=>['number','string'].includes(typeof v)&&numeric.test(String(v).trim())&&Number.isFinite(Number(v)))
    return h.slice(0,48)+'（空 '+(values.length-present.length)+'，数值 '+numbers.length+'）'
  }).join('，')
  return size+'。'+details+(data.headers.length>12?' …':'')
}
// A whole-expression match matters here. Dropping an unrecognised filter,
// discount or unit conversion would silently change an invoice total.
function paired(goal:string,headers:string[]){
  const columns=headers.filter(h=>goal.includes(h)).sort((a,b)=>goal.indexOf(a)-goal.indexOf(b))
  if(columns.length<2||columns.length>3||/[ⓐⓑⓖ]/.test(goal))return
  const group=columns.length===3?columns.shift():undefined
  const [a,b]=columns
  let expr=goal
  for(const [i,name] of [a,b,group].entries()){
    if(!name)continue
    if(expr.split(name).length!==2)return
    expr=expr.replace(name,['ⓐ','ⓑ','ⓖ'][i])
  }
  expr=expr.replace(/[\s「」“”。，,]/g,'').replace(/^(?:请)?(?:帮我|给我)?/,'')
  if(group){
    if(!/^(?:按(?:照)?|根据|每个|各)ⓖ(?:分组)?/.test(expr))return
    expr=expr.replace(/^(?:按(?:照)?|根据|每个|各)ⓖ(?:分组)?/,'')
  }
  expr=expr.replace(/^(?:把|将|计算|统计)?(?:每行的?)?/,'')
  const aggregate=/^(?:合计|总计|求和|加总|汇总|总和)/
  if(aggregate.test(expr))expr=expr.replace(aggregate,'')
  else{
    const suffix=/(?:的|再|后再|之后)?(?:合计|总计|求和|加总|汇总|总和)$/
    if(!suffix.test(expr))return
    expr=expr.replace(suffix,'')
  }
  const op=/^ⓐ(?:乘以?|[×*])ⓑ$/.test(expr)?'×':/^ⓐ(?:加上?|\+)ⓑ$/.test(expr)?'+':/^ⓐ(?:减去?|-)ⓑ$/.test(expr)?'-':null
  if(!op)return
  return {group,a,b,op}
}

// Scale each number before doing arithmetic. Bound both the exponent and
// returned integer to avoid allocating huge powers or publishing lost digits.
const scaled=(mean:boolean)=>[
  'function decimal(v, column) {',
  '  if (!["number","string"].includes(typeof v) || !'+numeric+'.test(String(v).trim())) invalid("NUMBER", column)',
  '  const [body, exponent] = String(v).trim().toLowerCase().split("e")',
  '  const digits = (body.split(".")[1] || "").length - Number(exponent || 0)',
  '  if (Math.abs(digits) > 30 || body.length > 48) invalid("PRECISION", column)',
  '  return [BigInt(body.replace(".","")),digits]',
  '}',
  'function totalOf(list) {',
  '  let sum = 0n, scale = 0',
  '  for (const [value, digits] of list) {',
  '    if (digits > scale) { sum *= 10n ** BigInt(digits-scale); scale = digits }',
  '    sum += value * 10n ** BigInt(scale-digits)',
  '  }',
  '  while (scale > 0 && sum % 10n === 0n) { sum /= 10n; scale-- }',
  '  if (sum > 9007199254740991n || sum < -9007199254740991n) throw Error("TOTAL_PRECISION")',
  // Divide in decimal before the one conversion to Number. With at most
  // 20,000 rows and 30 decimal places, 64 guard digits also cover repeats.
  mean?'  sum = sum * 10n ** 64n / BigInt(list.length); scale += 64':'',
  '  return Number(String(sum) + "e-" + scale)',
  '}'
]
export function recipe(goal:string,data:Data){
  const pair=paired(goal,data.headers)
  const {headers,rows}=data
  if(!headers.length||!rows.length||!pair&&/(?:筛选|剔除|排序|去重|去掉|超过|不足|大于|小于|低于|高于|条件|只看|仅|大概|中位|涨幅|变化|环比|同比|方差|差异|翻倍|预估|分位|对比|趋势|比率|占比|[<>%≥≤=*/]|(?:top|where|filter|except)\b)/i.test(goal))return
  const referenced=headers.filter(h=>goal.includes(h))
  // Do not read the boundary between “合计” and “数量” as a second
  // operation (“计数”). Keep the gap so unrelated fragments cannot join.
  const operation=referenced.reduce((text,h)=>text.replaceAll(h,' '),goal)
  const selected=pair?[words[3]]:words.filter(([,pattern])=>pattern.test(operation))
  if(selected.length!==1)return
  const [kind,,label]=selected[0]
  const groups=pair?(pair.group?[pair.group]:[]):referenced.filter(h=>['按','根据','每个','各','以','依照','按照','分组字段'].some(p=>goal.replace(/\s/g,'').includes(p+h.replace(/\s/g,''))))
  if(!pair&&(groups.length>1||!groups.length&&/按|分组|各|每|group/i.test(goal)))return
  const group=groups[0]
  const values=referenced.filter(h=>h!==group)
  if(!pair&&values.length!==(kind==='count'?0:1))return
  const field=pair?.a??values[0]
  const remainder=goal.split(group||'\0').join('').split(field||'\0').join('')
    .replace(selected[0][1],'').replace(/(?:请|帮我|给我|计算|求出|给出|生成|制作|一[个份]|分析|工具|分组|按|照|依|根据|依据|每个|每|的|以|各|统计|分|并|记录|数据|所有|全部|[，,。、「」“”‘’\s])/g,'')
  if(!pair&&remainder)return
  const title=(group?'按「'+group+'」分别计算':'计算')+(pair?'每行「'+pair.a+'」'+pair.op+'「'+pair.b+'」后':field?'「'+field+'」':'')+label
  const decimal=kind==='mean'||kind==='sum'
  const code=[
    ...(decimal?scaled(kind==='mean'):[]),
    pair?'const second = '+JSON.stringify(pair.b):'',
    'const groups = new Map()',
    group?'const group = '+JSON.stringify(group):'',
    field?'const field = '+JSON.stringify(field):'',
    'if (!rows.length) throw Error("empty")',
    group||field?'let record = 0':'',
    group||field?'function invalid(reason, column) { throw Error("CELL_" + reason + ":" + record + ":" + (headers.indexOf(column) + 1)) }':'',
    'for (const row of rows) {',
    group||field?'  record++':'',
    group?'  if (!Object.hasOwn(row,group) || row[group] == null || !["number","string"].includes(typeof row[group]) || !String(row[group]).trim()) invalid("GROUP", group)':'',
    group?'  const key = row[group]':'  const key = "全部"',
    '  if (!groups.has(key)) groups.set(key, [])',
    field?'  const raw = Object.hasOwn(row,field) ? row[field] : null':'',
    ...(pair?[
      '  const [x,p] = decimal(raw, field)',
      '  const [y,q] = decimal(Object.hasOwn(row,second) ? row[second] : null, second)',
      ...(pair.op==='×'?['  groups.get(key).push([x*y,p+q])']:[
        '  const places = Math.max(p,q)',
        '  groups.get(key).push([x * 10n ** BigInt(places-p) '+pair.op+' y * 10n ** BigInt(places-q), places])'
      ])
    ]:decimal?['  groups.get(key).push(decimal(raw, field))']:field?[
      '  if (!["number","string"].includes(typeof raw) || !'+numeric+'.test(String(raw).trim()) || !Number.isFinite(Number(raw))) invalid("NUMBER", field)',
      '  groups.get(key).push(Number(raw))'
    ]:['  groups.get(key).push(1)']),
    '}',
    'return Array.from(groups, ([key, list]) => {',
    '  const value = '+({sum:'totalOf(list)',mean:'totalOf(list)',min:'Math.min(...list)',max:'Math.max(...list)',count:'list.length'}[kind]),
    '  return {组: key, '+JSON.stringify(label)+': value'+(kind==='count'?'':', 记录数: list.length')+'}',
    '})'
  ].filter(Boolean).join('\n')
  return {title,code,metric:label,columns:[group,field,pair?.b].filter((h):h is string=>!!h)}
}
