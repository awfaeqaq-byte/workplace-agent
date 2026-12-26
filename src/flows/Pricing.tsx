import {useState} from 'react'
import {ArrowRight, Bell, Calculator, Check, Clock3, FileText, Fuel, Globe2, LockKeyhole, RefreshCw, RotateCcw, ShieldOff, Timer, Truck} from 'lucide-react'
import type {FlowProps} from '../../shared/flows.ts'
import type {PricingView} from '../../server/flows/pricing.ts'
import './business.css'

type Active = Extract<PricingView,{stopped:false}>
const scenarios = {
  base:'乙线浮动',swap:'互换条款',neither:'两线锁价',wait:'缺原通知',
  late:'10 点生效',delay:'延后交报价',edit:'条款更新',revoked:'投递前撤权 · 模拟',
}
const format = (value:number) => value.toLocaleString('zh-CN',{maximumFractionDigits:2})
const time = (n:number) => String(Math.floor(n % 1440 / 60)).padStart(2,'0') + ':' + String(n % 60).padStart(2,'0')
const signed = (n:number) => (n>0 ? '+' : '') + format(n)
const readings = [
  ['vendor','只到 S8'],['internal','只到 K9'],['narrow','同时缩至甲线'],['off','停止跟进'],
]
function Sources({data:d}:FlowProps<Active>) {
  const deadline = (d.deadline > 1440 ? '周三 ' : '周二 ') + time(d.deadline)
  const applicable = d.notice && d.notice.effective <= d.rateAt
  return <section className="panel bx-card">
    <div className="bx-row bx-spread"><h3 className="bx-title">核验依据</h3>
      <span className="bx-pill"><Globe2/>本轮模拟外查 {d.decision.externalReads} / 1</span>
    </div>
    <div className="bx-evidence">
      <article><span className="bx-icon"><FileText/></span><div>
        <div className="bx-row bx-spread"><b>会议承诺</b><small>M-01 · 周一纪要</small></div>
        <p>林岚负责两条线路，{deadline} 前提交运价。</p>
        <div className="bx-caption">计价基准仍为周二 {time(d.rateAt)}。</div></div>
      </article>
      <article><span className="bx-icon"><Fuel/></span><div>
        <div className="bx-row bx-spread"><b>油价或将上调</b><small>日报 D7</small></div>
        <p>转载和日报同源，无法核实供油商与生效时间。</p>
        <div className="bx-caption">跳过重复报道，留出原文查询额度。</div></div>
      </article>
      <article><span className="bx-icon"><Truck/></span><div>
        <div className="bx-row bx-spread"><b>线路合同</b><small>QA / QB · 本人负责</small></div>
        {d.terms.map(term=><div key={term.lane} className="bx-lane">
          <span>{term.lane}线 <small>{term.contractId} · v{term.revision}</small></span>
          {term.fuel==='float' ? <b>随 S8 调整</b> : <span className="bx-caption"><LockKeyhole/> 本月锁价</span>}
        </div>)}
      </div></article>
      {d.query && <article><span className="bx-icon"><Globe2/></span><div>
        <div className="bx-row bx-spread"><b>供油商原文</b><small>{d.notice?'S8 · v'+d.notice.revision:'S8'}</small></div>
        <p>{d.notice ? time(d.notice.effective)+' 起，每升上调 '+(d.notice.deltaFen/100).toFixed(2)+' 元。' : d.decision.status==='recheck' ? '条款已换版，暂停使用原试算。' : '未查到本次适用的调价原文。'}</p>
        {d.notice && !applicable && <p className="bx-warning">本次计价早于生效时间，先不套用。</p>}
        <div className="bx-caption">仅使用公开字段检索</div><div className="bx-query">{d.query}</div>
      </div></article>}
    </div>
  </section>
}

function Estimate({data:d, busy, send}:FlowProps<Active>) {
  const [liters,setLiters] = useState(d.liters ?? 1000)
  const [deltaFen,setDeltaFen] = useState(d.deltaFen ?? 40)
  const changed = d.liters!==liters || d.deltaFen!==deltaFen
  const valid = Number.isSafeInteger(deltaFen) && Number.isSafeInteger(liters) && deltaFen>=-200 && deltaFen<=300 && liters>=100 && liters<=5000
  return <details className="bx-details bx-rule"><summary><Calculator/>调整用油量和涨跌幅</summary>
    <form onSubmit={e=>{e.preventDefault(); if (valid && changed) void send({op:'estimate',liters,deltaFen})}}>
      <div className="bx-params">
        <label>预计用油量（升）<input type="number" value={Number.isNaN(liters)?'':liters}
          required min="100" max="5000" step="1" onChange={e=>setLiters(e.currentTarget.valueAsNumber)}/></label>
        <label>假设调价（分 / 升）<input type="number" value={Number.isNaN(deltaFen)?'':deltaFen}
          required min="-200" max="300" step="1" onChange={e=>setDeltaFen(e.currentTarget.valueAsNumber)}/></label>
      </div>
      <div className="bx-row"><button className="btn primary" disabled={busy || !valid || !changed} type="submit">重新试算</button>
        <button type="button" className="bx-link" disabled={busy || (!changed && !d.hypothetical)} onClick={()=>{
          setLiters(1000);setDeltaFen(40);if(d.hypothetical)void send({op:'estimate',liters:1000,deltaFen:40})
        }}>恢复原值</button>
      </div>
      <p className="bx-caption">只比较假设，不改原始通知与报价。</p>
    </form>
  </details>
}

function Verified(props:FlowProps<Active>) {
  const {data:d,busy,actor,send} = props
  const res = d.decision
  const delta = res.delta ?? 0
  const remaining = d.deadline-d.at
  const margin = res.margin ?? 0
  const original = d.original ?? 0
  const ratio = Math.min(100,Math.max(0,margin/Math.max(1,original)*100))
  const marginChange = -delta/original*100
  return <>
    <section className="bx-money">
      <div className="bx-row bx-spread"><b>{res.lane}线 · {d.hypothetical ? '假设毛利' : '预计毛利'}</b>
        <span><Timer/>{remaining<1440?'还剩 '+remaining+' 分钟':'周三 09:00 交报价'}</span></div>
      <div className="bx-money-number"><span>¥</span>{format(margin)}</div>
      <div className="bx-rail" aria-hidden="true"><i style={{width:ratio+'%'}}/><i style={{width:100-ratio+'%'}}/></div>
      <div className="bx-row bx-spread"><span>原估毛利 ¥{format(original)}</span>
        <span>{delta===0?'毛利额不变':(delta>0?'毛利额下降约 ':'毛利额增加约 ')+format(Math.abs(marginChange))+'%'}</span></div>
      <div className="bx-row bx-spread bx-rule">
        <span>{format(d.liters!)} 升 × {((d.deltaFen ?? 0)/100).toFixed(2)} 元 / 升</span><b>成本 {signed(delta)} 元</b>
      </div>
    </section>
    <section className="panel bx-card">
      <div className="bx-row bx-spread"><h3 className="bx-title bx-row"><Bell/>{d.hypothetical?'假设推演':res.notify==='owner'?'私信林岚':'加入晨报'}</h3>
        <span className="bx-pill">{d.reviewed?'已核对':res.draft?'私有试算稿':'仅建议'}</span></div>
      <div className="bx-paper">
        <b>{res.lane}线运价核对 · v{d.revision}</b>
        <p>{d.hypothetical ? '按假设参数，' : '按供应商生效通知，'}{res.lane}线成本{delta===0?'不变':(delta>0?'增加':'减少')+' '+format(Math.abs(delta))+' 元'}。若售价不变，毛利为 {format(margin)} 元。请确认是否需要调整报价。</p>
        <div className="bx-caption">{d.hypothetical?'原样本参考':'核验依据'}　{res.evidence?.join(' / ')}</div>
      </div>
      <div className="bx-row bx-spread">
        <button className="btn primary" disabled={busy || d.reviewed} onClick={()=>void send({op:'review',revision:d.revision})}><Check/>{d.reviewed?'已核对试算':'标为已核对'}</button>
        {actor==='director' && <label className="bx-check"><input type="checkbox" checked={d.permitDraft} disabled={busy}
          onChange={e=>void send({op:'grant',draft:e.target.checked})}/>允许备稿</label>}
      </div>
      <div className="bx-caption bx-hint"><LockKeyhole/>正式报价未改，客户没有收到消息。</div>
      <Estimate {...props} key={d.mode+'-'+d.revision}/>
    </section>
  </>
}
function Waiting({data:d,actor,send,busy}:FlowProps<Active>) {
  const queue = d.queue!
  const awaitingApplicable = d.mode === 'late' && queue.pending.includes('S8')
  const wake = (event:string)=>void send({op:'wake',event})
  return <section className="panel bx-card">
    <div className="bx-row bx-spread"><h3 className="bx-title">等待交叉核验</h3>
      <span className="bx-pill warm">{queue.caseId} · 修订 {queue.revision}</span>
    </div>
    <div className="bx-wait-clock"><Clock3/><div><b>08:30</b><div>最迟复查时间</div></div></div>
    <div className="bx-caption">模拟时钟 · 本地事件回放</div>
    <p className="bx-copy">{awaitingApplicable?'已有通知不适用于本次计价，等待适用版本；S8 与 K9 一致才试算。':'等待原文与内部核价，两项一致才试算。'}日报没有更新，后台也会按时复查。</p>
    {(['S8','K9'] as const).map(id=><div key={id} className="bx-row bx-spread bx-lane"><span>{id==='S8'?'供应商更新 S8':'内部核价 K9'}</span>
      <span className={'bx-pill'+(queue.pending.includes(id)?' warm':'')}>{queue.pending.includes(id)?(id==='S8'&&awaitingApplicable?'待适用版本':'等待中'):queue.conflict?'已收到':'已核实'}</span></div>)}
    {queue.conflict && <div className="bx-callout"><b>两份依据相差 0.10 元／升</b><p>S8 为 0.40 元／升，K9 为 0.30 元／升。暂停备稿，等待一致的核价版本。</p></div>}
    {actor==='director' && <>
      <div className="bx-row bx-gap">
        <button className="btn primary" disabled={busy} onClick={()=>wake('same')}>08:10 两个回调<ArrowRight/></button>
        <button className="btn" disabled={busy} onClick={()=>wake('due')}>{queue.conflict?'08:30 仍冲突':'08:30 仍缺证'}</button>
      </div>
      <div className="bx-row bx-gap">
        <button className="bx-chip" disabled={busy || !!queue.conflict} onClick={()=>wake('conflict')}>差一角</button>
        {queue.conflict && <button className="btn primary" disabled={busy} onClick={()=>wake('corrected')}>08:20 核价更正</button>}
      </div>
      <div className="bx-row bx-gap">{readings.map(([event,label])=><button key={event} className="bx-chip"
        disabled={busy || (event==='vendor' && queue.evidence.includes('S8')) || (event==='internal' && queue.evidence.includes('K9'))}
        onClick={()=>wake(event)}>{label}</button>)}</div>
    </>}
  </section>
}
function Result(props:FlowProps<Active>) {
  const {data:d,actor,send,busy} = props
  const status = d.decision.status
  if (status==='verified') return <Verified {...props}/>
  if (status==='wait') return <Waiting {...props}/>
  const [title,text] = status==='recheck' ? ['条款已更新，等待复核','原计价依据已失效，旧试算稿不会继续投递。']
    : status==='ask' ? ['已提醒林岚人工核价','距离交付还剩 30 分钟，尚缺有效依据。没有生成报价。']
    : d.queue?.status==='locked' ? ['只保留甲线','旧任务已失效。甲线锁价，无需读取乙线的调价回调。']
    : ['本轮无需重算','两条线路均为锁价，无须外查或备稿。日常进度保留在摘要里。']
  return <section className="panel bx-empty"><ShieldOff/><h3>{title}</h3><p>{text}</p>
    {actor==='director' && status==='recheck' && <button className="btn primary" disabled={busy} onClick={()=>void send({op:'refresh'})}><RefreshCw/>重新核对新版条款</button>}</section>
}

export default function Pricing(props:FlowProps<PricingView>) {
  const {data:d,actor,send,busy} = props
  return <div className="bx">
    {actor==='director' && <div className="panel bx-card bx-row bx-samples" role="group" aria-label="报价条件">
      {Object.entries(scenarios).map(([id,label])=><button key={id} disabled={busy} className="bx-chip"
        aria-pressed={d.mode===id} onClick={()=>void send({op:'sample',mode:id})}>{label}</button>)}
    </div>}
    {d.stopped ? <div className="panel bx-empty"><ShieldOff/><h3>已停止本次跟进</h3><p>{d.reason}</p>
      <div className="bx-row bx-stop-facts">
        <span className="bx-pill muted">记录时刻 周二 {time(d.at)}</span>
        <span className="bx-pill muted">样本修订 v{d.revision}</span>
        {d.caseId && <span className="bx-pill muted">{d.caseId}</span>}
        <span className="bx-pill muted">客户发送未执行</span>
      </div>
      <div className="bx-caption">原任务操作会被拒绝（409）；原结果不再投递。</div>
      <div className="bx-caption">规则、状态机和本机持久化已实现；业务数据、时钟与撤权触发为模拟。</div>
      <button className="btn primary" disabled={busy} onClick={()=>void send({op:'sample',mode:'base'})}><RotateCcw/>新建演练</button>
    </div> : <>
      <div className="bx-row bx-spread bx-sim">
        <h2 className="bx-title">两条运价中，哪条需要重算？</h2><span className="bx-time"><Clock3/>周二 {time(d.at)}</span>
      </div>
      <div className="bx-split bx-quote-body"><Sources {...props} data={d}/><div className="bx-stack"><Result {...props} data={d}/></div></div>
      <details className="panel bx-card bx-details" open={!!d.queue && d.queue.status!=='waiting'}>
        <summary>核价记录 · {d.history.length}{d.queue?'　'+d.queue.caseId+' / 修订 '+d.queue.revision:''}</summary>
        {d.history.map((item,i)=><div key={i} className="bx-log"><time>{time(item.at)}</time><span>{item.text}</span></div>)}
        {d.queue && <p className="bx-caption">复查 {d.queue.runs} 轮 · 待处理订阅 {d.queue.pending.length} 条 · 下次复查 {d.queue.reviewAt ? time(d.queue.reviewAt) : '无'}</p>}
      </details>
    </>}
  </div>
}
