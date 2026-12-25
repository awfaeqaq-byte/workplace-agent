import {useState} from 'react'
import {ChevronDown} from 'lucide-react'
import {crmHeaders,crmThemes,noticeHeaders,type CrmGrant,type CrmInsight} from '../shared/research-crm.ts'
import {catalog,type ResearchGrant} from '../shared/research.ts'
import './discovery.css'

export function CrmSettings({input,change,grant,permit,suggestion}:{input:CrmGrant;change:(c:CrmGrant)=>void;
  grant?:ResearchGrant;permit:(g?:ResearchGrant)=>void;suggestion?:string}){
  const [choice,select]=useState(grant?.subject??'')
  const [provider,pick]=useState<ResearchGrant['provider']>(grant?.provider??'bing')
  return <div className="nx-crm-settings">
    <label htmlFor="crm-source">询盘资料来源</label>
    <input id="crm-source" value={input.source} placeholder="系统名称、导出范围或批次" maxLength={80} onChange={e=>change({...input,source:e.target.value})}/>
    <p>在下方导入 CSV、TSV 或 JSON 数组。每行一个项目，日期使用 YYYY-MM-DD。只导出本岗位可查的必要字段。</p>
    <code>{crmHeaders}</code>
    <label className="live-feed-toggle"><input type="checkbox" checked={input.complete} onChange={e=>change({...input,complete:e.target.checked})}/>
      <span>两期各 90 天的导出都完整，部门、状态与渠道口径一致</span></label>
    <label htmlFor="crm-news">公开公告摘录（选填）</label>
    <textarea id="crm-news" rows={3} value={input.publications} maxLength={12000} placeholder={noticeHeaders}
      onChange={e=>change({...input,publications:e.target.value})}/>
    <p>按此表头粘贴公告清单，来源写发布方或原件编号。只作本人提供的资料，不会自动打开链接。</p>
    <code>{noticeHeaders}</code>
    <details open={!!grant||!!choice}><summary>独立授权行业查证 · {grant?'已开启':'默认关闭'}</summary>
      {suggestion&&<p>上轮建议核对「{suggestion}」。需你选择并确认。</p>}
      <label>公开行业词<select value={choice} onChange={e=>{select(e.target.value);permit()}}>
        <option value="">仅本机核查</option>
        {crmThemes.map(t=><option key={t}>{t}</option>)}
      </select></label>
      {choice&&<>
        <label>公开检索服务<select value={provider} onChange={e=>{pick(e.target.value as ResearchGrant['provider']);permit()}}>
          <option value="bing">必应</option><option value="brave">Brave Search</option>
        </select></label>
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
export function CrmPanel({crm}:{crm:CrmInsight}){
  return <div className="nx-crm" aria-label="CRM 询盘核查">
    <strong>{crm.source} · {crm.rows} 行</strong>
    {crm.previous&&crm.current&&<div className="nx-crm-bars">
      {[crm.previous,crm.current].map((t,i)=><div key={i}>
        <span>{i?'最近':'此前'} 90 天　{t.count} / {t.total} 个项目</span>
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
