// Same portable evaluator on the server and inside the exported offline HTML.
// All instructions are data. Inputs never become JavaScript or spreadsheet expressions.
const normalized=s=>s.replaceAll('％','%').replaceAll('（','(').replaceAll('）',')').trim()
const knownUnit=/^(?:%|万元|美元|元|小时|分钟|台|件|吨|天|人|秒|次|个|千克|kg|ms|kWh)$/
function headerInfo(label){
  const name=normalized(label)
  const explicit=name.match(/^(.+?)\s*(?:\(\s*([^()]+?)\s*\)|\[\s*([^\][]+?)\s*\]|\/\s*(\S+))$/)
  const unit=explicit?.slice(2).find(Boolean)
  if(unit&&knownUnit.test(unit))return {name,base:explicit[1].trim(),unit}
  // Single characters like 人 and 天 can be part of the name itself.
  const suffix=name.match(/^(.+?)(分钟|小时|万元|美元|千克|%)(?:数)?$/)
  return suffix?{name,base:suffix[1].trim(),unit:suffix[2]}:{name,base:name,unit:''}
}
function numeric(s){
  const m=s.replaceAll('％','%').match(/^([￥¥$]?)\s*([+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)\s*(\S*)$/)
  if(!m||m[3]&&!knownUnit.test(m[3]))return null
  const value=Number(m[2].replaceAll(',',''))
  if(!Number.isFinite(value)||Math.abs(value)>Number.MAX_SAFE_INTEGER)return null
  const currency=m[1]==='$'?'美元':m[1]?'元':''
  return {value,unit:m[3]||currency,conflict:!!(currency&&m[3]&&m[3]!==currency)}
}
// Build derived columns only when the operands are unambiguous. Each row is
// evaluated separately so neither dates nor similarly named groups get mixed.
function compose(cols,rows,warnings){
  const columns=cols.map(headerInfo)
  const formulas=new Map()
  const unique=names=>{
    const indexes=columns.flatMap(({base},i)=>names.includes(base)?[i]:[])
    return indexes.length===1?indexes[0]:-1
  }
  function add(name,left,right,mode){
    const a=unique(left),b=unique(right)
    if(a<0||b<0||columns.some(c=>c.base===name))return
    const values=i=>rows.map(r=>numeric(r[i]))
    const x=values(a),y=values(b)
    const unit=(v,i)=>{
      const all=new Set(v.filter(Boolean).map(s=>s.unit||columns[i].unit))
      if(columns[i].unit)all.add(columns[i].unit)
      return all.size===1?[...all][0]:null
    }
    const u=unit(x,a)
    const ratio=mode!=='minus'
    if(u===null||unit(y,b)!==u||u==='%'||[...x,...y].some(v=>v?.conflict)){
      warnings.push(name+' 的两个来源单位不一致，已跳过推导。')
      return
    }
    const formula=mode==='margin'?'('+cols[a]+' − '+cols[b]+') ÷ '+cols[a]+' × 100%':
      cols[a]+(ratio?' ÷ ':' − ')+cols[b]+(ratio?' × 100%':'')
    const result=rows.map((_,i)=>{
      if(!x[i]||!y[i])return ''
      const p=x[i].value,q=y[i].value
      if(mode==='rate'&&(p<0||q<=0||p>q)||mode==='margin'&&p<=0)return ''
      const n=mode==='margin'?(p-q)/p*100:mode==='rate'?p/q*100:p-q
      if(!Number.isFinite(n)||Math.abs(n)>Number.MAX_SAFE_INTEGER)return ''
      return String(Number(n.toFixed(8)))+(ratio?'%':u)
    })
    if(result.includes(''))warnings.push(name+' 有行缺少有效分量、分母非正或计数矛盾，这些行留空。')
    if(!result.some(Boolean))return
    cols.push(name)
    rows.forEach((r,i)=>r.push(result[i]))
    formulas.set(name,formula)
  }
  const income=['营业收入','销售收入','主营业务收入'],cost=['营业成本','销售成本','主营业务成本']
  add('毛利',income,cost,'minus')
  add('毛利率',income,cost,'margin')
  add('可用库存',['在库数量','账面库存','库存量','库存'],['预留数量','已占用','占用库存','已预留'],'minus')
  add('良品率',['合格数','良品数','合格数量'],['检测总数','检验数','抽检数','检测数量'],'rate')
  add('废品率',['废品数','报废数'],['生产总数','总产量'],'rate')
  add('转化率',['成交数','转化数'],['询盘数','有效询盘数','线索数'],'rate')
  return formulas
}

// Preserve the original row for metadata (for example quote expiry). Keep the
// group definition identical to the offline calculator. Do not copy raw cells
// into measure() results, saved programs or warnings.
const groupName=/^(?:(?:设备|机器|机台|机械臂|机组|资产|产线|生产线)(?:编号|号|ID|编码|名称|型号)?|型号|产品|品名|仓库|仓库编号|车间|班组|客户|名称|地区|名称编号|部门|类别|项目|分组|(?:machine|device|equipment|asset|line)(?:[ _-]?(?:id|name|no|number|code|model))?|group|name|region|category|product|warehouse)$/i
export function readTable(input) {
  const none={cols:[],rows:[],groupCols:[],groupBy:'',warnings:[],structured:false}
  let structured=true
  let raw=input.trim().replace(/^\uFEFF/,'')
  if(!raw)return none
  if(raw.length>30000)throw Error('一次最多读取三万字符。')
  let rows=[],cols=[]
  if(raw.startsWith('{')||raw.startsWith('[')){
    try{
      let data=JSON.parse(raw)
      if(!Array.isArray(data)&&data&&typeof data==='object')data=Object.values(data).find(Array.isArray)??[data]
      if(Array.isArray(data)&&data.every(x=>x&&typeof x==='object'&&!Array.isArray(x))){
        cols=[...new Set(data.flatMap(x=>Object.keys(x)))]
        if(cols.length>60)return {...none,warnings:['表头需唯一且非空，最多 60 列。已停止计算。']}
        rows=data.map(x=>cols.map(c=>Object.hasOwn(x,c)?String(x[c]??'').trim():''))
      }
    }catch{/* An excerpt from a JSON feed can be truncated. Treat it as text. */}
  }
  if(!rows.length){
    const first=raw.split(/\r?\n/,1)[0]
    const sep=first.includes('\t')?'\t':first.includes(',')?',':first.includes('，')?'，':''
    if(!sep&&raw.includes('\n')&&first.trim().length<=60&&/\p{L}/u.test(first)){
      const values=raw.split(/\r?\n/).slice(1).map(s=>s.trim()).filter(Boolean)
      if(values.length&&values.every(numeric)){
        cols=[first.trim()]
        rows=values.map(s=>[s])
      }
    }else if(sep&&raw.includes('\n')){
      let quoted=false,line=[],cell=''
      for(let i=0;i<=raw.length;i++){
        const ch=raw[i]??'\n'
        if(ch==='"'){
          if(quoted&&raw[i+1]==='"'){cell+='"';i++}
          else quoted=!quoted
        }else if(!quoted&&(ch===sep||ch==='\n')){
          line.push(cell.trim());cell=''
          if(ch==='\n'){if(line.some(Boolean))rows.push(line);line=[]}
        }else cell+=ch
      }
      cols=rows.shift()??[]
      if(quoted||!rows.length||cols.length<2||rows.some(r=>r.length!==cols.length)){
        if(first.includes('\t')||/^[^，。！？]{0,40},/.test(first)&&/,\s*[-\d]/.test(raw))
          return {...none,warnings:['表格各行列数不同或引号不配对，已停止计算。']}
        rows=[];cols=[]
      }
    }
  }
  if(!rows.length){
    const pairs=[...raw.matchAll(/(?:^|[\n；;，,。])\s*([^\n:：=，,；;。]{1,32})\s*[:：=]\s*([-+]?\d+(?:\.\d+)?\s*(?:[%％]|万元|美元|元|小时|分钟|台|件|吨|天|人|秒|次|个|千克|kg|ms|kWh)?)\s*(?=$|[\n；;，,。])/g)]
    // A clock at the end of a sentence also matches "label: number".
    // Test the colon itself, keeping explicit units, equals signs and
    // identifiers such as A01: 12 usable for actual measurements.
    const readings=pairs.filter(([match])=>!/(?:^|[^a-z\d]|\d{4}-\d\d-\d\dT)(?:[01]?\d|2[0-3])\s*[:：]\s*[0-5]\d\s*$/i.test(match))
    if(!readings.length)return none
    structured=false
    cols=readings.map(x=>x[1].trim());rows=[readings.map(x=>x[2].trim())]
  }
  if(cols.length>60||cols.some(x=>!x||x.length>60)||new Set(cols).size!==cols.length)
    return {...none,warnings:['表头需唯一且非空，最多 60 列。已停止计算。']}
  const groupCols=cols.flatMap((c,i)=>groupName.test(c)?[i]:[])
  const groupBy=groupCols.map(i=>cols[i]).join(' / ')
  return {cols,rows,groupCols,groupBy,warnings:[],structured}
}
export function measure(input) {
  return measureTable(readTable(input),false)
}
// A machine's columns must be validated against its own observations. Copy
// only those rows because compose() appends derived cells to the input.
export function measureRows(table,rows){
  return measureTable({...table,cols:table.cols.slice(),rows:rows.map(row=>row.slice()),warnings:[]},true)
}
function measureTable({cols,rows,groupCols,groupBy,warnings},history) {
  if(!rows.length)return {fields:[],metrics:[],groupBy,warnings,rows:0,kind:'text'}
  const metrics=[],fields=[]
  const formulas=compose(cols,rows,warnings)
  const groups=new Map()
  for(const r of rows){
    const keys=groupCols.map(i=>r[i])
    if(keys.some(x=>!x||x.length>80||x.includes(' / ')||x.includes(' · '))){
      if(!warnings.length)warnings.push('有记录缺少分组名称、含分隔符或超过 80 字，已跳过。')
      continue
    }
    const k=keys.join(' / ')
    if(!groups.has(k))groups.set(k,[])
    groups.get(k).push(r)
  }
  if(groups.size>12)warnings.push('分组过多，仅核查最先出现的 12 组。')
  for(const [i,c] of cols.entries()){
    if(groupCols.includes(i)||/日期|时间戳|编号|电话|代码|序号|年份|^(id|date|time|timestamp|year)$/i.test(c))continue
    const sample=rows.map(r=>numeric(r[i])).filter(Boolean)
    if(!sample.length)continue
    const declared=headerInfo(c).unit
    const units=[...new Set(sample.map(s=>s.unit||declared))]
    if(units.length>1||declared&&units[0]!==declared||sample.some(s=>s.conflict)){
      warnings.push(c+' 的表头或各行单位不一致，已停止比较。')
      continue
    }
    const unit=units[0]
    fields.push({name:c,unit,...(formulas.has(c)?{formula:formulas.get(c)}:{})})
    for(const [group,rs] of [...groups].slice(0,12)){
      const label=(group?group+' · ':'')+c
      const last=numeric(rs.at(-1)[i])
      if(!last){warnings.push(label+' 最后一行缺值或格式异常，不补零。');continue}
      const previous=rs.length>1?numeric(rs.at(-2)[i])?.value:undefined
      const values=rs.slice(0,-1).map(r=>numeric(r[i])?.value)
      // Preserve gaps in the last ten observation dates. A much older value
      // must not be substituted when comparing the same period on two lines.
      const recent=history?values.slice(-10).filter(x=>x!=null):undefined
      const prior=values.filter(x=>x!=null).sort((x,y)=>x-y)
      const n=prior.length
      const median=n>=3?(prior[Math.floor(n/2)]+prior[Math.floor((n-1)/2)])/2:undefined
      metrics.push({label,groupBy,field:c,value:last.value,unit,previous,median,n,...(history&&{recent})})
    }
  }
  return {metrics,fields,groupBy,rows:rows.length,kind:fields.length?'table':'text',warnings:warnings.slice(0,10)}
}

export function compileRules(goal,fields){
  const text=normalized(goal)
  const labels=new Map()
  for(const f of fields){
    const {name,base,unit}=headerInfo(f.name)
    const names=new Set([name,base])
    if(['小时','分钟','秒'].includes(unit)&&!/(时长|时间)$/.test(base)){
      names.add(base+'时长')
      names.add(base+'时间')
    }
    for(const key of names){
      if(!key)continue
      if(!labels.has(key))labels.set(key,[])
      labels.get(key).push(f)
    }
  }
  const longest=[...labels.keys()].sort((a,b)=>b.length-a.length)
  const rules=new Map()
  // Scan every mention. A longer field consumes its whole name, so 单价
  // cannot inherit a threshold from 折后单价. No header is executed as regex.
  for(let i=0;i<text.length;i++){
    const name=longest.find(n=>text.startsWith(n,i))
    if(!name)continue
    const before=text.slice(Math.max(0,i-8),i).trimEnd().at(-1)||''
    const left=text[i-1]||''
    i+=name.length-1
    if(/[不非未无]/.test(before)||/\w/.test(left)&&/^\w/.test(name))continue
    const next=text.slice(i+1,i+101)
    const m=next.match(/^\s*(?:\(\s*([^()]{1,10}?)\s*\))?\s*[:：]?\s*(?:一旦|若|如果|指标|为|出现|在|数值|值|降至|升至)?\s*(低于|小于|高于|超过|大于|至少|不低于|不超过|<=|>=|<|>|≥|≤)\s*([￥¥$]?)\s*([-+]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)(?![\d.]|,\d)\s*(%|万元|美元|元|小时|分钟|台|件|吨|天|人|秒|次|个|千克|kg|ms|kWh)?/)
    if(!m)continue
    const [,annotation,comparison,currency,amount,suffix]=m
    const specified=[headerInfo(name).unit,annotation,currency==='$'?'美元':currency?'元':'',suffix].filter(Boolean)
    // Never truncate unknown scales (10 万, 2 亿) or compound units (元/件)
    // to a bare number. Conversion and exchange rates require human review.
    const unsupported=/^(?:万|亿|千|百|人民币|美金|日元|欧元|港币|港元|公斤|毫秒|小时|分钟|kWh|USD|CNY|RMB|[%￥¥$/])/i.test(next.slice(m[0].length).trimStart())
    const limit=Number(amount.replaceAll(',',''))
    const op=['低于','小于','<'].includes(comparison)?'<':['高于','超过','大于','>'].includes(comparison)?'>':['不超过','<=','≤'].includes(comparison)?'≤':'≥'
    const choices=labels.get(name)
    const matched=choices.filter(f=>specified.every(u=>u===f.unit))
    for(const f of matched.length?matched:choices){
      const old=rules.get(f)
      if(old?.warning)continue
      let warning=''
      if(unsupported)warning=f.name+' 的阈值单位无法直接比较，请改用与表头相同的单位。'
      else if(!matched.length)warning=f.name+(f.unit?' 的单位与阈值单位不一致，请统一单位。':' 未标明单位，请在表头或各行补充单位。')
      else if(matched.length>1)warning=name+' 对应多列，请在职责中写出完整表头及单位。'
      else if(!Number.isFinite(limit)||Math.abs(limit)>Number.MAX_SAFE_INTEGER)warning=f.name+' 的阈值超出可计算范围。'
      else if(old&&(old.op!==op||old.limit!==limit))warning=f.name+' 对应多个不同阈值，请只保留一个。'
      rules.set(f,warning?{...f,op:'delta',warning}:{...f,op,limit})
    }
  }
  return fields.map(f=>rules.get(f)??{...f,op:'delta'})
}
export function runRules(input,program){
  const t=measure(input)
  const hits=[],warnings=[...t.warnings],metrics=[]
  if(program.groupBy!==undefined&&program.groupBy!==t.groupBy){
    warnings.push('分组字段变化，已停止使用原工具。')
    return {metrics,hits,matched:[],excerpts:[],warnings,rows:t.rows}
  }
  const fmt=n=>Number(n.toFixed(4)).toString()
  for(const rule of program.fields){
    if(rule.warning)warnings.push(rule.warning)
    if(!t.fields.some(f=>f.name===rule.name&&rule.unit===f.unit&&rule.formula===f.formula)){
      warnings.push(rule.name+' 缺失或单位发生变化，不能沿用原口径。')
      continue
    }
    for(const m of t.metrics.filter(m=>m.field===rule.name)){
      const v=m.value
      const hit=rule.op==='>'?v>rule.limit:rule.op==='<'?v<rule.limit:rule.op==='≥'?v>=rule.limit:rule.op==='≤'?v<=rule.limit:false
      const status=rule.op==='delta'?'':hit?'触发':'未触发'
      const baseline=m.median??m.previous
      const dif=baseline==null?0:v-baseline
      const gap=baseline==null?'':('，比'+(m.median!=null?'前 '+m.n+' 个有效值的中位数':'上一行')+
        (dif===0?'持平':(dif>0?'高 ':'低 ')+fmt(Math.abs(dif))+(m.unit==='%'?' 个百分点':m.unit)))
      const notice=m.label+' 为 '+fmt(v)+m.unit+gap+(status?'，'+status+'「'+rule.op+rule.limit+m.unit+'」':'')
      metrics.push({...m,hit,status,notice})
      if(hit)hits.push(notice)
    }
  }
  const text=input.replace(/\r\n/g,'\n')
  const matched=program.terms.filter(w=>text.toLowerCase().includes(w.toLowerCase()))
  const lines=text.split(/[\n。！？；]+/).map(s=>s.trim()).filter(Boolean)
  const excerpts=lines.filter(s=>matched.some(w=>s.toLowerCase().includes(w.toLowerCase()))).slice(0,4).map(s=>s.slice(0,210))
  return {metrics,hits,matched,excerpts,warnings,rows:t.rows}
}
