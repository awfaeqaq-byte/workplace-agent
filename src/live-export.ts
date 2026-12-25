import engine from '../shared/monitor.mjs?raw'
import type {LiveJob, LiveProgram} from '../shared/live.ts'

// Narrow the download to the portable rule set. A job and even its display
// strings (name, description, findings) can contain source material.
function portable(job:LiveJob){
  const tool=job.runs[0]?.tool
  if(job.status!=='active'||!tool?.program||!tool.version||tool.version!==job.approved)return
  const {fields,terms}=tool.program
  if(!Array.isArray(fields)||!Array.isArray(terms)||(!fields.length&&!terms.length))return
  // oxlint-disable-next-line no-control-regex -- Reject or strip control bytes at the input boundary.
  const label=(s:string)=>typeof s==='string'&&!!s.trim()&&!/https?:\/\/|[\u0000-\u001f]/i.test(s)
  if(!label(tool.version)||terms.some(t=>!label(t)))return
  const groupBy=tool.program.groupBy
  if(groupBy&&!label(groupBy))return
  const rules:LiveProgram={fields:[],terms:terms.slice(),groupBy}
  for(const {name,unit,op,limit,formula,warning} of fields){
    if(!label(name)||(unit!==''&&!label(unit))||!['delta','<','>','≤','≥'].includes(op))return
    if(op!=='delta'&&!Number.isFinite(limit))return
    if(formula&&!label(formula)||warning&&!label(warning))return
    rules.fields.push({name,unit,op,limit,formula,warning})
  }
  // JSON is read as text. Escape HTML end tags and separators even inside labels.
  return JSON.stringify({version:tool.version,program:rules}).replace(/[<>&\u2028\u2029]/g,
    ch=>'\\u'+ch.charCodeAt(0).toString(16).padStart(4,'0'))
}

export function downloadTool(job:LiveJob){
  const data=portable(job)
  if(!data)return false
  const nonce=btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(18))))
  const html=offlinePage(nonce,data)
  const link=document.createElement('a')
  link.href=URL.createObjectURL(new Blob([html],{type:'text/html;charset=utf-8'}))
  link.download='Nexus-离线复核-'+job.approved!.replace(/[^\w.-]/g,'_').slice(0,64)+'.html'
  link.click()
  window.setTimeout(()=>URL.revokeObjectURL(link.href),15_000)
  return true
}

function offlinePage(nonce:string,data:string){
  return String.raw`<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'none'; form-action 'none'; base-uri 'none'; object-src 'none'">
<meta name="referrer" content="no-referrer">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Nexus · 离线复核工具</title>
<style nonce="${nonce}">
*{box-sizing:border-box}
body{margin:0;color:#193d39;background:#f4f7f5;font:15px/1.7 system-ui,"PingFang SC","Microsoft YaHei",sans-serif;overflow-wrap:anywhere}
main{max-width:1100px;margin:0 auto;padding:clamp(14px,4vw,46px) 15px}
header,.panel{border-radius:16px;padding:clamp(17px,2.5vw,27px)}
header{background:#124d43;color:white}
header p{color:#d4eee2}
strong{font:700 21px system-ui;letter-spacing:-.7px}
.tag{display:inline-block;color:#dcf7ee;border:1px solid #87b3a6;border-radius:6px;padding:3px 9px;font-size:13px}
.row{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:9px}
.grid{display:grid;gap:16px;grid-template-columns:minmax(0,1.6fr) minmax(270px,1fr);margin:16px 0;align-items:start}
.panel{border:1px solid #dce7e1;background:white}
h1,h2,h3,p,ul{margin:0}
h1{font-size:clamp(22px,3.3vw,29px);margin:16px 0 4px}
h2,summary{font-size:17px;font-weight:650}
h3{font-size:15px;margin:17px 0 6px}
ul{padding-left:20px}
li+li{margin-top:5px}
p,small{font-size:13px;color:#54706a}
summary{cursor:pointer}
details p,.panel>p{margin-top:10px}
textarea,button{font:inherit;padding:9px 14px;border:1px solid #cadbd3;background:white;color:#12534a;border-radius:9px}
button{font-size:14px;font-weight:560;cursor:pointer;min-height:41px}
button:hover{background:#eef6f2}
button:disabled{cursor:default;opacity:.65}
.primary{background:#006b55;color:white;border-color:transparent}
.primary:hover{background:#055447}
:focus-visible{outline:3px solid #ed9a50;outline-offset:3px}
textarea{display:block;width:100%;resize:vertical;min-height:150px;margin:13px 0;color:#153c35;font-family:ui-monospace,monospace;line-height:1.65}
#msg{font-size:14px;margin-top:14px}
#msg:empty{display:none}
#msg,.warn{color:#934219}
#rules li,#keywords,.hit{color:#096454;font-weight:580}
#keywords{font-size:14px}
#answer{scroll-margin-top:16px}
#summary{background:#ebf7f0;border-radius:10px;color:#0b5f50;font-size:15px;padding:12px 16px}
#answer li{white-space:pre-wrap}
#answer .alert{color:#8d491c;font-weight:630}
@media(max-width:790px){.grid{grid-template-columns:minmax(0,1fr)}textarea{font-size:16px}.row{gap:6px}}
</style>
</head>
<body>
<main>
  <header>
    <div class="row"><strong>Nexus</strong><span id="version" class="tag"></span></div>
    <h1>离线复核工具</h1>
    <p>本页只在当前浏览器计算。文件内含获准使用的字段、关注词和规则，不含原始资料和历史记录。</p>
  </header>
  <noscript>请使用启用 JavaScript 的浏览器打开此文件。</noscript>
  <div class="grid">
    <section class="panel">
      <div class="row">
        <h2><label for="input">待核资料</label></h2>
        <input type="file" id="file" accept=".csv,.tsv,.json,.txt,.md" hidden>
        <button type="button" id="pick">导入文件</button>
      </div>
      <p id="hint">粘贴文本或导入 UTF-8 文件。支持带表头的 CSV、TSV 和由记录组成的 JSON 数组。</p>
      <textarea id="input" rows="7" spellcheck="false" autocomplete="off" aria-describedby="hint" placeholder="粘贴需要复核的新资料"></textarea>
      <div class="row">
        <small id="count">0 / 30,000</small>
        <div class="row">
          <button id="clear" type="button">清空</button>
          <button id="run" class="primary" type="button">开始复核</button>
        </div>
      </div>
      <div id="msg" role="alert"></div>
    </section>
    <details class="panel" open>
      <summary>查看规则</summary>
      <section id="numeric">
        <h3>字段与触发条件</h3>
        <ul id="rules"></ul>
        <p>每组以最后一行为当前值。至少有三个有效历史值时对比中位数，否则对比上一行。请按时间先后排列资料，并保持字段名和单位一致。</p>
      </section>
      <section id="text">
        <h3>关注词</h3>
        <p id="keywords"></p>
        <p>不区分英文字母大小写，按字面查找。命中只表示原文提及，仍需人工核对语境。</p>
      </section>
    </details>
  </div>
  <section id="answer" class="panel" hidden tabindex="-1">
    <h2>复核结果</h2>
    <p id="summary" role="status"></p>
    <div id="output"></div>
  </section>
</main>
<script type="application/json" id="data">${data}</script>
<script type="module" nonce="${nonce}">
${engine}
const byId=id=>document.getElementById(id)
const {version,program}=JSON.parse(byId('data').textContent)
const {fields,terms}=program
const input=byId('input'),file=byId('file'),answer=byId('answer'),output=byId('output')
function node(parent,tag,text,style=''){
  const el=document.createElement(tag)
  el.textContent=text
  if(style)el.className=style
  parent.append(el)
  return el
}
byId('version').textContent='版本 '+version
byId('numeric').hidden=!fields.length
for(const f of fields){
  const rule=f.op==='delta'?'对比变化'+(f.unit?'（'+f.unit+'）':''):f.op+' '+f.limit+f.unit+' 时提示'
  node(byId('rules'),'li',f.name+(f.formula?' = '+f.formula:'')+'　'+rule)
}
byId('text').hidden=!terms.length
byId('keywords').textContent=terms.join('、')
function resetResult(){
  output.replaceChildren()
  answer.hidden=true
  byId('summary').textContent=''
  byId('msg').textContent=''
  byId('count').textContent=input.value.length.toLocaleString('zh-CN')+' / 30,000'
}
function clear(){
  input.value=''
  file.value=''
  resetResult()
}
input.addEventListener('input',resetResult)
byId('clear').onclick=()=>{clear();input.focus()}
window.addEventListener('pagehide',clear)
byId('pick').onclick=()=>file.click()
file.onchange=async()=>{
  const selected=file.files[0]
  file.value=''
  if(!selected)return
  const controls=[input,byId('pick'),byId('run'),byId('clear')]
  for(const c of controls)c.disabled=true
  resetResult()
  try{
    if(selected.size>128000)throw Error()
    const value=new TextDecoder('utf-8',{fatal:true}).decode(await selected.arrayBuffer()).replace(/\r\n?/g,'\n')
    if(!value.trim()||value.includes('\0')||value.length>30000)throw Error()
    input.value=value
    resetResult()
  }catch{
    byId('msg').textContent='文件未导入。请使用非空的 UTF-8 文本，最多 30,000 字符。'
  }finally{
    for(const c of controls)c.disabled=false
  }
}
function section(title,rows,style=''){
  if(!rows.length)return
  node(output,'h3',title,style)
  const list=node(output,'ul','',style)
  for(const row of rows)node(list,'li',row)
}
byId('run').onclick=()=>{
  resetResult()
  if(!input.value.trim()||input.value.length>30000){
    byId('msg').textContent='请先填写需要复核的资料，最多 30,000 字符。'
    input.focus()
    return
  }
  try{
    const result=runRules(input.value,program)
    const {metrics,hits,matched,excerpts,warnings}=result
    const summary=[]
    if(fields.length)summary.push(metrics.length+' 项指标',hits.length+' 项触发')
    if(terms.length)summary.push(matched.length+' 个关注词命中')
    byId('summary').textContent=summary.join('　·　')
    section('需要核对的地方',warnings,'warn')
    section('已触发的条件',hits,'alert')
    section(hits.length?'其余指标':'指标对比',metrics.filter(m=>!m.hit).map(m=>m.notice))
    section('命中的关注词',matched,'hit')
    section('原文节选（最多四段）',excerpts)
    if(!output.childElementCount)node(output,'p','未找到符合当前规则的内容。')
    answer.hidden=false
    answer.focus({preventScroll:true})
    answer.scrollIntoView({block:'nearest'})
  }catch{
    byId('msg').textContent='复核未完成，请检查字段、文件格式和资料长度。'
  }
}
</script>
</body>
</html>`
}
