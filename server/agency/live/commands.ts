import {randomUUID} from 'node:crypto'
import type {Pool} from 'pg'
import {z} from 'zod'
import type {AgencyBoard,AgencyLiveCommand,AgencyLiveItem,AgencyStart} from '../../../shared/agency-live.ts'
import {correspondents} from '../../../shared/handoff.ts'
import type {Actor} from '../../../shared/flows.ts'
import {sensitive} from '../../chat/content.ts'
import {skipRecall} from '../../companion/derive.ts'
import {presentationReader} from '../../companion/store.ts'
import {agencyQuestion} from '../../live/handoff.ts'
import {fail,type Client,type Context} from '../../store.ts'
import {hash} from '../json.ts'
import {authorityBinding,rankCards} from '../index.ts'
import {closeCard,receipt,resetWake,restartReview,reviewAt} from './actions.ts'
import {dailyAttention} from './attention.ts'
import {bound,dropPreview,duty,evidence,handoffStatus,lock,save,withRoster} from './storage.ts'
import {closed,current,day,iso,type ModelSource,type Stored} from './types.ts'

const text=(n:number)=>z.string().trim().min(2).max(n).refine(t=>t.isWellFormed()&&!t.includes('\0')&&!sensitive(t))
const id=z.uuid().toLowerCase()
const rev=z.number().int().positive().max(2147483647)
const stamp={id,rev}
const schema=z.discriminatedUnion('op',[
  z.strictObject({op:z.literal('start'),id,job:id,revision:rev,profile:z.string().min(1).max(160),goal:text(500),
    dueAt:z.iso.datetime(),recipient:z.enum(correspondents).optional(),updates:z.boolean(),measure:z.boolean(),confirmed:z.literal(true),
    presentationPin:z.string().regex(/^[a-f0-9]{64}$/).optional()}),
  z.strictObject({op:z.enum(['cancel','preview','dismiss','stopMeasure','clearRule']),...stamp}),
  z.strictObject({op:z.literal('send'),...stamp,preview:id,confirmed:z.literal(true)}),
  z.strictObject({op:z.literal('reply'),...stamp,answer:text(500),confirmed:z.literal(true),
    rule:z.discriminatedUnion('mode',[
      z.strictObject({mode:z.literal('clear')}),
      z.strictObject({mode:z.literal('replace'),text:text(260),confirmed:z.literal(true)}),
    ]).optional()}),
  z.strictObject({op:z.literal('activity'),id,kind:z.enum(['decision','resume','review']),record:id,
    durationMs:z.number().int().min(1).max(30000)}),
])

async function enroll(c:Client,s:Context,start:AgencyStart,recipients:()=>Actor[],model:ModelSource,deadline:string|undefined){
  const m=model()
  if(!m||m.profile!==start.profile)fail(409,'模型服务配置不可用或已变更，请重新查看并确认。')
  const preferences=start.presentationPin?await presentationReader(c,s):undefined
  const source=await duty(c,start.job)
  if(!source)fail(404)
  const requestHash=hash(start)
  const spent=await c.query('INSERT INTO agency_spent(tenant,scope,id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
    [s.tenant,current(s),start.id])
  if(!spent.rowCount){
    const match=await c.query(`SELECT 1 FROM agency_live
      WHERE id=$1 AND owner_rev=$2 AND device IS NOT DISTINCT FROM $3::uuid AND doc->>'requestHash'=$4`,
      [start.id,s.rev,s.device,requestHash])
    if(match.rowCount)return
    fail(409,'先前委托已结束或内容有变化，请勿复用旧操作号。')
  }
  const now=Date.now()
  const due=Date.parse(start.dueAt)
  if(!(due>now&&due<=now+30*day))fail(422,'截止须在未来 30 天内。')
  if(source.body.rev!==start.revision)fail(409,'职责已更新，请查看新内容后再确认。')
  const data=await evidence(c,s,source,deadline)
  if(!data)fail(409,'请先完成普通本机资料或工作文件的本轮核对，确认授权和版本有效。')
  if(start.updates&&!(source.body.workFile&&source.body.onFileChange))fail(422,'仅已开启文件变更复查的职责可跟进后续版本。')
  if(start.recipient&&!recipients().includes(start.recipient))fail(422,'请选择当前工作区可接收核查的其他岗位。')
  if(start.presentationPin){
    if(start.recipient||skipRecall(start.goal))fail(422,'本次不使用个人偏好。请取消勾选后再委托。')
    if(preferences?.()?.pin!==start.presentationPin)fail(409,'表达偏好已有变化，请重新查看并确认。')
  }
  const view:AgencyLiveItem={id:start.id,job:start.job,title:source.body.goal,rev:1,status:'queued',updated:iso(now),
    goal:start.goal,profile:m.profile,dueAt:iso(due),recipient:start.recipient,updates:start.updates,
    measure:start.measure,operations:[],actionCount:0,callCount:0,
    ...(start.presentationPin&&{presentationPin:start.presentationPin})}
  const doc:Stored={requestHash,view,version:data.version,binding:authorityBinding(s,view,data.version,1),epoch:1,eventId:randomUUID(),
    ...(m.runtime&&{runtime:structuredClone(m.runtime)}),
    wakeCalls:0,wakeActions:0,failures:0,lastWindow:false}
  const accepted=await c.query(`INSERT INTO agency_live(id,job,tenant,scope,device,owner_rev,doc,ready_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,clock_timestamp()) ON CONFLICT DO NOTHING`,
    [start.id,start.job,s.tenant,current(s),s.device,s.rev,doc])
  if(!accepted.rowCount)fail(409,'已有相同委托或本职责已有助理任务。请先核对。')
}

export async function command(pool:Pool,s:Context,raw:unknown,model:ModelSource){
  const parsed=schema.safeParse(raw)
  if(!parsed.success)fail(422,'请检查委托内容、版本和授权。请勿输入凭据。')
  const cmd:AgencyLiveCommand=parsed.data
  return withRoster(pool,s,async(c,recipients,deadline)=>{
    if(cmd.op==='start')return enroll(c,s,cmd,recipients,model,deadline)
    const locked=await lock(c,s,cmd.id)
    if(!locked)fail(404)
    const {row,source}=locked
    const d=row.doc,v=d.view
    if(cmd.op!=='cancel'&&cmd.op!=='stopMeasure'&&!bound(s,d))fail(409,'本次委托的授权已失效，请清除后重新委托。')
    if(cmd.op==='activity'){
      if(!v.measure)fail(403,'本次未允许记录活动区间。')
      await c.query(`DELETE FROM agency_attention WHERE task=$1 AND ended_at<clock_timestamp()-interval '24 hours'`,[cmd.id])
      await c.query(`INSERT INTO agency_attention(tenant,scope,task,record,kind,duration_ms)
        VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,[s.tenant,current(s),cmd.id,cmd.record,cmd.kind,cmd.durationMs])
      return
    }
    // A cancellation or privacy opt-out is scoped to this exact immutable
    // task id. Do not make someone chase a moving worker revision to stop it.
    if(cmd.op==='cancel'){
      await c.query('DELETE FROM agency_live WHERE id=$1',[cmd.id])
      return
    }
    if(cmd.op==='stopMeasure'){
      await c.query('DELETE FROM agency_attention WHERE task=$1',[cmd.id])
      await c.query(`UPDATE agency_live SET doc=jsonb_set(doc,'{view,measure}','false'::jsonb) WHERE id=$1`,[cmd.id])
      return
    }
    if(cmd.op==='clearRule'){
      if(v.rev!==cmd.rev||!v.rule||closed(v))fail(409,'本次委托或核对口径已变化，请先核对。')
      // Removing a requirement must remain possible during a file check.
      // The normal worker guards decide whether any new request may run.
      await dropPreview(c,d)
      delete v.rule
      restartReview(s,d,d.version)
      v.note='已撤回跨版口径和由此生成的待办，按原委托重新核对。'
      await save(c,d,iso())
      return
    }
    if(v.rev!==cmd.rev||v.status!=='decision'||v.card?.status!=='pending')fail(409,'待决定事项已更新，请查看最新状态。')
    if(Date.parse(reviewAt(d))<=Date.now())fail(409,'本次决定已到期，请查看最新核对结果。')
    if(model()?.profile!==v.profile)fail(409,'模型配置发生变更，已停止本次操作。')
    const data=await evidence(c,s,source,deadline,false)
    if(!data||d.version!==data.version)fail(409,'原资料已变化或失去授权，旧操作已失效。')
    if(cmd.op==='dismiss'){
      d.declined=true
      receipt(d,{state:'private',notice:'本人决定不继续提问或跨岗发送。请交付已有依据和缺口。'})
    }else if(cmd.op==='reply'){
      if(v.question!=='ask')fail(409,'此处需要核对跨岗预览，不能用回复代替审批。')
      const previous=v.rule
      if(cmd.rule){
        if(!v.updates||!source.body.workFile||!source.body.onFileChange)
          fail(422,'只有已同意跟进文件后续版本的委托能沿用口径。')
        if(cmd.rule.mode==='replace')v.rule={text:cmd.rule.text,confirmedAt:iso()}
        else{
          if(!previous)fail(409,'没有可清除的跨版口径。')
          delete v.rule
        }
      }
      if(previous&&cmd.rule){
        restartReview(s,d,d.version,cmd.answer)
        v.note='旧口径已停用，按本次答复重新核对当前资料。'
      }else receipt(d,{state:'private',answer:cmd.answer,notice:'本人仅对本版补充的信息，不构成资料依据或额外权限。'})
    }else{
      if(v.question!=='handoff'||!v.recipient||v.recipient==='guest'||v.recipient==='status'||v.handoff)fail(409,'没有待核查的跨岗提议。')
      if(!recipients().includes(v.recipient))fail(409,'接收岗位当前不可用，未发送。')
      if(cmd.op==='preview'){
        await dropPreview(c,d)
        const preview=await agencyQuestion(c,s,v.id,recipients,{op:'preview',job:v.job,revision:source.body.rev,
          recipient:v.recipient,question:v.card.detail,excerpt:'',hours:24})
        if(!preview)fail(409,'暂时无法生成预览。')
        d.previewRev=source.body.rev
        v.preview={id:preview.id,question:preview.question,recipient:preview.recipient,
          expires:iso(Date.parse(String(preview.expires))),validUntil:iso(Math.min(Date.parse(String(preview.updated))+600_000,Date.parse(reviewAt(d))))}
        await save(c,d,reviewAt(d))
        return
      }
      if(cmd.op!=='send'||!v.preview||cmd.preview!==v.preview.id||d.previewRev!==source.body.rev||
        v.preview.recipient!==v.recipient||v.preview.question!==v.card.detail||
        Date.parse(v.preview.validUntil)<=Date.now())fail(409,'预览已失效或内容不匹配，请重新核对。')
      await agencyQuestion(c,s,v.id,recipients,{op:'send',id:cmd.preview,rev:1,confirmed:true})
      if(Date.parse(v.preview.validUntil)<=Date.now())fail(409,'本次预览已到期，未发送。')
      v.handoff={id:v.preview.id,recipient:v.recipient,status:'pending'}
      v.status='waiting'
      v.note='本人已确认发送。等待核查结果，只跟踪状态，不向模型传送同事的回复正文。'
      v.operations.push({op:'send',at:iso(),result:'本人确认，已提交跨岗核查'})
    }
    await dropPreview(c,d)
    closeCard(d)
    resetWake(d)
    await save(c,d,v.status==='waiting'?reviewAt(d):iso())
  })
}

export async function board(pool:Pool,s:Context,model:ModelSource):Promise<AgencyBoard>{
  return withRoster(pool,s,async(c,recipients,deadline)=>{
    const m=model()
    const preferences=await presentationReader(c,s)
    const {rows}=await c.query<{id:string;job:string;view:AgencyLiveItem;version:string;binding:string;epoch:number;
      state_mismatch:boolean;preview_rev:string|null;running:boolean}>(`
      SELECT id,job,doc->'view' AS view,doc->>'version' AS version,doc->>'previewRev' AS preview_rev,
      doc->>'binding' AS binding,(doc->>'epoch')::int AS epoch,
      doc ? 'state' AND doc#>>'{state,binding}' IS DISTINCT FROM doc->>'binding' AS state_mismatch,
      lease IS NOT NULL AND lease_until>clock_timestamp() AS running
      FROM agency_live WHERE owner_rev=$1 AND device IS NOT DISTINCT FROM $2::uuid
      ORDER BY doc#>>'{view,dueAt}',id`,[s.rev,s.device])
    const tasks:AgencyLiveItem[]=[]
    for(const item of rows){
      const v=item.view
      if(v.id!==item.id||v.job!==item.job)continue
      const source=await duty(c,v.job)
      if(!source||source.body.status==='paused'||source.body.status==='revoked')continue
      if(item.state_mismatch||!bound(s,item)){
        tasks.push({id:item.id,job:item.job,title:source.body.goal,goal:'本次委托的授权已变化',status:'blocked',
          note:'旧记录已隐藏。请清除后重新委托。',rev:v.rev,updated:v.updated,dueAt:v.dueAt,profile:'',
          updates:false,measure:false,actionCount:0,callCount:0,operations:[]})
        continue
      }
      const currentData=await evidence(c,s,source,deadline,false)
      const stale=!currentData||currentData.version!==item.version
      const changed=!closed(v)&&m?.profile!==v.profile
      const overdue=!closed(v)&&Date.now()>=Date.parse(v.dueAt)
      const timedOut=v.card?.status==='pending'&&v.card.decideBy&&Date.now()>=Date.parse(v.card.decideBy)
      if(stale||changed||overdue||timedOut){
        const terminal=closed(v)
        delete v.preview
        delete v.card
        delete v.basis
        delete v.question
        delete v.delivered
        v.status=overdue?'expired':terminal||changed||stale&&currentData&&!v.updates?'blocked':'waiting'
        v.note=overdue?'已到截止，未取得可交付的结果。':terminal?'原资料版本不可用，历史结果已隐藏。':changed?'配置已变化，需重新委托。':
          timedOut?'决定已到期，等待最后核对。':stale&&currentData&&!v.updates?'授权仅限原版本，请重新委托。':'原资料更新中，旧结果和操作已停用。'
      }else if(item.running)v.status='running'
      if(closed(v)||!v.updates)delete v.rule
      if(v.preview&&(Date.now()>=Date.parse(v.preview.validUntil)||Number(item.preview_rev)!==source.body.rev||
          !recipients().includes(v.preview.recipient)))delete v.preview
      if(v.card?.status==='withdrawn')delete v.card
      if(v.handoff){
        const status=await handoffStatus(c,{view:v})
        if(status)v.handoff.status=status
      }
      tasks.push(v)
    }
    const order=new Map(rankCards(tasks.flatMap(v=>v.card?[v.card]:[])).map((v,i)=>[v.id,i]))
    const rank=(v:AgencyLiveItem)=>v.card&&order.has(v.card.id)?order.get(v.card.id)!:order.size
    tasks.sort((a,b)=>rank(a)-rank(b))
    return {model:m?{title:m.title,profile:m.profile}:undefined,recipients:recipients(),tasks,presentation:preferences(),
      attention:await dailyAttention(c,s)}
  })
}
