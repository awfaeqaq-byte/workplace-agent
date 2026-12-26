import {useId,useRef,useState,type ReactNode} from 'react'
import {ArrowUp,ChevronRight} from 'lucide-react'
import type {EquipmentReview as Review,EquipmentReviewItem as Item} from '../shared/discovery.ts'
import './equipment-review.css'

const price={dated:'报价在有效期内',conditional:'报价期限待核',blocked:'报价未采用',conflict:'报价冲突',missing:'缺报价'}
function cost(item:Item){
  const e=item.economics,v=e.annualDifference
  if(e.mode==='estimate'&&v!=null)
    return v===0?'试算持平':'试算首年'+(v>0?'少':'多')+'支出 '+Math.abs(v).toLocaleString('zh-CN')+e.currency
  if(e.mode==='optimistic')return '仅有乐观边界'
  if(e.missing.includes('旧机可变现残值'))return '缺旧机残值'
  if(e.missing.length)return '缺 '+e.missing.length+' 项依据'
  return '暂不能试算'
}
function status(item:Item){
  if(item.dimensions.length)return item.dimensions.join('、')+'偏离'
  if(item.gaps.length)return '依据待补'
  return '未见运行偏离'
}

type Props={review:Review;detail:(item:Item)=>ReactNode}
export function EquipmentReview({review,detail}:Props){
  const uid=useId()
  const [selected,setSelected]=useState(review.focusId)
  const panel=useRef<HTMLDivElement>(null)
  const list=useRef<HTMLDivElement>(null)
  const active=review.items.find(i=>i.id===selected)??review.items[0]
  const costs=review.costReview!==false
  const pick=(id:string)=>{
    setSelected(id)
    requestAnimationFrame(()=>{
      const el=panel.current
      if(!el)return
      const top=el.getBoundingClientRect().top
      if(top>window.innerHeight*.63||top<0){
        el.focus({preventScroll:true})
        el.scrollIntoView({block:'start'})
      }
    })
  }
  const back=()=>{
    const current=list.current?.querySelector<HTMLButtonElement>('button[aria-pressed=true]')
    current?.focus({preventScroll:true})
    current?.scrollIntoView({block:'center'})
  }
  const changed=review.items.filter(i=>i.revisionNote).length
  const adverse=review.items.filter(i=>i.dimensions.length).length
  return <div className="nx-equip">
    <div className="nx-equip-heading">
      <strong>设备巡检 · 已核对 {review.items.length} / {review.total} 组</strong>
      <span>{review.groupBy}</span>
    </div>
    <p className="nx-equip-reason">{review.reason}</p>
    {!!(review.invalidRows||review.omitted)&&<p className="nx-equip-limit">
      {review.omitted>0&&<>最多核查前 12 组，另有 {review.omitted} 组未列入。请分表复查。</>}
      {review.invalidRows>0&&<>{review.invalidRows} 条记录分组缺失或格式不符，请核对设备编号。</>}
    </p>}
    <div className="nx-equip-caption">
      <span>{adverse} 组运行偏离{changed>0?' · '+changed+' 组判断更新':''}</span>
      <small>选择设备查看依据</small>
    </div>
    <div ref={list} className="nx-equip-list" role="group" aria-label="选择设备">
      {review.items.map(i=><button type="button" key={i.id}
        aria-pressed={active.id===i.id} onClick={()=>pick(i.id)} aria-controls={uid+'-detail'}>
        <span className="nx-equip-title"><strong>{i.group}</strong>
          {review.firstIds.includes(i.id)&&<b>先核查</b>}
        </span>
        <span className="nx-equip-cost">{costs?cost(i):i.observedOn??'日期未核'}</span>
        <span className="nx-equip-condition" data-attention={!!i.dimensions.length}>{status(i)}</span>
        <span className="nx-equip-state" data-state={costs?i.quoteState:undefined}>{costs?price[i.quoteState]:i.rows+' 条记录'}</span>
        {i.revisionNote&&<span className="nx-equip-change">本轮更新 · {i.revisionNote.split('。',1)[0]}</span>}
        <ChevronRight aria-hidden size={15}/>
      </button>)}
    </div>
    <div tabIndex={-1} ref={panel} id={uid+'-detail'} role="region" aria-label="所选设备详情" className="nx-equip-detail">
      <div className="nx-equip-title">
        <strong aria-live="polite">{active.group}</strong>
        <button type="button" onClick={back}><ArrowUp size={13} aria-hidden/>设备列表</button>
      </div>
      <p className="nx-equip-meta">资料 [1] · 第 {active.record} 条 · 本组 {active.rows} 条
        {active.observedOn?' · 观测于 '+active.observedOn:''}{active.period?' · 费用周期 '+active.period:''}</p>
      {active.revisionNote&&<p className="nx-equip-change">与上轮相比 · {active.revisionNote}</p>}
      {!!active.evidence.length&&<ul className="nx-equip-readings">
        {active.evidence.map((text,i)=><li key={i}>{text}</li>)}
      </ul>}
      {active.gaps.map((gap,i)=><p key={i} className="nx-equip-gap">{gap}</p>)}
      <div className="nx-equip-next"><b>核查建议</b><span>{active.action}</span></div>
      {costs&&detail(active)}
    </div>
    <details>
      <summary>如何确定核查顺序</summary>
      <p>只比较同一观测时段、相同指标和单位的设备。每组需要本次读数和至少 3 条历史读数。先看质量、可用性、效率是否有多个方向同时恶化，同一方向只计一次。并列时不再细分。设备名称顺序与默认展开位置不代表风险等级。</p>
      <p>计划检修、换线、订单和材料变化也会造成偏离。请先核对现场记录。{costs&&'成本与报价单独试算，不用于判断运行异常。'}</p>
    </details>
  </div>
}
