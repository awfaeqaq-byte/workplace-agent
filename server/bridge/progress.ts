import type {ActionView} from '../../shared/bridge.ts'
import type {Client,Context} from '../store.ts'
import type {Connector} from './connector.ts'
import {authorized,outboxWindow} from './outbox.ts'

type Action=Pick<ActionView,'id'|'status'|'kind'>&{
  updated:Date;expires:Date;shown:boolean;available:boolean;paused:boolean
  checking:boolean;scheduled:Date|null
}

type Progress={
  state:'review'|'waiting'|'running'|'done'|'stopped'|'failed'
  detail:string
  nextAt?:number
  expiresAt?:number
}

// Use the same decision for a receipt on the task list, the daily board
// and the owner's notices. A vendor accepting a request does not guarantee
// that the original device can still check it in the background.
export function receiptStatus(r:Action,now:number):Progress{
  switch(r.status){
    case 'confirmed':return {state:'done',detail:'提交回执已核实，业务结果需另行确认'}
    case 'rejected':return {state:'failed',detail:'企业系统拒绝了这次提交'}
    case 'cancelled':return {state:'stopped',detail:'预览已作废'}
    case 'preview':
      if(r.expires.getTime()<=now)return {state:'stopped',detail:'预览已过期，未提交'}
      return {state:'review',expiresAt:r.expires.getTime(),
        detail:r.available?'请核对预览与当前授权':'原服务当前不可用，请核对预览'}
    case 'sending':
      return r.available?{state:'running',detail:'正在提交，请勿重复操作'}:{state:'review',detail:'提交回执未明，请先核对企业连接'}
    case 'pending':case 'unknown':{
      const note=r.status==='pending'?'已受理':'回执未明'
      if(!r.available)return {state:'review',detail:note+'，请先核对企业连接和授权'}
      if(r.paused)return {state:'review',detail:note+'，原职责已暂停，恢复后可按原号核对'}
      if(r.checking)return {state:'running',detail:note+'，正在按原号核对'}
      if(!r.scheduled)return {state:'review',detail:note+'，后台核对已停止，请按原号查询'}
      return {state:r.status==='pending'?'waiting':'review',detail:note+'，已安排按原号核对',nextAt:r.scheduled.getTime()}
    }
  }
}

// This projection is scoped by the caller's role. A task list can show the
// next planned read but never returns a token, message, endpoint or receipt.
// A missing schedule is important after a device change or backup restore.
export function receiptProgress(service?:Connector){
  return async (c:Client,s:Context)=>{
    const current=service&&authorized(service,s)?service:undefined
    const {rows}=await c.query<Action>(`
      WITH visible AS (SELECT id,status,kind,updated,expires,job,${outboxWindow} AS shown,
          (endpoint=$1 AND kind=ANY($2::text[])) AS available,
          COALESCE(claimed_by=$3 AND next_at>statement_timestamp(),false) AS checking,
          CASE WHEN check_rev IS NOT NULL THEN next_at END AS scheduled
        FROM bridge_out WHERE message<>''),
      windowed AS (SELECT * FROM visible WHERE shown
        UNION ALL (SELECT * FROM visible WHERE NOT shown LIMIT 1))
      SELECT w.*,COALESCE(j.body->>'status'='paused',false) AS paused
      FROM windowed w LEFT JOIN live_jobs j ON j.id=w.job`,[current?.endpoint??'',current?.kinds??[],current?.worker])
    return rows
  }
}
export type ReceiptProgress=ReturnType<typeof receiptProgress>
