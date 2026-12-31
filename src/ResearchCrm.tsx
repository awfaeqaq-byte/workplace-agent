import {useState} from 'react'
import {ChevronDown} from 'lucide-react'
import {crmHeaders,crmThemes,noticeHeaders,crmShare,crmDisposition,crmRegionKey,
  type CrmGrant,type CrmInsight,type CrmRegion,type CrmRow} from '../shared/research-crm.ts'
import {catalog,type ResearchGrant} from '../shared/research.ts'
import {NexusSelect,NexusOption} from './NexusSelect.tsx'

import './discovery.css'
import './research-crm.css'

export function CrmSettings({input,change,grant,permit,suggestion}:{input:CrmGrant;change:(c:CrmGrant)=>void;
  grant?:ResearchGrant;permit:(g?:ResearchGrant)=>void;suggestion?:string}){
  const [choice,select]=useState(grant?.subject??'')
  const [provider,pick]=useState<ResearchGrant['provider']>(grant?.provider??'bing')
  return <div className="nx-crm-settings">
    <label htmlFor="crm-source">询盘资料来源</label>
    <input id="crm-source" value={input.source} placeholder="系统名称、导出范围或批次" maxLength={80} onChange={e=>change({...input,source:e.target.value,complete:false})}/>
    <p>在下方导入 Excel 工作表、CSV、TSV 或 JSON 数组。每行一个项目，日期使用 YYYY-MM-DD。只导出本岗位可查的必要字段。</p>
    <code>{crmHeaders}</code>
    <label htmlFor="crm-region">关注地区（选填）</label>
    <input id="crm-region" value={input.region??''} placeholder="留空自动筛查，或填地区列原文" maxLength={50}
      onChange={e=>change({...input,region:e.target.value||undefined})}/>
    <p>请一并导入其他地区，才能核对占比。按地区列原标签统计，不自动归并国家或城市。主题与公告核查仍覆盖整表。</p>
    <label className="live-feed-toggle"><input type="checkbox" checked={input.complete} onChange={e=>change({...input,complete:e.target.checked})}/>
      <span>两期各 90 天的导出都完整，部门、状态与渠道口径一致</span></label>
    <label htmlFor="crm-news">公开公告摘录（选填）</label>
    <textarea id="crm-news" rows={3} value={input.publications} maxLength={12000} placeholder={noticeHeaders}
      onChange={e=>change({...input,publications:e.target.value})}/>
    <p>按此表头粘贴公告清单，来源写发布方或原件编号。只作本人提供的资料，不会自动打开链接。</p>
    <code>{noticeHeaders}</code>
    <details open={!!grant||!!choice}><summary>独立授权行业查证 · {grant?'已开启':'默认关闭'}</summary>
      {suggestion&&<p>上轮建议核对「{suggestion}」。需你选择并确认。</p>}
      <label>公开行业词<NexusSelect value={choice} onChange={e=>{select(e.target.value);permit()}}>
        <NexusOption value="">仅本机核查</NexusOption>
        {crmThemes.map(t=><NexusOption key={t}>{t}</NexusOption>)}
      </NexusSelect></label>
      {choice&&<>
        <label>公开检索服务<NexusSelect value={provider} onChange={e=>{pick(e.target.value as ResearchGrant['provider']);permit()}}>
          <NexusOption value="bing">必应</NexusOption><NexusOption value="brave">Brave Search</NexusOption>
        </NexusSelect></label>
        <p>每轮最多 8 次请求、35 秒，可能读取检索到的公开页面与关联原文。仅可发送以下搜索词。</p>
        <p>{catalog.public.terms.map(t=>(choice+' '+t).trim()).join('、')}</p>
        <label className="live-feed-toggle"><input type="checkbox" checked={!!grant} onChange={e=>permit(e.target.checked?
          {confirmed:true,topic:'public',subject:choice,domains:[],budget:8,provider}:undefined)}/>
          <span>我授权每轮使用上述公开行业词查证，不发送客户名单或内部编号</span></label>
      </>}
    </details>
  </div>
}
const state={linked:'可核查',blocked:'已暂停',ambiguous:'存疑',unmatched:'未匹配'}
const verdict:Record<CrmRegion['state'],string>={
  denominator:'其他地区减少',channel:'核对展会',channelUnknown:'渠道待核',concentrated:'核对单一客户',
  increase:'抽查质量',volume:'总量也在变',other:'未见同步增加',missing:'标签待核',hold:'暂缓比较'
}

function LedgerRows({rows,region}:{rows:CrmRow[];region?:string}){
  const [filter,setFilter]=useState('')
  const [query,setQuery]=useState('')
  const [limit,setLimit]=useState(6)
  const target=crmRegionKey(region??'')
  const here=(r:CrmRow)=>!target||crmRegionKey(r.region)===target
  const sets=[
    {value:'',label:'所有行',data:rows},
    ...(['current','previous'] as const).flatMap(bucket=>{
      const period=bucket==='current'?'本期':'上期'
      const included=rows.filter(r=>r.bucket===bucket)
      return [{value:bucket,label:period+(region?' · 该地区':' · 计入'),data:included.filter(here)},
        ...(region?[{value:bucket+'-other',label:period+' · 其他地区',data:included.filter(r=>!here(r))}]:[])]
    }),
    {value:'duplicate',label:'合并重复',data:rows.filter(r=>r.bucket==='duplicate')},
    {value:'excluded',label:'未计入',data:rows.filter(r=>!['current','previous','duplicate'].includes(r.bucket))},
    {value:'issues',label:'需核实',data:rows.filter(r=>r.issue||['conflict','unknown','future'].includes(r.bucket))}
  ]
  const q=crmRegionKey(query)
  const visible=(sets.find(s=>s.value===filter)??sets[0]).data.filter(r=>
    !q||[r.id,r.customer,r.row,r.region,r.channel,r.status,r.date].some(v=>crmRegionKey(v).includes(q)))
  return <div className="crm-rows">
    <div className="crm-filters">
      <NexusSelect aria-label="明细范围" value={filter} onChange={e=>{setFilter(e.target.value);setLimit(6)}}>
        {sets.map(s=><NexusOption value={s.value} key={s.value}>{s.label} · {s.data.length}</NexusOption>)}
      </NexusSelect>
      <input aria-label="筛选原始记录" maxLength={90} value={query} placeholder="项目号、客户号或行号"
        onChange={e=>{setQuery(e.target.value);setLimit(6)}}/>
    </div>
    <p className="crm-fine" role="status">共 {visible.length} 条 · 对应原始依据 [1]，行号按导入后的明细计算。</p>
    {visible.slice(0,limit).map(r=><div className="crm-record" key={r.row}>
      <p><strong>{r.row} · {r.id}</strong><span>{crmDisposition[r.bucket]}{r.sameAs}</span></p>
      <div>{r.date}　{r.region||'地区未填'}　客户 {r.customer}</div>
      <div>{r.status}　{r.channel||'渠道未填'}{r.issue==='identity'?'　客户主档待核':r.issue==='region'?'　地区待核':''}</div>
    </div>)}
    {visible.length>limit&&<button type="button" className="btn" onClick={()=>setLimit(n=>n+12)}>再显示 {Math.min(12,visible.length-limit)} 条</button>}
  </div>
}
function Ledger({rows,region}:{rows:CrmRow[];region?:string}){
  const [expanded,setExpanded]=useState(false)
  return <details className="crm-ledger" onToggle={e=>setExpanded(e.currentTarget.open)}>
    <summary>逐条核对计入、合并与排除 <ChevronDown size={14}/></summary>
    {expanded&&<LedgerRows rows={rows} region={region}/>}
  </details>
}
function Region({item,audit,main=false}:{item:CrmRegion;audit?:CrmRow[];main?:boolean}){
  const show=!['missing','hold'].includes(item.state)
  return <section className="crm-region" aria-label={item.region+'地区比较'}>
    <div className="crm-heading"><strong>{item.region} · 全部主题</strong><span>{verdict[item.state]}</span></div>
    <div className="crm-periods">
      {[item.previous,item.current].map((t,i)=><div key={i}>
        <strong>{i?'本期':'上期'} · {t.count} / {t.total} 项</strong>
        {show&&<div className="crm-percent"><b>{crmShare(t)}</b><div aria-hidden><i style={{width:(100*t.count/t.total)+'%'}}/></div></div>}
        <div>{show?'其他地区':'其他记录'} {t.total-t.count} 项 · {t.clients} 个客户号</div>
        <div>非展会 {t.organic} · 展会 {t.count-t.organic-t.untagged} · 待核 {t.untagged}</div>
        <small>{t.from} 至 {t.through}</small>
      </div>)}
    </div>
    {(!main||!show)&&<p>{item.reason}</p>}
    {!main&&<p>下一步　{item.next}</p>}
    {audit&&<Ledger rows={audit} region={item.region}/>}
  </section>
}
export function CrmPanel({crm}:{crm:CrmInsight}){
  const regional=crm.regional
  const first=regional?.requested||regional?.notable?regional.items[0]:undefined
  const others=regional?.items.slice(first?1:0)??[]
  return <div className="nx-crm" aria-label="CRM 询盘核查">
    <strong>{crm.source} · {crm.rows} 行</strong>
    {first&&<Region main item={first} audit={crm.audit} key={first.region}/>}
    {others.length>0&&<details className="crm-more">
      <summary>{first?'另看':'查看'} {others.length} 个地区 <ChevronDown size={14}/></summary>
      {others.map(item=><Region key={item.region} item={item} audit={crm.audit}/>)}
    </details>}
    {regional&&regional.total>regional.items.length&&<p className="crm-fine">共 {regional.total} 个地区，显示 {regional.items.length} 个。编辑资料填写关注地区可单独核对其他标签。</p>}
    {!first&&crm.audit&&<Ledger rows={crm.audit}/>}
    {crm.previous&&crm.current&&<div className="nx-crm-bars">
      <strong>主题「{crm.focus}」· 全部地区</strong>
      {[crm.previous,crm.current].map((t,i)=><div key={i}>
        <span>{i?'最近':'此前'} 90 天　{t.count} / {t.total} 个项目 · {crmShare(t)}</span>
        <div aria-hidden><i style={{width:(t.total?100*t.count/t.total:0)+'%'}}/></div>
        <small>{t.from} 至 {t.through} · {t.clients} 家客户 · 已知非展会 {t.organic} 条</small>
      </div>)}
    </div>}
    <details>
      <summary>核对字段与样本 · {crm.sample.length} 个项目 <ChevronDown size={14}/></summary>
      <p>同项目折叠 {crm.duplicates} 行，排除 {crm.excluded} 行。仅用近 90 天最近 10 个已确认项目，至少 5 个样本，同主题至少 3 条且占 60% 才提出方向。趋势比较使用两期全部有效项目。</p>
      <p>{crm.fields.join('　')}</p>
      <ul>{crm.sample.map(v=><li key={v.id}>{v.row} · {v.date} · {v.topic} · {v.id}</li>)}</ul>
    </details>
    {crm.projects.map(p=><article key={p.id} className="nx-crm-project">
      <b>{p.id} · {state[p.state]}</b>
      <p>{p.reason}</p>
      <small>公告 {p.sources.join('、')}{p.rows.length?'　询盘 '+p.rows.join('、'):''}</small>
      {p.draft&&<details><summary>查看内部跟进草稿 · 未发送 <ChevronDown size={14}/></summary><p>{p.draft}</p>
        <small>如需其他岗位协助，在本职责下预览并确认要披露的问题。</small></details>}
    </article>)}
  </div>
}
