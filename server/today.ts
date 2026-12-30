import type {Pool} from 'pg'
import type {Attention,Snapshot} from '../shared/today.ts'
import {people,type Actor} from '../shared/flows.ts'
import {canRun} from './kernel/catalog.ts'
import {fail,scoped,setScope,type Context} from './store.ts'
import {snapshot} from './companion/store.ts'
import {inQuiet} from './companion/derive.ts'
import {isCompanionPending,isCompanionScheduled} from '../shared/companion.ts'
import {receiptProgress,receiptStatus,type ReceiptProgress} from './bridge/progress.ts'
import {reusableMethods} from './kernel/reuse.ts'
import type {Mission} from '../shared/live.ts'

// A reader in the current role. No "manager" bypass. SQL projections exclude
// worksheets, model responses, source excerpts, approval parameters and PII.
export async function today(pool:Pool,s:Context,noticeVersions?:Map<string,string>,receipts:ReceiptProgress=receiptProgress()):Promise<Snapshot>{
  if(!canRun(s.actor))fail(403,'这个身份不能读取个人工作台。')
  return scoped(pool,s,'live-'+s.actor,async c=>{
    const date=new Date(),at=date.toISOString()
    const view:Snapshot={actor:s.actor,at,focus:[],history:[],next:[],waiting:[],running:[],reuse:[],quiet:false,
      metrics:{checks:0,silent:0,live:0,tracking:0,tools:0,files:0},counts:{waiting:0,working:0}}
    const {metrics,counts,focus,next,history,waiting,running}=view
    const paused:Attention[]=[]
    const entries=await c.query<{
      id:string;title:string;status:string;checked:string|null;next:string|null;due:string|null;flag:string|null;cases:Mission[]
      checks:number;silent:number;changed:boolean;created:string;lost:string|null;bindingLost:boolean;current:boolean
    }>(`SELECT id,body->>'goal' title,body->>'status' status,body#>>'{runs,0,at}' checked,body->>'nextAt' next,
      body#>>'{pendingDue,at}' due,body#>>'{runs,0,attention,at}' flag,body#>'{book,cases}' cases,
      ((body#>>'{runs,0,sourceEpoch}') IS NOT DISTINCT FROM (body->>'sourceEpoch') AND
       coalesce(body#>>'{runs,0,goal}',body->>'goal')=body->>'goal') AS current,
      coalesce((body#>>'{book,checks}')::int,0) checks,coalesce((body#>>'{book,silent}')::int,0) silent,
      coalesce(jsonb_array_length(body#>'{runs,0,changes}'),0)>0 changed, body->>'createdAt' created,
      body->>'bindingLostAt' lost,body->>'bindingLost'='true' AS "bindingLost"
      FROM live_jobs WHERE body->>'status'<>'revoked'`)
    const last=(a:{at:string},b:{at:string})=>Date.parse(b.at)-Date.parse(a.at)
    for(const r of entries.rows){
      const href='#/live?job='+r.id
      if(r.status==='paused'){
        if(!r.bindingLost){
          paused.push({id:r.id,area:'live',title:r.title,href,at:r.checked??r.created,level:'info',reason:'可查看上次结果或恢复跟进'})
          continue
        }
        focus.push({id:r.id,area:'live',title:r.title,href,at:r.lost??r.created,level:'verify',
          reason:'文件或授权失效，已暂停。请重新选择工作文件并确认。'})
        continue
      }
      metrics.checks+=r.checks;metrics.silent+=r.silent;metrics.live++
      const busy=r.status==='running'||r.status==='queued'
      const cases=r.cases??[]
      // An old run can outlive a change of goal or file binding. Its alert
      // may also be a carried-forward suggestion whose acceptance has expired.
      // Explicitly accepted follow-ups remain due until the owner resolves them.
      const eligible=(m:Mission)=>m.expiresAt>at&&(!m.goal||m.goal===r.title)
      const pending=r.current?cases.filter(m=>m.state==='suggested'&&eligible(m)):[]
      const stale=cases.some(m=>m.proposedAt===r.flag&&(m.state==='expired'||m.state==='suggested'&&!eligible(m)))
      const flag=r.current&&!stale?r.flag:null
      const overdue=cases.filter(m=>m.state==='tracking'&&m.followAt&&m.followAt<=at)
      if(r.next||busy)next.push({kind:'调查',href,busy,title:r.title,at:r.next??at})
      for(const m of cases)if(m.state==='tracking'&&m.followAt&&m.followAt>at)next.push({kind:'到期核实',href,busy:false,title:m.title,at:m.followAt})
      const reason=r.status==='failed'?'调查未完成，请检查来源':r.due||overdue.length?'约定期限已到，待核实':
        pending.length?pending.length+' 项后续建议待确认':flag?'有新提醒，请核对依据':''
      const checked=r.current?r.checked:null
      const caseAt=r.status==='failed'?undefined:overdue.length?overdue.map(m=>m.followAt!).sort().at(-1):
        pending.map(m=>m.proposedAt).sort().at(-1)
      const data={id:r.id,area:'live' as const,title:r.title,href,at:r.due??caseAt??flag??checked??r.created}
      if(busy)running.push({...data,at:checked??r.created,reason:r.status==='queued'?'已排队，等候调查':'管家正在核对来源',level:'info'})
      if(reason){
        const level=r.due||overdue.length||r.status==='failed'?'verify':'reply'
        const readStamp=level==='reply'&&!pending.length&&flag?flag:undefined
        // Keep an internal event identity separate from the last polling time.
        // Never include case keys or the new notification state in /v1/today.
        if(noticeVersions&&r.status!=='failed'&&(r.due||overdue.length||pending.length)){
          noticeVersions.set(href,JSON.stringify([r.due,
            overdue.map(m=>[m.key,m.followAt]).sort(),
            pending.map(m=>[m.key,m.proposedAt]).sort()]))
        }
        focus.push({...data,reason,level,readStamp})
      }
      if(checked){
        const detail=r.flag===checked?'本轮有新提醒':r.changed?'发现新的变化':
          r.checks>1?'未新增提醒，已静默复查':'已完成首次检查'
        history.push({...data,at:checked,reason:detail,level:'info'})
      }
    }
    const tickets=await c.query<{id:string;status:string;sender:Actor;recipient:Actor;updated:Date}>(`SELECT id,status,sender,recipient,updated
      FROM live_handoffs WHERE expires>clock_timestamp() AND
      ((recipient=$1 AND status IN ('pending','accepted')) OR (sender=$1 AND status IN ('pending','accepted','answered','declined','sealed')))`,[s.actor])
    for(const v of tickets.rows){
      const inbound=v.recipient===s.actor
      const role=people[inbound?v.sender:v.recipient]?.[1]??'同事'
      const data={id:v.id,area:'handoff' as const,href:'#/handoff?ticket='+v.id,at:v.updated.toISOString()}
      if(inbound)focus.push({...data,title:role+'的协作请求',reason:v.status==='pending'?'请确认是否受理':'已受理，等待你的回复',level:'reply'})
      else if(['pending','accepted'].includes(v.status))waiting.push({...data,title:'请'+role+'核查',reason:v.status==='pending'?'等待对方受理':'已受理，等待对方回复',level:'info'})
      else history.push({...data,title:role+'更新了协作状态',reason:v.status==='answered'?'已答复':v.status==='declined'?'已拒绝':'已收回答复',level:'info'})
    }
    for(const v of await receipts(c,s)){
      if(!v.shown)continue
      const {state,detail:reason}=receiptStatus(v,date.getTime())
      const data={id:v.id,area:'bridge' as const,href:'#/bridge?action='+v.id,at:v.updated.toISOString(),reason}
      if(state==='review'){
        if(v.status==='preview')focus.push({...data,title:'有一份业务预览待批准',level:'reply'})
        else focus.push({...data,title:'一项企业操作尚未核实',level:'verify'})
      }else if(state==='done')history.push({...data,title:'企业端返回匹配的回执',level:'info'})
      else if(state==='failed')history.push({...data,title:'企业端拒绝提交',level:'info'})
      else if(state==='running'||state==='waiting')waiting.push({...data,title:'等待企业端回执',level:'info'})
    }
    await setScope(c,s.tenant,'studio-'+s.actor)
    metrics.tools=+(await c.query("SELECT count(*) FROM studio_skills WHERE body->>'enabled'='true'")).rows[0].count
    const runs=await c.query<{id:string;status:string;updated:string;title:string|null;expires:string|null}>(`SELECT id,body->>'status' status,body->>'updated' updated,
      body#>>'{approval,expires}' expires,
      CASE WHEN ref IS NULL THEN body->>'goal' END AS title FROM studio_runs WHERE body->>'status' NOT IN ('cancelled')`)
    for(const v of runs.rows){
      const data={id:v.id,area:'studio' as const,title:v.title||'基于已有资料的委托',href:'#/studio?run='+v.id,at:v.updated}
      if(v.status==='approval'){
        if(v.expires&&Date.parse(v.expires)>date.getTime())focus.push({...data,level:'reply',reason:'先核对工具参数，再确认调用'})
      }
      else if(v.status==='unknown')focus.push({...data,level:'verify',reason:'没有收到可靠回执，请先到原服务核实'})
      else if(['running','queued'].includes(v.status))running.push({...data,level:'info',reason:v.status==='queued'?'正在排队':'管家正在处理委托'})
      else if(v.status==='failed')focus.push({...data,level:'verify',reason:'未完成，请查看中断原因'})
      else if(v.status==='reviewed')history.push({...data,level:'info',reason:'人工核实记录已保存，可回看依据'})
      else history.push({...data,level:'info',reason:'已产生结果，可查看执行记录'})
    }
    if(runs.rows.length>1)view.reuse=await reusableMethods(c,date)
    const watches=await c.query<{
      id:string;status:string;title:string;next:string|null;updated:string;unread:boolean;checked:number;quiet:number
      observed:string|null;trigger:string|null;changed:boolean;version:string
    }>(`SELECT id,body->>'status' status,
      concat(body->>'changed','/',body->>'dueChecked') AS version,
      coalesce((body->>'checked')::int,0) checked,coalesce((body->>'quiet')::int,0) quiet,
      body#>>'{history,0,at}' observed,body#>>'{history,0,trigger}' trigger,(body#>>'{history,0,changed}')::boolean changed,
      body->>'skillName' title,body->>'next' next,body->>'updated' updated,(body->>'unread')::boolean unread FROM studio_watches`)
    for(const v of watches.rows){
      const href='#/studio?watch='+v.id
      if(v.unread)noticeVersions?.set(href,v.version)
      metrics.checks+=v.checked
      metrics.silent+=v.quiet
      if(v.status==='running')running.push({id:v.id,area:'studio',level:'info',href,title:v.title,at:v.updated,reason:'正在复算已授权的工作文件'})
      if(v.next){metrics.tracking++;next.push({title:v.title,href,at:v.next,busy:v.status==='running',kind:'复算'})}
      if(v.observed&&v.next)history.push({id:v.id,area:'studio',level:'info',href,title:v.title,at:v.observed,
        reason:v.changed?'复算结果有变化':v.trigger==='initial'?'已完成首次复算':v.trigger==='due'?'已到约定复核时间':'复算结果未变化，已静默记录'})
      if(v.unread)focus.push({id:v.id,area:'studio',level:'verify',href,title:v.title,at:v.updated,
        reason:v.status==='stopped'?'持续复算已停止，不会再读取文件':v.next?'计算结果变化或已到复核时间':'持续复算已暂停，请检查输入和授权'})
    }
    await setScope(c,s.tenant,'computer-'+s.actor)
    metrics.files=+(await c.query('SELECT count(*) FROM work_files')).rows[0].count
    // The inbox lock may have crossed a quiet boundary or a deadline. A
    // routine scan must not bring an old suggestion back to the top.
    const {book,asOf}=await snapshot(c,s)
    view.quiet=inQuiet(book.settings,new Date(asOf))
    const pending=book.entries.filter(e=>isCompanionPending(e,asOf,view.quiet))
    const due=pending.flatMap(e=>e.remindAt?[e.remindAt]:[])
    if(pending.length)focus.push({id:'companion',href:'#/companion',area:'companion',
      title:due.length?due.length+' 条预约提醒已到时间':pending.length+' 条个人建议等待核对',
      reason:due.length?(pending.length>due.length?'另有 '+(pending.length-due.length)+' 条建议待确认':'请在收件箱核对事项'):'只有确认后才会记住',
      at:(due.length?due:pending.map(e=>e.createdAt)).sort().at(-1)!,level:due.length?'verify':'reply'})
    const schedule=new Map<string,number>()
    for(const entry of book.entries)if(isCompanionScheduled(entry,asOf)){
      const time=entry.remindAt
      schedule.set(time,(schedule.get(time)??0)+1)
    }
    for(const [time,n] of schedule)next.push({kind:'个人提醒',title:n+' 条已安排的收件箱提醒',at:time,href:'#/companion?tab=scheduled',busy:false})
    counts.waiting=waiting.length
    counts.working=running.length
    waiting.sort(last)
    running.sort(last)
    const order:Record<Attention['level'],number>={verify:0,reply:1,info:2}
    focus.sort((a,b)=>order[a.level]-order[b.level]||last(a,b))
    next.sort((a,b)=>Number(b.busy)-Number(a.busy)||last(b,a)||a.href.localeCompare(b.href))
    view.history=history.sort(last).slice(0,20)
    if(paused.length)view.paused=paused.sort(last)
    return view
  })
}
