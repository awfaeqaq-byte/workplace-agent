import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { X, Check, ChevronDown, LockKeyhole, LoaderCircle, BookOpenCheck, CircleHelp } from 'lucide-react'
import { people, type Actor } from '../shared/flows.ts'

export function Overlay({title,sub,children,close,wide=false,drawer=false}:{title:string;sub?:string;children:ReactNode;close:()=>void;wide?:boolean;drawer?:boolean}){
  const label=useId()
  const ref=useRef<HTMLDialogElement>(null)
  useEffect(()=>{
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
export function Identity({actor,change}:{actor:Actor;change:(actor:string)=>Promise<void>}){
  const [open,setOpen]=useState(false)
  return <>
    <button className="identity" title="切换演示身份" aria-label={'当前身份 '+people[actor][0]+'，切换身份'} onClick={()=>setOpen(true)}>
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
  return <Overlay title="演示指南" sub="NEXUS / 0.14" close={close} wide>
    <div className="mini-tabs">
      <button className={!details?'on':''} onClick={()=>setDetails(false)}><CircleHelp size={16}/>快速上手</button>
      <button className={details?'on':''} onClick={()=>setDetails(true)}><BookOpenCheck size={16}/>架构对照</button>
    </div>
    {details?<div className="mapping">{mapping.map(([id,t,name,d,link])=>
      <a key={id} href={'#/'+link} onClick={close}><code>{id}</code><div><b>{t}</b><span>{name}</span><p>{d}</p></div></a>
    )}</div>:<div className="guide-body">
      <p className="hint">所有业务材料均为虚构。销售主线使用本地数据库与两个后台进程。各场景有独立的模拟时间。</p>
      {[
        ['sales','跨天跟进客户','点击「自动演示」，等到周二九点。核对两种触发原因、三份材料和一份私有草稿。'],
        ['sales','只改一个条件','切换同名客户、品名冲突或只读委托。打开调查记录，查看哪一步停止。'],
        ['oa','核对部门权限','先推进到财务核查，再收紧披露范围，切换林岚查看实际返回的内容。'],
        ['bid','检查代交与回执','分别核准内容与单次代交，模拟请求超时，用原编号核对回执。'],
        ['evaluation','核验模型答复','可导入答卷，查看逐题依据和错误。内置标准答卷只用于校验评分器。']
      ].map(([url,t,d],i)=><a key={i} href={'#/'+url} onClick={close}><span>{i+1}</span><div><b>{t}</b><p>{d}</p></div></a>)}
      <div className="note">仅在本机体验。客户系统、OA、会议、平台回执和外查均为模拟，不会联系客户或提交真实业务。</div>
    </div>}
  </Overlay>
}
