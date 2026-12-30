export const time=(s:string)=>new Date(s).toLocaleTimeString('zh-CN',{hour12:false,hour:'2-digit',minute:'2-digit'})
export function when(s:string,at:string) {
  const date=new Date(s)
  const current=new Date(at)
  if(date.toDateString()===current.toDateString())return '今天 '+time(s)
  const year=current.getFullYear()
  current.setDate(current.getDate()+1)
  if(date.toDateString()===current.toDateString())return '明天 '+time(s)
  return (year===date.getFullYear()?'':date.getFullYear()+' 年 ')+(date.getMonth()+1)+' 月 '+date.getDate()+' 日 '+time(s)
}
