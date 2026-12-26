import {useState} from 'react'
import {ChevronDown} from 'lucide-react'
import {bidColumns,bidKind,bidPhase,receiptFields,type BidGrant,type BidReport} from '../shared/bid.ts'
import './bid.css'

type Props={input?:BidGrant;locked:boolean;change:(value?:BidGrant)=>void}
export function BidSettings({input,locked,change}:Props){
  const [open,setOpen]=useState(!!input)
  return <details className="nx-bid-config" open={open} onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary>投标结果核验 · {input?'本机档案':'可选'} <ChevronDown size={16} aria-hidden="true"/></summary>
    <label className="live-feed-toggle">
      <input type="checkbox" disabled={locked} checked={!!input} onChange={e=>change(e.target.checked?
        {confirmed:true,project:'',lot:'',party:'',receipt:'',archive:''}:undefined)}/>
      <span>我确认本岗位获准读取投标回执和公告档案，仅核查、提醒本人和准备私稿</span>
    </label>
    {input&&<>
      <div className="nx-bid-fields">
        <label>项目编号<input value={input.project} type="text" maxLength={72} readOnly={locked} onChange={e=>change({...input,project:e.target.value})}/></label>
        <label>标段<input value={input.lot} type="text" maxLength={45} readOnly={locked} onChange={e=>change({...input,lot:e.target.value})}/></label>
        <label>投标主体全称<input value={input.party} type="text" maxLength={125} readOnly={locked} onChange={e=>change({...input,party:e.target.value})}/></label>
        <label>公告档案来源<input value={input.archive} type="text" placeholder="填写平台或台账名称" maxLength={90} onChange={e=>change({...input,archive:e.target.value})}/></label>
      </div>
      {locked&&<p className="live-fine">本职责固定核对同一项目、标段和主体。其他标的请单独创建。可在职责页暂停或撤权。</p>}
      <label>投标回执摘录<textarea rows={5} value={input.receipt} maxLength={1300} spellCheck={false} onChange={e=>change({...input,receipt:e.target.value})}
        placeholder={receiptFields.map((f,i)=>f+'：'+(i===4?'投标文件已接收':'')).join('\n')}/></label>
      <p className="live-fine">回执逐行填写以上五项，保留编号前导零。只核对摘录，不验证签章。请勿填登录凭据和访问密钥。</p>
      <p>下方导入公告档案，按以下表头整理 CSV、TSV 或 JSON。每次提供完整档案，版本用递增数字。</p>
      <code>{bidColumns}</code>
      <p className="live-fine">仅在本机重读档案。不会联网检索、登录采购平台、发送邮件或提交确认函。</p>
    </>}
  </details>
}

export function BidPanel({data:b,current}:{data:BidReport;current:boolean}){
  return <div className="nx-bid" data-phase={b.state}>
    <header><strong>{bidPhase[b.state]}</strong><span>{b.archive}</span></header>
    <div className="nx-bid-counts">{[['读取',b.checked],['匹配',b.matched],['折叠重复',b.duplicates],['新版本',b.newVersions]].map(([title,count])=>
      <span key={title}><b>{count}</b>{title}</span>)}</div>
    {b.records.length>0&&<details>
      <summary>核对公告版本与原句 · {b.records.length} 份</summary>
      {b.records.map(r=><article key={r.no}>
        <strong>{bidKind[r.kind]} · {r.no} 第 {r.version} 版</strong>
        <small>{r.row} · {r.date||'日期待核'} · {r.publisher||'发布方待核'}</small>
        <blockquote>{r.text||'缺少原文'}</blockquote>
        <p>{r.reason}</p>
      </article>)}
      {b.index.length>b.records.length&&<small>优先展示决定当前状态的公告，最多 20 份。未重读到的旧版不作为本轮原句。</small>}
    </details>}
    {b.deadline&&<p>回函截止时间（北京时间） {new Date(b.deadline).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})}{b.due?' · 已到期，请核对平台记录':''}</p>}
    {b.draft&&(current?<div className="nx-bid-draft">
      <strong>内部私稿 · 未提交</strong>
      <p>{b.draft}</p>
      <small>稿件版本 {b.draftVersion} · 请核对原件、签署权限和期限</small>
    </div>:<p>这是历史或暂停中的核查结果，旧稿不作为当前办理依据。</p>)}
    <small>投标回执仅证明投标文件的接收情况。确认函的提交状态须另查平台回执。</small>
  </div>
}
