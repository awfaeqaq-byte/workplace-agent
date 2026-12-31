import {useEffect,useMemo,useState} from 'react'
import {CalendarClock,ChevronDown} from 'lucide-react'
import {calendarLabel,calendarStamp,isCalendarSchedule,isCalendarZone,nextCalendarAt,type CalendarSchedule} from '../shared/live-calendar.ts'
import type {WatchPlan} from './watch-intent.ts'
import {NexusSelect,NexusOption} from './NexusSelect.tsx'

import './live-calendar.css'

export type PeriodDraft={minutes:string;calendar?:CalendarSchedule;note?:string}
export function periodDraft(plan?:WatchPlan):PeriodDraft{
  if(plan?.calendar)return {minutes:'',calendar:plan.calendar}
  if(plan?.minutes===0)return {minutes:'',note:plan.cadenceNote||'请核对原话中的日期和时间，手动选择复查周期。'}
  return {minutes:String(plan?.minutes??60)}
}

const all=[1,2,3,4,5,6,7],workdays=all.slice(0,5)
const labels='一二三四五六日'
const frequent=['Asia/Shanghai','Asia/Hong_Kong','UTC','Asia/Singapore','Asia/Tokyo','Asia/Kathmandu','America/New_York','Europe/London']
export function deviceZone(){
  const zone=Intl.DateTimeFormat().resolvedOptions().timeZone
  return isCalendarZone(zone)?zone:''
}
function zonesFor(initial:string,local:string){
  const supported=typeof Intl.supportedValuesOf==='function'?Intl.supportedValuesOf('timeZone'):[]
  return [...new Set([initial,local,...frequent,...supported].filter(Boolean))]
}

function PlannedClock({calendar,local}:{calendar:CalendarSchedule;local:string}){
  const [now,setNow]=useState(Date.now)
  useEffect(()=>{
    let timer:number|undefined
    const refresh=()=>{
      window.clearTimeout(timer)
      const current=Date.now()
      setNow(current)
      timer=window.setTimeout(refresh,60_025-current%60_000)
    }
    refresh()
    document.addEventListener('visibilitychange',refresh)
    return ()=>{window.clearTimeout(timer);document.removeEventListener('visibilitychange',refresh)}
  },[])
  const {weekdays,at}=calendar
  if(!isCalendarSchedule(calendar))return <p className="lv-clock-warning" role="status">
    {!weekdays.length?'请至少选一天。':!at?'请选择复查时刻。':'请核对复查时刻和时区。'}</p>
  const next=nextCalendarAt(calendar,now)
  return <div className="lv-clock-next" role="status">
    <CalendarClock size={16}/><div>
      <strong>下个计划时刻　{calendarStamp(next,calendar.timeZone)}</strong>
      {local&&local!==calendar.timeZone&&<span>本机 {calendarStamp(next,local)} · {local}</span>}
      <span>{calendarLabel(calendar)}</span>
    </div>
  </div>
}

function ClockFields({calendar,change,paused}:{calendar:CalendarSchedule;change:(next:CalendarSchedule)=>void;paused:boolean}){
  const [local]=useState(deviceZone)
  const choices=useMemo(()=>zonesFor(calendar.timeZone,local),[calendar.timeZone,local])
  const {weekdays,at,timeZone}=calendar
  const daily=weekdays.length===7,business=weekdays.join(',')===workdays.join(',')
  const choose=(next:number[])=>change({...calendar,weekdays:next})
  return <div className="lv-clock">
    <div role="group" aria-label="常用复查日期" className="lv-presets">
      <button type="button" aria-pressed={daily} onClick={()=>choose(all)}>每天</button>
      <button type="button" aria-pressed={business} onClick={()=>choose(workdays)}>周一至周五</button>
      <button type="button" aria-pressed={!daily&&!business} onClick={()=>{if(daily||business)choose([])}}>自选星期</button>
    </div>
    <div className="lv-clock-days" role="group" aria-label="每周复查日">
      {all.map(day=>{
        const checked=weekdays.includes(day)
        return <button key={day} type="button" aria-label={'周'+labels[day-1]} aria-pressed={checked}
          onClick={()=>choose(checked?weekdays.filter(d=>d!==day):[...weekdays,day].sort((a,b)=>a-b))}>{labels[day-1]}</button>
      })}
    </div>
    {business&&<p className="live-fine">只按周一至周五复查，节假日和调休不另作调整。</p>}
    <label className="live-line" htmlFor="lv-clock-at"><span className="live-label">复查时刻</span>
      <input required id="lv-clock-at" type="time" value={at} step="60" onChange={e=>change({...calendar,at:e.target.value})}/>
    </label>
    <label className="lv-clock-zone" htmlFor="lv-clock-zone">
      <span className="live-label">计划时区</span>
      <NexusSelect id="lv-clock-zone" required value={timeZone} onChange={e=>change({...calendar,timeZone:e.target.value})}>
        <NexusOption value="" disabled>选择时区</NexusOption>
        {choices.map(zone=><NexusOption key={zone} value={zone}>{zone}{zone===local?'（本机）':''}</NexusOption>)}
      </NexusSelect>
    </label>
    <PlannedClock calendar={calendar} local={local}/>
    <p className="live-fine">{paused?'保存后保持暂停，恢复时':'确认保存后'}立即检查一次。额外复查不会推迟计划时刻。</p>
    <details className="lv-clock-hints">
      <summary>时区、离线和重复时刻<ChevronDown size={14}/></summary>
      <p>以表单为准。更换设备不会改变计划时区。改选时区保留钟面时间。</p>
      <p>本机服务恢复后，错过的检查合并为一次。夏令时跳过的时刻当天不查，重复的时刻只在首次出现时检查。</p>
    </details>
  </div>
}

export function LiveCalendar({value,change,paused}:{value:PeriodDraft;change:(next:PeriodDraft)=>void;paused:boolean}){
  const {minutes,calendar,note}=value
  const setClock=(next:CalendarSchedule)=>change({calendar:next,minutes:''})
  return <>
    {note&&<p className="lv-clock-warning" role="status">{note}</p>}
    <div className="lv-presets lv-period-mode nx-segmented" role="group" aria-label="复查方式" data-segment-count={2} data-segment-index={calendar?1:0}>
      <button type="button" aria-pressed={!calendar} onClick={()=>{if(calendar)change({minutes:''})}}>固定间隔</button>
      <button type="button" aria-pressed={!!calendar} onClick={()=>{if(!calendar)setClock({at:'',timeZone:deviceZone(),weekdays:all})}}>指定时刻</button>
    </div>
    {calendar?<ClockFields calendar={calendar} paused={paused} change={setClock}/>:<>
      <div className="lv-presets nx-segmented" role="group" aria-label="常用复查周期" data-segment-count={3} data-segment-index={[60,1440,10080].indexOf(Number(minutes))}>
        {[[60,'每小时'],[1440,'每天'],[10080,'每周']].map(([n,label])=><button key={n} type="button"
          aria-pressed={Number(minutes)===n} onClick={()=>change({minutes:String(n)})}>{label}</button>)}
      </div>
      <div className="live-line live-cycle">
        <label className="live-label" htmlFor="lv-minutes">复查周期</label>
        <div className="live-with-icon">
          <span>每</span><input id="lv-minutes" type="number" min={1} max={10080} step={1} required value={minutes} onChange={e=>change({minutes:e.target.value})}/><span>分钟</span>
        </div>
      </div>
      <p className="live-fine">按每轮完成时间计算间隔，表单设置优先于目标文字。</p>
    </>}
  </>
}
