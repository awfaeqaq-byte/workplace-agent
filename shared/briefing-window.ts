import {calendarBoundary} from './live-calendar.ts'

export const periodLabels={recent:'24 小时',today:'今天',night:'昨晚',yesterday:'昨天'} as const
export type BriefPeriod=keyof typeof periodLabels

// An end exactly at 08:00 belongs to the day shift. Query through the previous
// millisecond so every displayed timestamp corresponds to an included instant.
export function briefBounds(now:number,period:BriefPeriod,timeZone:string){
  const start=period==='recent'?now-86_400_000:
    calendarBoundary(now,timeZone,period==='today'?0:-1,period==='night'?20:0)
  const end=period==='night'||period==='yesterday'?
    Math.min(now,calendarBoundary(now,timeZone,0,period==='night'?8:0)-1):now
  return {start:new Date(start).toISOString(),at:new Date(end).toISOString()}
}
