import {useState} from 'react'
import {ArrowRight, BadgeCheck, CalendarDays, Check, ChevronRight, CircleAlert, ClipboardCheck, FileCheck2, FileText, History, ReceiptText, ShieldCheck} from 'lucide-react'
import type {FlowProps} from '../../shared/flows.ts'
import type {PolicyView,OrderResult} from '../../server/flows/policy.ts'
import {NexusSelect,NexusOption} from '../NexusSelect.tsx'

import './business.css'
import './policy.css'

type Active = Extract<PolicyView,{stage:'effective'}>
const format = (fen:number) => '¥ '+(fen/100).toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2})
const steps = {approve:'修订制度', test:'测试复验', register:'发布登记', verify:'线上复核', done:'复核完成'}
const options = {complete:'两处均已修复',wrong:'续订页合计多 1 元',hidden:'续订页合计被隐藏',partial:'只修复批量订购页'}

function Ledger({log}:{log:PolicyView['log']}) {
  return <details className="panel bx-card bx-details"><summary><History/>处理记录 · {log.length}</summary>
    {log.map((item,i)=><div key={i} className="bx-log"><time>{item.at}</time>{item.text}</div>)}
  </details>
}
function Snapshot({result:r,stage}:{result:OrderResult,stage:string}) {
  return <article className="pol-screen">
    <div className="bx-row bx-spread"><b>{stage}</b><small>{r.build}</small></div>
    <div className="pol-page">
      <span className="pol-tab"><ReceiptText/>{r.name} · 费用明细</span>
      {r.elements.map((row,i)=>{
        if(row.hidden)return null
        if(row.kind==='fee')return <div className="bx-row bx-spread" key={i}><span>{row.name}</span><span>{format(row.fen)}</span></div>
        if(row.kind==='sum')return <div key={i} className="bx-row bx-spread pol-total"><b>应付合计</b><b>{format(row.fen)}</b></div>
        return row.kind==='confirm'? <div key={i} className="pol-confirm">确认订单</div> : <div className="pol-paid" key={i}>支付完成后</div>
      })}
    </div>
    <div className={'pol-badge'+(r.pass?'':' bad')}>{r.pass?<Check/>:<CircleAlert/>}{r.pass?'明细、金额与时点均匹配':r.defects.join('，')}</div>
    <p className="bx-caption">账单应付 {format(r.expectedFen)}</p>
  </article>
}
function Work({data:d,busy,actor,send}:FlowProps<Active>) {
  const director=actor==='director'
  const [variant,setVariant]=useState('complete')
  const [stale,setStale]=useState(false)
  const [selected,setSelected]=useState('fleet')
  const [source,setSource]=useState('latest')
  const last=d.tests.at(-1)
  const current=d.releases.at(-1)
  const release=current?.build===last?.build ? current : undefined
  const round=Object.keys(steps).indexOf(d.next)
  const original=d.initial.find(row=>row.id===selected) ?? d.initial[1]
  const captures=[
    ...d.tests.map(run=>({key:run.build,name:'测试版 · '+run.build,row:run.pages.find(row=>row.id===original.id)})),
    ...d.releases.map(run=>({key:run.id,name:'线上模拟 · '+run.id,row:run.reviewed.find(row=>row.id===original.id)})),
  ].filter(item=>item.row)
  const chosen=captures.find(item=>item.key===source) ?? captures.findLast(item=>item.key===release?.id)
    ?? captures.findLast(item=>item.key===last?.build) ?? captures.at(-1)
  const blocked=d.next==='test' && d.tests.length>0
  const canApprove=director || actor==='legal'

  return <>
    <div className="panel bx-card pol-track">
      {Object.values(steps).map((name,i)=><div key={name} data-state={i<round || d.next==='done'?'passed':i===round?'active':'later'}>
        <span>{i<round || d.next==='done'?<Check/>:i+1}</span>{name}
      </div>)}
    </div>
    <div className="bx-split pol-overview">
      <section className="panel bx-card">
        <div className="bx-row bx-spread"><h3 className="bx-title bx-row"><FileText/>条款核对</h3><span className="bx-pill">虚构公告 · v{d.announcement.version} 已生效</span></div>
        <div className="pol-compare">
          <section><small>第 {d.announcement.article} 条 · {d.announcement.scope} · {d.announcement.effectiveAt} 生效</small><p>用户<mark>确认订单前</mark>，应同时看到费用明细及应付合计。</p></section>
          <section><small>内部规范 · 原 {d.internal} 条</small><p>确认页列明费用项目，<mark className="old">支付完成后</mark>提供合计。</p></section>
        </div>
        <div className="bx-callout"><b>{d.revisedInternal} 条 · {d.revisionApproved?'法务已核准':'修订草稿'}</b><p>在用户确认订单前，同时展示本单所有费用明细及应付合计，合计金额须与费用明细一致。</p></div>
        {!d.revisionApproved && canApprove && <button className="btn primary" disabled={busy}
          onClick={()=>void send({op:'approve',article:d.announcement.article,announcementVersion:d.announcement.version,internal:d.internal})}><FileCheck2/>核准修订稿</button>}
        {!d.comparison.totalMismatch && <span className="bx-caption">修订后展示时点一致。仍需保留各页面复验依据。</span>}
      </section>

      <section className="panel bx-card">
        <div className="bx-row bx-spread"><h3 className="bx-title bx-row"><ClipboardCheck/>产品问题单</h3>
          <span className={'bx-pill'+(d.next==='done'?'':' warm')}>线上复核 {d.complete.length} / {d.issues.length}</span></div>
        <div className="pol-issues">
          {d.initial.map(row=>{
            const tested=last?.pages.find(r=>r.id===row.id)
            const reviewed=release?.reviewed.find(r=>r.id===row.id)
            const message=row.pass?'原版已通过':reviewed ? reviewed.pass?'上线后已核实':'线上需修复' :
              release?'待线上复核':tested ? tested.pass?'测试通过':'测试未通过' : row.defects[0]
            return <div key={row.id} className="bx-row bx-spread"><button className="bx-link" onClick={()=>{setSelected(row.id);setSource('latest')}}>{row.name}<ChevronRight/></button>
              <span className={'bx-caption'+(!row.pass && !reviewed?.pass?' bx-warning':'')}>{message}</span>
              {director && !row.pass && release && !reviewed && <button className="btn" disabled={busy}
                onClick={()=>{setSelected(row.id);setSource('latest');void send({op:'verify',release:release.id,page:row.id})}}>复核{row.name}</button>}
            </div>
          })}
        </div>
        {d.next==='approve' && <p className="bx-copy">已检查 3 个测试页。请法务确认适用范围与修订稿，再启动测试版复验。</p>}
        {d.next==='test' && director && <>
          {blocked && <p className="bx-warning bx-gap">有页面未通过，需在新版本重新复验。</p>}
          <div className="bx-row bx-gap">
            <label className="bx-inline">测试版
              <NexusSelect value={variant} disabled={busy} onChange={e=>setVariant(e.target.value)}>
                {Object.entries(options).map(([id,label])=><NexusOption key={id} value={id}>{label}</NexusOption>)}
              </NexusSelect>
            </label>
            <button className="btn primary" disabled={busy} onClick={()=>{setSource('latest');setSelected(variant==='complete'?'fleet':'renewal');void send({op:'test',variant})}}>检查 3 个测试页</button>
          </div>
        </>}
        {d.next==='register' && director && last && <>
          <p className="bx-copy">{last.build} 三页测试通过。登记发布版本后，分别检查两个问题页。</p>
          <div className="bx-row"><label className="bx-check"><input type="checkbox" checked={stale} disabled={busy}
            onChange={e=>setStale(e.target.checked)}/>模拟续订页仍为旧版</label>
            <button className="btn primary" disabled={busy} onClick={()=>void send({op:'register',build:last.build,stale})}>登记模拟发布</button></div>
        </>}
        {d.next==='verify' && <p className="bx-copy">{release?.id} 已登记。只有逐页复核通过的项目才能关闭。</p>}
        {d.next==='done' && <div className="bx-callout"><b><BadgeCheck/> 两项复核完毕</b><p>{release?.id} 与线上模拟页 {release?.build} 相符，费用在确认前完整展示。</p></div>}
        {!director && (d.next==='register'||d.next==='test'||d.next==='verify') && <p className="bx-caption bx-gap">等待产品环节完成{steps[d.next]}。法务可以查阅留存的模拟页面。</p>}
        <div className="bx-caption bx-rule">本地样本仅演练制度与页面核查，未修改线上应用。</div>
      </section>
    </div>

    <section className="panel bx-card">
      <div className="bx-row bx-spread">
        <h3 className="bx-title bx-row"><ReceiptText/>订单页快照</h3>
        <div className="bx-row">
          {d.initial.map(row=><button key={row.id} className="bx-chip" aria-pressed={row.id===selected}
            onClick={()=>{setSelected(row.id);setSource('latest')}}>{row.name}</button>)}
        </div>
      </div>
      <div className="bx-row bx-spread bx-gap">
        <span className="bx-caption">按页面顺序复原模拟元素。灰色标记为付款后的区域。</span>
        {captures.length>0 && <NexusSelect value={source!=='latest' && captures.some(c=>c.key===source)?source:'latest'} aria-label="快照版本" onChange={e=>setSource(e.target.value)}>
          <NexusOption value="latest">最近一次核查</NexusOption>{captures.map(item=><NexusOption key={item.key} value={item.key}>{item.name}</NexusOption>)}
        </NexusSelect>}
      </div>
      <div className="pol-snapshots">
        <Snapshot stage="首次检查" result={original}/>
        {chosen?.row ? <Snapshot stage={chosen.name} result={chosen.row}/> : <div className="pol-missing">
          <ShieldCheck/><b>{original.pass?'原版已按要求展示':'等待本页复验'}</b>
          <p>核对每笔费用、应付金额和展示顺序。页面版本与发布记录也须一致。</p>
        </div>}
      </div>
    </section>
    <Ledger log={d.log}/>
  </>
}

export default function Policy(props:FlowProps<PolicyView>) {
  const {data:d,busy,actor,send}=props
  return <div className="bx">
    {actor==='director' && <div className="bx-row bx-spread bx-sim">
      <div className="bx-row"><b>公告样本</b>
        <button className="bx-chip" aria-pressed={d.stage==='effective'} disabled={busy || d.stage==='effective'}
          onClick={()=>void send({op:'adopt'})}>已生效</button>
        <button className="bx-chip" aria-pressed={d.stage==='draft'} disabled={busy || d.stage==='draft'}
          onClick={()=>void send({op:'sample',stage:'draft'})}>从征求意见稿演练</button>
      </div>
      <span className="bx-caption">切换样本会另开一轮</span>
    </div>}
    {d.stage==='draft' ? <>
      <div className="panel bx-card"><h3 className="bx-title bx-row"><CalendarDays/>征求意见稿 · 费用合计展示时点</h3>
        <div className="bx-paper"><b>模拟公告 v{d.draft.version} · {d.draft.deadline} 截止征求意见</b>
          <p>拟要求在用户确认前同时展示明细和应付合计。尚未生效，仅向产品负责人准备影响清单。</p></div>
        <p className="bx-copy">等待正式公告，并核实生效日期和适用页面。当前没有依据认定问题。</p>
        {actor==='director' && <button className="btn primary" disabled={busy} onClick={()=>void send({op:'adopt'})}>模拟正式公告生效<ArrowRight/></button>}
      </div><Ledger log={d.log}/></>
      : <Work {...props} data={d}/>}
  </div>
}
