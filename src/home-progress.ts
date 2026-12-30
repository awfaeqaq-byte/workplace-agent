import type {Area,Attention,NextCheck,Snapshot} from '../shared/today.ts'

export function checkArea(check:NextCheck):Area{
  return check.kind==='个人提醒'?'companion':check.kind==='复算'?'studio':'live'
}

type Row=Pick<Attention,'href'|'title'|'reason'|'area'>&{
  status:'待处理'|'执行中'|'等待中'|'跟进中'|'已核对'|'有结果'|'已暂停'
  upcoming:NextCheck[]
}

// One destination per summary, one row per occurrence on the calendar.
// Multiple commitments can share the very same job, title and timestamp.
export function homeProgress(data:Pick<Snapshot,'running'|'waiting'|'history'|'next'|'paused'>,focus:Attention[]){
  const schedule=data.next.filter(check=>!check.busy).sort((a,b)=>Date.parse(a.at)-Date.parse(b.at))
  const checks=new Map<string,NextCheck[]>()
  for(const check of schedule){
    const group=checks.get(check.href)
    if(group)group.push(check)
    else checks.set(check.href,[check])
  }
  const rows=new Map<string,Row>()
  function add(item:Pick<Row,'href'|'title'|'reason'|'area'>,status:Row['status']){
    if(!rows.has(item.href))rows.set(item.href,{...item,status,upcoming:checks.get(item.href)??[]})
  }
  for(const item of focus)add(item,'待处理')
  for(const item of data.running)add(item,'执行中')
  for(const item of data.waiting)add(item,'等待中')
  const history=new Map(data.history.map(item=>[item.href,item]))
  for(const check of data.next)if(check.busy)add({...check,reason:check.kind,area:checkArea(check)},'执行中')
  for(const check of schedule)add(history.get(check.href)??{...check,reason:check.kind,area:checkArea(check)},'跟进中')
  for(const item of data.history)add(item,item.area==='live'?'已核对':'有结果')
  for(const item of data.paused??[])add(item,'已暂停')
  return {rows:[...rows.values()],schedule}
}
