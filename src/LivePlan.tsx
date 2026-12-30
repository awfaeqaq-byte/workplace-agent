import {CalendarClock,Globe2,ShieldCheck} from 'lucide-react'
import {providerNames,topicNames,type ResearchGrant} from '../shared/research.ts'
import type {SavedFile} from '../shared/computer.ts'
import {calendarLabel,isCalendarSchedule,type CalendarSchedule} from '../shared/live-calendar.ts'
import {WorkVersion} from './LiveWorkSource.tsx'

type Props={
  feed:boolean;onFileChange:boolean;notes:string;addresses:string[];query:string;conditional:boolean
  workspace:boolean;workFile?:SavedFile
  policy:boolean;crm:boolean;bid:boolean;research?:ResearchGrant;suggested?:boolean;minutes:number;calendar?:CalendarSchedule;review:string;paused:boolean
}
const period=(n:number)=>{
  if(!Number.isInteger(n)||n<1||n>10080)return '请核对周期'
  if(n===10080)return '每周'
  if(n===1440)return '每天'
  if(n===60)return '每小时'
  return n%1440===0?'每 '+n/1440+' 天':n%60===0?'每 '+n/60+' 小时':'每 '+n+' 分钟'
}

export function LivePlan({feed,workspace,workFile,onFileChange,notes,addresses,query,conditional,policy,crm,bid,research,minutes,calendar,review,paused,suggested}:Props){
  const online=addresses.length>0||!!query||!!research
  const targets=[...new Set(addresses.map(raw=>{
    try {
      const parsed=new URL(raw)
      return !parsed.username&&!parsed.password&&['http:','https:'].includes(parsed.protocol)?parsed.hostname:'请核对网址'
    }catch{return '请核对网址'}
  }))]
  const base=bid?'投标档案与回执':crm?'本岗询盘记录':policy?'政策及本部门制度':'本次输入的内部资料'
  const mode=workspace?workFile?.name||'请先选择工作文件':feed?'本机专属 CSV':notes.trim()?base:'未提供内部资料'
  const advance=(feed||workspace)&&onFileChange
  const schedule=calendar?isCalendarSchedule(calendar)?calendarLabel(calendar):'请核对日期和时刻':period(minutes)
  const cadence=advance?schedule+'，更新时提前复查':schedule
  return <section className="lv-plan" aria-label="本次跟进范围">
    <h3><ShieldCheck size={17}/>本次跟进范围</h3>
    <dl>
      <div><dt>{workspace?'工作区文件':'内部资料'}</dt><dd>{mode}</dd></div>
      {workFile&&<div><dt>确认版本</dt><dd><WorkVersion value={workFile.version}/></dd></div>}
      <div><dt>{paused?'恢复后复查':'后续复查'}</dt><dd>{cadence}</dd></div>
      {paused&&<div><dt>保存后</dt><dd>保持暂停，需手动恢复</dd></div>}
      {review&&<div><dt>另行提醒</dt><dd>{review.replace('T',' ')}{calendar?'（本机）':''}</dd></div>}
    </dl>
    {online?<div className="lv-disclosure">
      <strong><Globe2 size={16}/>将访问公开网络</strong>
      {targets.length>0&&<p>读取 {targets.join('、')} 及相关公开链接。</p>}
      {query&&<p>{conditional?'满足条件时，':''}必应将收到你填写的公开搜索词。</p>}
      {research&&<p>自主查证{topicNames[research.topic]}，使用{providerNames[research.provider]}，每轮最多 {research.budget} 次请求。</p>}
      {advance&&<p>文件更新触发的提前复查也可能按上述范围联网。</p>}
    </div>:<p className="lv-private"><CalendarClock size={15}/><span>{suggested?'普通跟进只核对本机资料。要同步查看公开变化，选下方「联网查证并开始」。':<>未安排公开检索。{!feed&&!workspace&&notes.trim()?'资料有变时，请编辑职责或改用持续读取。':'复查需要本机服务保持运行。'}</>}</span></p>}
  </section>
}
