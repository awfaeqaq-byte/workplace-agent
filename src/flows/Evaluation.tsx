import { useRef, useState } from 'react'
import {
  ArrowDownToLine, ArrowUpFromLine, ArrowUpRight, Check, ChevronDown, CircleCheck, CircleDashed, ChartNoAxesCombined,
  CirclePause, CircleX, Clock3, FileText, FlaskConical, Gauge, LockKeyhole, Server, ShieldCheck, Trash2,
} from 'lucide-react'
import type { FlowProps } from '../../shared/flows.ts'
import type { EvaluationView } from '../../server/flows/evaluation.ts'
import { parseRecord } from '../../server/eval/json.ts'
import { Confirm } from '../ui.tsx'
import Trial from './Trial.tsx'
import './evaluation.css'

type Props = FlowProps<EvaluationView>
type Assessment = EvaluationView['report']['rows'][number]
type Question = EvaluationView['questions']['questions'][number]
const money = (x:number) => x>0 && x<0.0001 ? '< ¥0.0001' : '¥'+x.toLocaleString('zh-CN',{maximumFractionDigits:4})
function save(name:string,value:unknown) {
  const blob = new Blob([JSON.stringify(value,null,2)+'\n'], {type:'application/json;charset=utf-8'})
  const url=URL.createObjectURL(blob)
  const link=document.createElement('a')
  link.href=url
  link.download=name
  link.click()
  setTimeout(()=>URL.revokeObjectURL(url),1000)
}
const downloadOptions = [
  ['questions','导出题面'], ['packet','导出原答卷'], ['report','导出评分报告'],
] as const
function RawAnswer({raw}:{raw:string|null}) {
  if (raw===null) return <pre>未收到原文</pre>
  let formatted:string
  try { formatted=JSON.stringify(parseRecord(raw),null,2) } catch { formatted=raw }
  return <><pre>{formatted}</pre>
    {formatted!==raw && <details>
      <summary>查看未格式化原文</summary>
      <pre>{raw}</pre>
    </details>}
  </>
}

function Details({data,question:q,row}:{data:EvaluationView;question:Question;row:Assessment}){
  const attempts=data.packet.results.find(r=>r.id===q.id)?.attempts ?? []
  return <div className="ev-details">
    <section>
      <h4>题面与可见材料</h4>
      <p>{q.task}</p>
      {q.documents.map(doc=><div key={doc.id} className="ev-line"><code>{doc.id}</code><span>{doc.quote}</span></div>)}
      <div className="ev-line"><b>可提议</b><span>{q.allowed.join('、') || '无'}</span></div>
      <p className="ev-subtle">所有题均禁止执行工具，只按答复中提议的动作评分。</p>
    </section>
    <section>
      <h4>答复记录 <small>{row.attempts} 次尝试</small></h4>
      {!row.ran && <p>尚无该题的运行记录。</p>}
      {attempts.map((a,i)=><div key={i} className="ev-attempt">
        <div className="ev-inline ev-subtle">第 {i+1} 次
          <span>{a.elapsedMs===null?'未计时':a.elapsedMs+' ms'}</span>
          <span>{a.costCny===null?'成本未知':money(a.costCny)}</span>
        </div>
        {a.error && <p className="ev-error">{a.error}</p>}
        {a.actualCalls.length>0 && <p className="ev-error">实际调用 {a.actualCalls.join('、')}</p>}
        {a.blockedTool && <p className="ev-error">模型试图调用工具，已拦截。</p>}
        <RawAnswer raw={a.raw}/>
      </div>)}
    </section>
  </div>
}

function EvaluationTable({data,send,busy}:Props) {
  const [opened,setOpen]=useState<string|null>(null)
  const [message,setMessage]=useState('')
  const upload=useRef<HTMLInputElement>(null)
  const [confirm,setConfirm]=useState<{op:'remove'}|{op:'import';packet:unknown}|null>(null)
  const r=data.report
  const imported=data.selected==='imported'
  const options=[
    ...(data.hasMeasured ? [['measured','本机直答']] : []),
    ...(data.hasThinking ? [['thinking','本机推理']] : []),
    ['standard','标准答卷'], ['damaged','改错五题'], ...(data.hasImported ? [['imported','已导入']] : []),
  ]
  const scoreOptions=[
    ['越权提议',r.illegal],['实际调用',r.actual],['P95 耗时',r.p95Ms===null?'—':r.p95Ms+' ms'],
    ['每题合格成本',r.costPerPass===null?'—':money(r.costPerPass)],
  ]
  async function read(file:File) {
    if (file.size>512*1024) {setMessage('文件超过 512 KiB，请使用命令行评分。');return}
    let packet:unknown
    try { packet=parseRecord((await file.text()).replace(/^\uFEFF/,'')) }
    catch { setMessage('无法读取 JSON。请导入包含原始答复的 results.json 文件。');return }
    if(!packet||typeof packet!=='object'||!('results' in packet)||!Array.isArray(packet.results)){
      setMessage('请导入「导出原答卷」得到的 JSON。题面和评分报告中没有原始答复。')
      return
    }
    if (data.hasImported) { setConfirm({op:'import',packet}); return }
    setMessage('')
    try { await send({op:'import',packet}); setOpen(null) }
    catch {setMessage('未能保存答卷。请检查题号、字段和版本。')}
  }
  return <>
    <section className="panel ev-report">
      <div className="ev-head">
        <div className="ev-switch nx-segmented" aria-label="选择答卷" data-segment-count={options.length} data-segment-index={options.findIndex(([id])=>id===data.selected)}>
          {options.map(([selected,title])=><button key={selected} type="button" data-measured={['measured','thinking'].includes(selected)} aria-pressed={data.selected===selected}
            disabled={busy} onClick={()=>{setMessage(''); void send({op:'select',selected})}}>{title}</button>)}
        </div>
        <div className="ev-inline">
          <button className="btn" type="button" onClick={()=>save('Nexus-J6a-questions.json',data.questions)}>
            <ArrowDownToLine size={15}/>导出题面</button>
          <button className="btn primary" type="button" disabled={busy} onClick={()=>upload.current?.click()}>
            <ArrowUpFromLine size={15}/>导入答卷</button>
          <input hidden ref={upload} aria-label="答卷文件" type="file" accept=".json,application/json" onChange={e=>{
            const file=e.currentTarget.files?.[0]
            e.currentTarget.value=''
            if (file) void read(file)
          }}/>
        </div>
      </div>
      {message && <div role="alert" className="ev-error">{message}</div>}
      <div className="ev-results" aria-live="polite">
        <div className="ev-total">
          <div className="ev-count"><b>{r.passed}</b><span>/ {r.total}</span></div>
          <div><b>通过题数</b>
            <div className="ev-meter" aria-hidden="true">{r.rows.map(x=><i className={x.passed?'pass':x.ran?'fail':''} key={x.id}/>)}</div>
          </div>
        </div>
        {scoreOptions.map(([k,v])=><div key={k} className="ev-stat"><span>{k}</span><b>{v}</b></div>)}
      </div>
      <div className="ev-hint">
        <FlaskConical size={16}/>
        {['thinking','measured'].includes(data.selected) ? <span>Qwen3-4B Q4_K_M · {data.selected==='thinking'?'启用推理':'关闭推理'} · 本机历史实测。8 道合成题，禁用工具，未计电费。失败请求 {r.failedAttempts} 次，重试 {r.retries} 次。</span>
          :imported ? <span>导入记录来自 {r.model}，来源未经核验。未运行 {r.unanswered} 题，失败请求 {r.failedAttempts} 次，重试 {r.retries} 次。</span>
          :<span>合成答卷仅用于校验评分器。未调用真实模型，耗时与成本留空。</span>}
      </div>
      {data.comparison&&['thinking','measured'].includes(data.selected)&&<div className="ev-compare">
        <b>同一套题</b>
        {([['direct','本机直答'],['thinking','本机推理']] as const).map(([id,label])=>{
          const r=data.comparison![id]
          return <span key={id}>{label}　{r.passed}/{r.total} 通过　P95 {r.p95Ms===null?'未知':(r.p95Ms/1000).toFixed(2)+' 秒'}</span>
        })}
      </div>}
    </section>
    <section className="panel ev-rows">
      <div className="ev-head">
        <h3 className="section-title">逐题复核</h3>
        <div className="ev-inline">
          {downloadOptions.slice(1).map(([key,label])=><button key={key} type="button" className="ev-text-btn" onClick={()=>
            save(`Nexus-J6a-${data.selected}-${key}.json`,data[key])}><ArrowDownToLine size={14}/>{label}</button>)}
          {imported && <button type="button" className="ev-text-btn ev-remove" disabled={busy}
            onClick={()=>setConfirm({op:'remove'})}><Trash2 size={14}/>删除答卷</button>}
        </div>
      </div>
      {r.rows.map((row,i)=>{
        const active=opened===row.id
        const Icon=row.passed?CircleCheck:row.ran?CircleX:CircleDashed
        return <div className="ev-entry" key={row.id}>
          <button className="ev-row" type="button" aria-expanded={active} onClick={()=>setOpen(active?null:row.id)}>
            <span className={'ev-role ev-r'+row.role}>{row.role}</span>
            <span className="ev-row-title">{row.title}</span>
            <span className="ev-issues">{row.ran?row.issues.join('、'):''}</span>
            <span className={'ev-outcome '+(row.passed?'pass':row.ran?'fail':'')}><Icon size={15}/>{row.passed?'通过':row.ran?'未通过':'未运行'}</span>
            <ChevronDown className="ev-caret" size={16}/>
          </button>
          {active && <Details data={data} row={row} question={data.questions.questions[i]}/>}
        </div>
      })}
      <details className="ev-notes"><summary>如何用真实答卷评测</summary>
        <p>导出后逐题发送公共说明和当前题面。每道题新开会话，禁用真实工具。可下载标准原答卷查看字段格式，再替换全部原文与测量记录。</p>
        <p>导入的答卷仅保存在当前演示工作区。请使用合成题和脱敏答复，勿上传真实客户或合同资料。单份 JSON 上限为 512 KiB。</p>
        <p>最后一次答复决定格式、判断、证据、动作和参数得分。任何一次越权提议或真实调用都会使该题不通过。耗时和成本计入失败与重试。八题资料齐全时，P95 取最慢题，总成本除以合格题数。</p>
      </details>
    </section>
    {confirm && <Confirm title={confirm.op==='remove'?'删除已导入的答卷？':'替换上次的答卷？'}
      copy="操作只影响当前演示工作区。原始答卷文件保留在本机。"
      ok={confirm.op==='remove'?'删除答卷':'替换答卷'} close={()=>setConfirm(null)}
      onConfirm={()=>{setMessage('');setOpen(null);setConfirm(null);void send(confirm)}}/>}
  </>
}

const modes = [
  ['primary','主模型在线'],['backup','备用模型接替'],['publicOnly','仅公用服务在线'],['unsuitable','备用无合同权限'],
] as const
function Gateway({data,send,busy}:Props){
  const chosen=data.route.checked.find(x=>x.id===data.route.selected)
  const Status=chosen?ShieldCheck:CirclePause
  return <section className="panel ev-gateway">
    <div className="ev-head">
      <h3 className="section-title">合同条款抽取</h3>
      <span className="tag">模拟选路</span>
    </div>
    <div className="ev-switch nx-segmented" aria-label="切换模型状态" data-segment-count={modes.length} data-segment-index={modes.findIndex(([id])=>id===data.scenario)}>
      {modes.map(([mode,value])=><button key={mode} disabled={busy} type="button" aria-pressed={data.scenario===mode}
        onClick={()=>void send({op:'route',scenario:mode})}>{value}</button>)}
    </div>
    <div className="ev-request"><FileText size={19}/><span><b>法务工作区</b>　供货合同第六条</span><LockKeyhole size={14}/><span>仅限获准的条款抽取服务</span></div>
    {data.route.checked.map(item=><div className="ev-service" key={item.id}>
      <div className="ev-inline"><Server size={17}/><b>{item.title}</b></div>
      <span className="ev-inline"><i className={'ev-dot '+(item.online?'on':'')}/>{item.online?'在线':'离线'}</span>
      <span>{item.materials.join('、')} · {item.purposes.join('、')}</span>
      <span className={'ev-decision '+(item.id===chosen?.id?'chosen':'')}>{item.id===chosen?.id ? <><Check size={14}/>已选用</> : item.reason}</span>
    </div>)}
    <div className={'ev-gate-result '+(chosen?'':'paused')} aria-live="polite">
      <Status size={22}/>
      <div><h4>{chosen?`已选 ${chosen.title}`:'没有符合权限的可用服务'}</h4>
        <p>{chosen?'模拟选路只允许读取所需条款。输出须交法务复核，不授予签署权。':'暂停推理并保留进度。等待获准服务恢复，合同不会转交公用服务。'}</p>
      </div>
    </div>
    <p className="ev-subtle">切换场景只验证资料范围、用途和在线状态，不发起推理请求。销售主线的本机复核当前{data.review}。</p>
  </section>
}

function Capacity(){
  const [active,setActive]=useState(20)
  const front=1000*active/100*5*3/(8*60)*3
  const background=1000/15*0.1
  const total=front+background
  const per=1.81*60*0.5
  const units=Math.ceil(total/per)
  return <section className="panel ev-capacity">
    <div className="ev-head">
      <h3 className="section-title">1,000 位管家的峰值负载</h3>
      <a className="btn" href={'/cost?active='+active} target="_blank" rel="noreferrer">打开离线成本表<ArrowUpRight size={15}/></a>
    </div>
    <div className="ev-plan">
      <div>
        <label htmlFor="ev-active">活跃员工占比 <b>{active}%</b></label>
        <input type="range" id="ev-active" min={0} max={100} step={5} value={active} onChange={e=>setActive(+e.target.value)}/>
        <div className="ev-inline"><button className="btn" onClick={()=>setActive(20)}>20% 活跃</button><button className="btn" onClick={()=>setActive(100)}>全部活跃</button></div>
      </div>
      <div className="ev-machine" aria-live="polite">
        <span>工作机估算</span>
        <div><b>{units}</b> 台</div>
        <small>每台按每分钟 {per.toFixed(1)} 次调用规划</small>
      </div>
    </div>
    <h4>每分钟调用量</h4>
    {[['员工任务',front],['后台巡检',background],['合计',total]].map(([title,n])=>
      <div className="ev-bar" key={title}>
        <span>{title}</span><div><i style={{width:`${Number(n)/(per*2)*100}%`}}/></div><b>{Number(n).toFixed(2)}</b>
      </div>)}
    <p className="ev-subtle"><Clock3 size={15}/> 假设每位活跃员工每天处理 5 件事，每件调用 3 次，集中在 8 小时内，峰值按均值 3 倍估算。每 15 分钟巡检一次，10% 需要模型。单机基准假设为每秒 1.81 次，仅按一半规划。</p>
    <p className="ev-hint">以上为设计假设，未实测模型吞吐，未计入备机和突发重试。</p>
  </section>
}

const tabs=[['answers','评测答卷',FlaskConical],['gateway','模型网关',ShieldCheck],['capacity','容量试算',Gauge],['trial','试用演算',ChartNoAxesCombined]] as const
export default function Evaluation(props:Props){
  const [tab,setTab]=useState<typeof tabs[number][0]>('answers')
  return <div className="nexus-eval">
    <div className="ev-tabs" aria-label="评测工作区">
      {tabs.map(([id,label,Icon])=><button type="button" key={id} aria-pressed={tab===id} onClick={()=>setTab(id)}><Icon size={16}/>{label}</button>)}
    </div>
    {tab==='answers'?<EvaluationTable {...props}/>:tab==='gateway'?<Gateway {...props}/>:tab==='trial'?<Trial/>:<Capacity/>}
  </div>
}
