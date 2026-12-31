import { useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { X, Check, ChevronDown, LockKeyhole, LoaderCircle, BookOpenCheck, CircleHelp } from 'lucide-react'
import { people, type Actor } from '../shared/flows.ts'

export function Overlay({title,sub,children,close,wide=false,drawer=false}:{title:string;sub?:string;children:ReactNode;close:()=>void;wide?:boolean;drawer?:boolean}){
  const label=useId()
  const ref=useRef<HTMLDialogElement>(null)
  // Close while the native dialog is still in the document. Once React has
  // removed the portal the browser can no longer restore the opener's focus.
  useLayoutEffect(()=>{
    const el=ref.current!
    el.showModal()
    const before=document.body.style.overflow
    document.body.style.overflow='hidden'
    return ()=>{el.close();document.body.style.overflow=before}
  },[])
  return createPortal(<dialog aria-labelledby={label} className={'modal'+(drawer?' drawer':'')+(wide?' wide':'')} ref={ref}
    onCancel={e=>{e.preventDefault();close()}}
    onClick={e=>{if(e.target===ref.current){const r=ref.current.getBoundingClientRect();if(e.clientY<r.top||e.clientX<r.left||e.clientX>r.right||e.clientY>r.bottom)close()}}}>
    <header className="modal-head"><div>{sub&&<small>{sub}</small>}<h2 id={label}>{title}</h2></div><button className="icon" onClick={close} aria-label="关闭"><X size={19}/></button></header>
    <div className="modal-body">{children}</div>
  </dialog>,document.body)
}
export function Confirm({title,copy,ok,onConfirm,close}:{title:string;copy:string;ok:string;onConfirm:()=>void;close:()=>void}){
  return <Overlay title={title} close={close}>
    <p className="confirm-text">{copy}</p>
    <div className="actions-row end"><button className="btn" onClick={close}>取消</button><button className="btn primary" onClick={onConfirm}>{ok}</button></div>
  </Overlay>
}
export function Identity({actor,change,buttonRef}:{actor:Actor;change:(actor:string)=>Promise<void>;buttonRef?:RefObject<HTMLButtonElement|null>}){
  const [open,setOpen]=useState(false)
  return <>
    <button ref={buttonRef} className="identity" title="切换演示身份" aria-label={'当前身份 '+people[actor][0]+'，切换身份'} onClick={()=>setOpen(true)}>
      <b className="avatar">{actor==='director'?'演':people[actor][0][0]}</b><span>{people[actor][0]}</span><ChevronDown size={15}/>
    </button>
    {open&&<Overlay title="切换身份" sub="本地演示" close={()=>setOpen(false)}>
      <p className="hint">用不同岗位看同一笔业务。演示员可以控制样本与时钟，其他身份按各自的模拟权限查看。</p>
      <div className="actor-list">{Object.entries(people).map(([id,p])=>
        <button key={id} className={actor===id?'chosen':''} onClick={()=>{setOpen(false);void change(id)}}><span><strong>{p[0]}</strong><small>{p[1]}</small></span>{actor===id&&<Check size={16}/>}</button>
      )}</div>
    </Overlay>}
  </>
}
export const Loading=()=> <div className="loading" role="status"><LoaderCircle size={22} className="spin"/>正在读取工作区</div>
export const Hidden=({change}:{change:(actor:string)=>Promise<void>})=>
  <div className="panel no-access"><span><LockKeyhole size={27}/></span><h2>当前身份无可见内容</h2>
    <p>可以切换至获准的岗位，或用演示员查看完整流程。</p><button className="btn primary" onClick={()=>void change('director')}>回到演示员</button>
  </div>

const mapping=[
  ['H1','首次回看','nanoMuse Watch','公开动态先查七天。名册未齐时保留候选。','sales'],
  ['H2','关注识别','nanoMuse','区分转述、一般兴趣与限期委托。','memory'],
  ['H3','原文校验','nanoMuse','核对完整原句、企业主体、项目和目录。','sales'],
  ['H5','偏好整理','Orca','提交前核对来源授权和本人最新版本。','memory'],
  ['H6','建议去重','Orca','忽略建议不会取消已经登记的事项。','memory'],
  ['H8','主题发现','nanoMuse','对近期商机去重，判断集中度与外查权。','discovery'],
  ['R1','岗位巡检','Orca / OpenClaw','执行时核对当前委托，过滤重复巡检。','sales'],
  ['R2','到期复查','Hermes Radar','没有推送也能复查。合并到期与回调。','sales'],
  ['R3','任务恢复','Persistent Agent','进度和记忆分开，重启后从缺口继续。','sales'],
  ['R4','共享入口','Orca','按当前身份投递，主管只看汇总。','sales'],
  ['R5','控制权交接','ego(lite)','交还时重验账号与操作记录，拒绝旧点击。','bid'],
  ['R6','模型路由','Magpie','先核对资料和用途，再选择可用服务。','evaluation'],
  ['R8','事务发件箱','AWS','超时保留原动作号，只核查匹配回执。','bid'],
  ['R9','会议转写','Attendee','入会与使用转写单独授权，按发言编号去重。','meeting']
]
export function Guide({close}:{close:()=>void}){
  const [details,setDetails]=useState(false)
  return <Overlay title="演示指南" sub="NEXUS / 0.15" close={close} wide>
    <div className="mini-tabs nx-segmented" data-segment-count={2} data-segment-index={details?1:0}>
      <button className={!details?'on':''} onClick={()=>setDetails(false)}><CircleHelp size={16}/>快速上手</button>
      <button className={details?'on':''} onClick={()=>setDetails(true)}><BookOpenCheck size={16}/>架构对照</button>
    </div>
    {details?<div className="mapping">{mapping.map(([id,t,name,d,link])=>
      <a key={id} href={'#/'+link} onClick={close}><code>{id}</code><div><b>{t}</b><span>{name}</span><p>{d}</p></div></a>
    )}</div>:<div className="guide-body">
      <p className="hint">先用合成资料试用。工作台会真实保存你提交的职责和结果，场景演练使用独立的模拟时间。</p>
      {[
        ['live','发现产线异常','选「试试不设阈值的产线调查」，核对资料再开始。比较换新 6 个月和 12 个月的成本。'],
        ['studio','比较两批数据','试用「按产线汇总停机时长」，返回委托后换一批数字，再次执行，展开前后对比。'],
        ['meeting-desk','跟进会议承诺','选「直接核对原文」，查看责任人和更正记录。核实后再决定是否创建职责。'],
        ['sales','跨天跟进客户','点击「自动演示」，等到周二九点。核对两种触发原因、三份材料和一份私有草稿。'],
        ['sales','只改一个条件','切换同名客户、品名冲突或只读委托。打开调查记录，查看哪一步停止。'],
        ['oa','核对部门权限','先推进到财务核查，再收紧披露范围，切换林岚查看实际返回的内容。'],
        ['bid','检查代交与回执','分别核准内容与单次代交，模拟请求超时，用原编号核对回执。'],
        ['evaluation','核验模型答复','可导入答卷，查看逐题依据和错误。内置标准答卷只用于校验评分器。']
      ].map(([url,t,d],i)=><a key={i} href={'#/'+url} onClick={close}><span>{i+1}</span><div><b>{t}</b><p>{d}</p></div></a>)}
      <div className="note">场景演练使用模拟客户与回执。工作台中的公开查证、已连接模型和企业工具可能会向外发送资料，确认前请检查访问范围。</div>
    </div>}
  </Overlay>
}
