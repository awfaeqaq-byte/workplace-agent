import { useState } from 'react'
import { ArrowRight, BadgeCheck, ChevronRight, CircleAlert, Clock, FileText, History, Landmark,
  LockKeyhole, PackageCheck, Ship, Truck, Warehouse } from 'lucide-react'
import type { FlowProps } from '../../shared/flows.ts'
import type { SupplyDesk } from '../../server/flows/supply.ts'
import './supply.css'

type WarehouseA = NonNullable<SupplyDesk['a']>
type Run = (type:string, extra?:Record<string,unknown>)=>Promise<void>
type Controls = {d:SupplyDesk; busy:boolean; run:Run}
const steps: Record<WarehouseA['phase'],[string,string,string]> = {
  risk:['核算加急预算','ask','提交预算核查'],
  waiting:['等待财务核查','answer','读取财务答复'],
  status:['已核查 · 未披露意见','disclose','模拟补充披露'],
  review:['等待周恺复核','approve','批准当前文稿'],
  approved:['文稿已批准','grant','授权一次代发'],
  queued:['发送前复核','dispatch','模拟平台受理'],
  uncertain:['平台受理待核实','match','核对匹配回执'],
  manual:['暂停自动处理','match','人工核实回执'],
  sufficient:['已撤回待审询价','',''],
  accepted:['平台已受理','',''],
}
const clock = (min:number)=>Math.floor(min/60)+':'+String(min%60).padStart(2,'0')

function Band({name,stock,gap,needed}:{name:string;stock:number;gap:number;needed:number}) {
  return <div className="sp-band">
    <div><strong>{name}</strong><span>{stock.toLocaleString('zh-CN')} 件</span>
      <b className={gap?'sp-warn':''}>{gap?'缺 '+gap+' 件':stock===needed?'足量':'余 '+(stock-needed)+' 件'}</b></div>
    <div className="sp-track"><span style={{width:stock/12+'%'}}/>
      {gap>0&&<i style={{left:stock/12+'%',width:gap/12+'%'}}/>}
      <em style={{left:needed/12+'%'}}/></div>
  </div>
}

function Stock({d, busy, run, amount, change}:Controls & {amount:number;change:(n:number)=>void}) {
  const a=d.a
  const stock=a?a.stock+amount:0
  const gap=a?Math.max(0,a.need-stock):0
  const update=(n:number)=>run('restock',{count:n})
  return <section className="panel sp-inventory">
    <div className="sp-head">
      <span className="sp-mark"><Ship size={21}/></span>
      <div><h2>船期延迟 7 天</h2><p>两仓各日耗 100 件，独立核算</p></div>
      <span className="sp-label"><Warehouse size={14}/>七天需求 {d.b.need} 件 / 仓</span>
    </div>
    <div className="sp-stockgrid">
      <div className="sp-chart">
        <div className="sp-legend"><span>可用库存</span><span>缺口</span><span>所需数量</span></div>
        {a ? <Band name="甲仓" stock={stock} gap={gap} needed={a.need}/> :
          <div className="sp-hidden"><LockKeyhole size={16}/>甲仓委托已停止</div>}
        <Band name="乙仓" stock={d.b.available} gap={d.b.missing} needed={d.b.need}/>
        <p>两仓不能互调。乙仓库存充足，继续跟踪预计到货时间。</p>
      </div>
      {a && <div className="sp-edit">
        <div className="sp-line"><label htmlFor="sp-restock">甲仓按时入库</label><strong>{amount} 件</strong></div>
        <input type="range" aria-label="甲仓按时入库件数" id="sp-restock" min="0" max="600" step="50"
          disabled={busy} value={amount} onChange={e=>change(Number(e.currentTarget.value))}/>
        <div className="sp-presets">
          {[0,100,250,300,400].map(n=><button key={n} disabled={busy} aria-pressed={a.supply===n&&amount===n}
            onClick={()=>{change(n);if(a.supply!==n)void update(n)}}>{n} 件</button>)}
        </div>
        <div className="sp-current">
          <span>预计可用 {a.stock} + {amount} = {stock} 件</span>
          {amount!==a.supply && <button disabled={busy} onClick={()=>update(amount)}>确认入库<ChevronRight size={13}/></button>}
        </div>
      </div>}
    </div>
  </section>
}

function Purchase({d,run,busy,dirty}:{d:SupplyDesk & {a:WarehouseA}; run:Run;busy:boolean;dirty:boolean}) {
  const {a}=d
  const awaitingAdvice=a.statusOnly && (a.phase==='status'||a.phase==='waiting')
  const [title,op,label]=awaitingAdvice&&a.phase==='waiting'
    ? ['等待财务补充披露','disclose','模拟补充披露'] : steps[a.phase]
  const doc=a.draft
  const blocked=busy||dirty
  const premise=a.financialRequest
  const correction=a.accepted && a.phase!=='accepted'
  const template=(scenario:string)=>run('example',{scenario})
  return <div className="sp-columns">
    <section className="panel sp-po">
      <div className="sp-head"><span className="sp-mark"><FileText size={19}/></span>
        <div><h3>甲仓询价 · PO-42</h3><p>经办人周恺　库存 v{a.stockRevision}</p></div>
        <span className={'sp-label'+(a.missing?' warm':'')}>{a.missing?'缺 '+a.missing+' 件':'库存充足'}</span>
      </div>
      <div className="sp-decision">
        <strong>{title}</strong>
        <p aria-live="polite">{dirty?'入库数量尚未保存，确认后重算询价。':awaitingAdvice?
          '采购仅可查看核查状态。需等财务补充披露意见，才能准备询价。':a.trail[0]?.detail}</p>
        <div className="sp-buttons">
          {op&&(!awaitingAdvice||d.demo)&&<button className="btn primary" disabled={blocked}
            onClick={()=>run(op,{stockRevision:a.stockRevision,...(doc?{version:doc.version}:{})})}>
            {label}<ArrowRight size={15}/></button>}
          {d.demo&&a.phase==='waiting'&&<button className="btn" disabled={blocked} onClick={()=>run('status')}>仅回状态</button>}
          {d.demo&&a.phase==='queued'&&<button className="btn" disabled={blocked}
            onClick={()=>run('timeout',{version:doc?.version,stockRevision:a.stockRevision})}>模拟超时</button>}
          {d.demo&&a.phase==='uncertain'&&<button className="btn" disabled={blocked} onClick={()=>run('mismatch')}>版本不符</button>}
          {['queued','accepted','uncertain'].includes(a.phase)&&a.supply<=500&&
            <button className="btn" disabled={blocked} onClick={()=>run('restock',{count:a.supply+100})}>再入库 100 件</button>}
        </div>
      </div>
      {d.demo&&a.canExample&&<div className="sp-examples">
        <span>快速演练</span>
        <button disabled={blocked} onClick={()=>template('before')}>推进到待发</button>
        <button disabled={blocked} onClick={()=>template('after')}>推进到已受理</button>
        <button disabled={blocked} onClick={()=>template('limited')}>财务只回状态</button>
      </div>}
      {premise&&<div className="sp-funding">
        <div className="sp-line"><strong><Landmark size={15}/>{premise.purpose}</strong><b>{premise.reply}</b></div>
        <p>预计加急费 ¥{premise.amount} · {premise.due} 前答复。按每件 ¥{a.rate} 模拟，预算仍需另批。</p>
      </div>}
      {doc&&<div className="sp-doc"><div className="sp-line">
        <strong>{doc.kind} v{doc.version}</strong>
        <span>{a.approved?'文稿已核准':'待审批'} · {a.authorized?'已获本次许可':a.phase==='accepted'?'已受理':
          a.phase==='uncertain'||a.phase==='manual'?'待对账':'未授权代发'}</span>
      </div>
        <p>致{doc.recipient}，{doc.quantity ?
          (doc.kind==='更正函'?'原询价数量更正为 '+doc.quantity+' 件，请重新确认价格与交期。':'请提供 '+doc.quantity+' 件的价格及可交付时间。')
          :'当前缺口已补齐，请撤销原询价并告知办理进度。'}</p>
        {a.action?.status==='uncertain'&&<span className="sp-warn">原请求 {a.action.actionId} 待核实，暂停发送。</span>}
      </div>}
      {a.accepted&&<div className="sp-receipt"><BadgeCheck size={16}/>
        {correction?'保留原回执':'平台受理回执'} {a.accepted.receipt?.id} · v{a.accepted.version} · {a.accepted.quantity} 件</div>}
    </section>
    <section className="panel sp-trail">
      <h3><History size={16}/>办理记录</h3>
      <ol>{a.trail.map((row,i)=><li key={i}><span>{row.clock}</span>
        <div><strong>{row.title}</strong><p>{row.detail}</p></div></li>)}</ol>
      <details><summary>单独停止甲仓委托</summary><p>甲仓不再取数或发送。乙仓和销售库存核验继续。</p>
        <button disabled={blocked} onClick={()=>run('stopA')}>确认停止甲仓跟进</button>
      </details>
    </section>
  </div>
}

function Commitments({d,run,busy}:Controls) {
  const c=d.comparison
  const [eta,setEta]=useState(c.arrival)
  const partial=c.gap===null
  const late=eta + c.inspectionMinutes > 960
  const preview=eta!==c.arrival
  const shortage=c.gap!==null&&c.gap>0
  return <section className="panel sp-conflict">
    <div className="sp-head">
      <span className="sp-mark"><Truck size={20}/></span>
      <div><h3>销售交付核验</h3><p>同型号、同仓库，今天 {c.due} 前备齐</p></div>
      {d.demo&&<div className="sp-tabs">
        {([['confirmed','两笔已确认'],['inquiry','乙仅询价'],['partial','共享受限']] as const).map(([key,title])=>
          <button key={key} aria-pressed={d.share===key} disabled={busy} onClick={()=>run('share',{mode:key})}>{title}</button>)}
      </div>}
    </div>
    <div className="sp-stockgrid">
      <div>
        <div className="sp-metrics">
          <div><span>{partial?'已知需求':'确认需求'}</span><strong>{c.visible} <small>台</small></strong></div>
          <div><span>按时可用</span><strong>{c.available} <small>台</small></strong></div>
          <div><span>总缺口</span><strong className={partial||shortage?'sp-warn':''}>
            {partial?'待核':<>{c.gap} <small>台</small></>}</strong></div>
        </div>
        <p>{partial?'汇总权限不完整，仅核对获准的部分。请库存负责人核实。':
          d.breakdown?'邮件承诺 '+d.breakdown[0]+' 台，会后确认 '+d.breakdown[1]+' 台。承诺去重后合计。':
            d.share==='inquiry'?'只询价格的数量不计入已确认需求。':'按获准共享的交付承诺去重汇总。'}</p>
        <div className={'sp-result'+(partial||shortage?' warm':'')}>
          {partial?<LockKeyhole size={17}/>:shortage?<CircleAlert size={17}/>:<PackageCheck size={17}/>}
          {partial?'当前无法确认总缺口。':shortage?'最迟 '+c.transferBy+' 发起审批，预留审批 15 分钟、调拨 90 分钟。':'当前无需调拨，继续核实实际入库。'}
        </div>
      </div>
      <div className="sp-edit">
        <div className="sp-line"><label htmlFor="sp-eta">在途 50 台到仓时间</label><strong>{clock(eta)}</strong></div>
        <input id="sp-eta" type="range" min="780" max="1020" step="5" value={eta}
          disabled={busy} onChange={e=>setEta(Number(e.currentTarget.value))}/>
        <div className="sp-presets">{[900,915,920,930].map(n=>
          <button key={n} disabled={busy} aria-pressed={eta===n&&!preview}
            onClick={()=>{setEta(n);if(c.arrival!==n)void run('arrival',{minute:n})}}>{clock(n)}</button>)}</div>
        <div className="sp-current">
          <span className={late?'sp-warn':''}><Clock size={13}/>{clock(eta+c.inspectionMinutes)} 质检完成</span>
          {preview?<button disabled={busy} onClick={()=>run('arrival',{minute:eta})}>确认时间<ChevronRight size={13}/></button>:
          <span>最晚 {c.latestArrival} 到仓</span>}
        </div>
      </div>
    </div>
  </section>
}
function Portfolio({data:d,busy,send}:FlowProps<SupplyDesk>) {
  const [amount,setAmount]=useState(d.a?.supply ?? 0)
  const run:Run=(type,extra={})=>send({type,expectedRevision:d.revision,...extra})
  const dirty=d.a!==null&&amount!==d.a.supply
  return <div className="sp-wrap">
    <Stock d={d} busy={busy} run={run} amount={amount} change={setAmount}/>
    {d.a&&<Purchase d={{...d,a:d.a}} busy={busy} run={run} dirty={dirty}/>}
    <Commitments d={d} run={run} busy={busy||dirty}/>
  </div>
}
export default function Supply(props:FlowProps<SupplyDesk>) {
  return <Portfolio key={props.actor + '-' + props.data.revision} {...props}/>
}
