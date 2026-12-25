import {useState} from 'react'
import {ArrowRight, BadgeCheck, CalendarDays, ChartNoAxesCombined, Check, CircleAlert, FileCheck2, Globe2, LockKeyhole, Repeat2, RotateCcw, ShieldCheck, ShieldOff, TrendingUp} from 'lucide-react'
import type {FlowProps} from '../../shared/flows.ts'
import type {MarketView} from '../../server/flows/market.ts'
import './business.css'

type Active = Extract<MarketView,{stopped:false}>
const scenarios = {event:'展会引流',organic:'无展会引流',base:'其他地区减少',incomplete:'标签未齐',tie:'变化并列',empty:'分母为零'}
const sources = {verified:'原文可核',withdrawn:'公告已撤',denied:'未授权检索'}
const quarters = ['第一季','第二季','第三季']
const pct = (n:number,base:number)=>+(n*100/base).toFixed(1)+'%'
function SharePlot({values}:{values:number[]}) {
  const x = [45,210,375]
  const level = (n:number) => 148 - n*5.1
  const path = values.map((v,i)=>(i?'L':'M')+x[i]+' '+level(v)).join(' ')
  return <svg viewBox="0 0 420 177" className="bx-chart" role="img" aria-label={'三季询盘占比 '+values.join('%、')+'%'}>
    <defs>
      <linearGradient id="bx-market-fill" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="#3eb292" stopOpacity=".26"/><stop offset="100%" stopColor="#3eb292" stopOpacity=".01"/>
      </linearGradient>
    </defs>
    {[5,10,15,20].map(n=><line key={n} x1="12" x2="408" y1={level(n)} y2={level(n)} stroke="#d9e6e1" strokeDasharray="4 5"/>)}
    <path d={path+' L375 148 L45 148 Z'} fill="url(#bx-market-fill)"/>
    <path d={path} fill="none" stroke="#087963" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"/>
    {values.map((v,i)=><g key={i}>
      <circle cx={x[i]} cy={level(v)} r={5} fill={i===2?'#ec7035':'#087963'} stroke="white" strokeWidth="2"/>
      <text x={x[i]} y={level(v)-16} textAnchor="middle" fill="#123e36" fontWeight="650" fontSize="16">{v}%</text>
      <text x={x[i]} y="166" textAnchor="middle" fill="#667b77" fontSize="12">{quarters[i]}</text>
    </g>)}
  </svg>
}
function Evidence({data:d}:FlowProps<Active>) {
  const r = d.result
  const change = r.sharePct ? +(r.sharePct[2]-r.sharePct[0]).toFixed(2) : null
  return <section className="panel bx-card">
    <div className="bx-row bx-spread"><h3 className="bx-row bx-title"><ChartNoAxesCombined/>{r.region ? r.region+' · 询盘占比' : '五区经营汇总'}</h3>
      <span className="bx-pill">三季 · 五区</span></div>
    {r.sharePct && change!==null && <>
      <div className="bx-row bx-kpi"><span>{r.sharePct[2]}<small>%</small></span><strong><TrendingUp/>{change>0?'+':''}{change} 个百分点</strong></div>
      <SharePlot values={r.sharePct}/>
      <div className="bx-tablebox"><table className="bx-table">
        <thead><tr><th>构成</th>{quarters.map(q=><th key={q}>{q}</th>)}</tr></thead>
        <tbody>{[
          [r.region,r.count],['五区合计',r.totals],['其中展会',r.tagged],['剔除展会',r.count!.map((n,i)=>n-r.tagged![i])],
        ].map(([name,values],i)=><tr key={i}><th>{name as string}</th>{(values as number[]).map((v,i)=><td key={i}>{v}</td>)}</tr>)}</tbody>
      </table></div>
      <p className="bx-caption bx-gap">选取占比连续同向变化、首尾差值最大的地区。其他四区合计 {r.totals!.map((t,i)=>t-r.count![i]).join(' → ')} 条。</p>
    </>}
    <details className="bx-details bx-rule" open={!r.sharePct}><summary>查看五区原始汇总</summary>
      <div className="bx-tablebox"><table className="bx-table"><thead><tr><th>询盘量</th>{quarters.map(q=><th key={q}>{q}</th>)}</tr></thead>
        <tbody>{d.rows.map((row:{region:string,count:number[]})=><tr key={row.region}><th>{row.region}</th>{row.count.map((v,i)=><td key={i}>{v}</td>)}</tr>)}</tbody>
      </table></div>
      {d.mode==='incomplete' && <div className="bx-hint"><CircleAlert/>标签仍在同步，不按零计入。</div>}
    </details>
  </section>
}

function Fair({data:d,busy,actor,send}:FlowProps<Active>) {
  const [value,setValue] = useState(14)
  const f = d.fair!
  const nextDay = f.current.nextDay
  const review = (total:number,converted:number)=>void send({op:'review',day:nextDay,total,converted,callback:true})
  const observed = typeof f.converted==='number'
  const partial = f.total===34
  return <section className="panel bx-card">
    <div className="bx-row bx-spread"><h3 className="bx-title bx-row"><CalendarDays/>展会转化复查</h3>
      <span className={'bx-pill'+(partial?' warm':'')}>闭展第 {f.day} 天</span></div>
    <p className="bx-caption bx-gap">登记 35 条询盘 · 只看闭展后 30 天内转成的有效商机</p>
    {!f.denied && <div className="bx-matrix">
      <div className="bx-row bx-spread"><b>{observed ? '转化 '+f.converted+' / 35' : partial ? '已同步 34 / 35' : '等待观察期结束'}</b>
        <b>{observed ? pct(f.converted!,35) : '待核实'}</b></div>
      <div className="bx-dots" aria-hidden="true">
        {Array.from({length:35},(_,i)=><i key={i} data-type={observed && i < f.converted! ? 'yes' : partial && i === 34 ? 'unknown' : 'pending'}/>)}
      </div>
      <div className="bx-row bx-spread bx-caption"><span>同类历史展会</span><span>28 / 140 · 20%</span></div>
    </div>}
    <div className="bx-callout"><b>{f.current.title}</b><p>{f.current.detail}</p></div>
    {actor==='director' && nextDay && <>
      <div className="bx-row bx-spread"><label htmlFor="bx-num">模拟转化数</label><b>{value} / 35</b></div>
      <input className="bx-range" id="bx-num" type="range" value={value} min={0} max={35} disabled={busy} onChange={e=>setValue(e.currentTarget.valueAsNumber)}/>
      <div className="bx-row">
        <button disabled={busy} className="btn primary" onClick={()=>review(35,value)}>复查第 {nextDay} 天<ArrowRight/></button>
        <button disabled={busy} className="btn" onClick={()=>review(35,7)}>与历史持平</button>
        <button disabled={busy || value>34} className="btn" onClick={()=>review(34,value)}>{nextDay===31?'仍缺 1 条':'仅到 34 条'}</button>
      </div>
      <p className="bx-caption bx-gap">同时模拟定时复查和批次回调。</p>
    </>}
    {actor==='director' && <div className="bx-row bx-spread bx-rule">
      {f.current.resultKey && <button className="bx-link" disabled={busy} onClick={()=>void send({op:'replay'})}><Repeat2/>重投同一批次</button>}
      {!f.denied && <button className="bx-link warn" disabled={busy} onClick={()=>void send({op:'deny'})}>关闭转化查阅</button>}
      {!nextDay && <button className="bx-link" disabled={busy} onClick={()=>void send({op:'sample',mode:'event'})}><RotateCcw/>重回第 7 天</button>}
    </div>}
    {!f.denied && f.current.resultKey && <p className="bx-hint"><BadgeCheck/>已提醒 {f.delivered} 次 · 去重 {f.replayed} 次</p>}
  </section>
}
function PublicCheck({data:d,actor,busy,send}:FlowProps<Active>) {
  const check = d.check
  return <section className="panel bx-card">
    <div className="bx-row bx-spread"><h3 className="bx-title bx-row"><Globe2/>独立证据核对</h3><span className="bx-pill">模拟检索</span></div>
    <p className="bx-copy">近一年只有 4 笔当地订单，平均毛利率 18%。缺少新渠道配送报价，暂不能推算新业务利润。</p>
    {actor==='director' && <div className="bx-row">{Object.entries(sources).map(([id,label])=>
      <button key={id} disabled={busy} className="bx-chip" aria-pressed={check?.source===id}
        onClick={()=>void send({op:'inspect',source:id})}>{label}</button>)}</div>}
    {check && <><div className="bx-callout"><b>{check.title}</b><p>{check.detail}</p></div>
      <p className="bx-caption">模拟请求 {check.reads} 次</p>
      {check.query && <><div className="bx-query">{check.query.join(' · ')}</div>
        <div className="bx-lane"><span>有效招标</span><b>{check.accepted?.length} 份</b></div>
        <div className="bx-lane"><span>同行渠道招聘</span><b>{check.hiring} 家</b></div>
        <details className="bx-details bx-rule"><summary>核对原文编号与更正</summary>
          {check.records?.map((item,i)=><div key={i} className="bx-lane"><span>{item.id} · v{item.version}</span>
            <span>{item.revoked?'撤销更正':check.revoked?.includes(item.id)?'转载 · 已失效':'有效至 '+item.expires}</span></div>)}
        </details>
      </>}
    </>}
  </section>
}
function Validation({data:d,busy,send}:FlowProps<Active>) {
  const passed = !!d.test?.results.every(row=>row.passed)
  const active = d.trial==='active'
  return <details className="panel bx-card bx-details" open={d.mode==='incomplete'}>
    <summary><FileCheck2/>校验标签规则{active?' · 模拟试用中':d.trial==='rolled-back'?' · 已回退':''}</summary>
    <p>之前把漏传的展会标签当成零。换一批样本，检查候选规则能否识别缺数、真实零值和撤权。</p>
    <div className="bx-row">
      <button className="bx-chip" disabled={busy || active} aria-pressed={d.test?.rule==='sync'} onClick={()=>void send({op:'validate',rule:'sync'})}>先核同步状态</button>
      <button className="bx-chip" disabled={busy || active} aria-pressed={d.test?.rule==='zero'} onClick={()=>void send({op:'validate',rule:'zero'})}>遇零就暂停</button>
    </div>
    {d.test && <><div className="bx-tests">{d.test.results.map(row=><div key={row.name} className={row.passed?'':'failed'}>
      {row.passed?<Check/>:<CircleAlert/>}<div><b>{row.name}</b><p>{row.passed?'符合预期':'误拦有效零值'} · {row.actual==='verify'?'继续核查':row.actual==='stop'?'停止读取':'等待同步'}</p></div>
    </div>)}</div>
      <div className="bx-row"><button className="btn" disabled={busy || !passed} onClick={()=>void send({op:active?'rollback':'trial'})}>
        {active?'回退试用':'批准小范围试用'}</button>
        <span className="bx-caption">仅在本地样本演练审批，不改变查阅权限。</span></div>
    </>}
  </details>
}
export default function Market(props:FlowProps<MarketView>) {
  const {data:d,actor,busy,send} = props
  if (d.stopped) return <div className="bx"><section className="panel bx-empty"><ShieldOff/>
    <h3>经营调查已停止</h3><p>不再读取汇总或执行复查。恢复权限也不会重启旧事项。</p>
    {actor==='director' && <button className="btn primary" disabled={busy} onClick={()=>void send({op:'sample',mode:'event'})}><RotateCcw/>开始新演练</button>}
  </section></div>
  const items = {...props,data:d}
  return <div className="bx">
    {actor==='director' && <div className="panel bx-card bx-row bx-samples" role="group" aria-label="经营样本">
      {Object.entries(scenarios).map(([id,label])=><button key={id} disabled={busy} className="bx-chip" aria-pressed={d.mode===id}
        onClick={()=>void send({op:'sample',mode:id})}>{label}</button>)}
    </div>}
    <div className="bx-row bx-spread bx-sim"><span className="bx-time"><ShieldCheck/>总经理委托 · 仅经营汇总</span>
      <button className="bx-link warn" disabled={busy} onClick={()=>void send({op:'stop'})}>撤回委托</button>
    </div>
    <div className="bx-split bx-market-body"><Evidence {...items}/><div className="bx-stack">
      <section className="bx-focus"><div className="bx-row"><LockKeyhole/>星核 · 调查结论</div>
        <h3>{d.fair?.day && d.fair.day>7 ? '询盘增量集中在展会' : d.result.title}</h3>
        <p>{d.fair ? '剔除展会带来的 0、8、35 条，三季询盘均为 28 条。暂不能判断区域需求增长。' : d.result.detail}</p>
      </section>
      {d.fair && <Fair {...items} key={String(d.fair.day)}/>}
      {d.result.decision==='verify' && <PublicCheck {...items}/>}
    </div></div>
    <Validation {...items}/>
    <details className="panel bx-card bx-details"><summary>调查记录 · {d.log.length}</summary>
      {d.log.map((item,i)=><div key={i} className="bx-log"><time>0{i+1}</time>{item}</div>)}
    </details>
  </div>
}
