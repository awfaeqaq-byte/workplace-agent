import type {LiveJob} from '../shared/live.ts'
import {recoveryLabel} from '../shared/recovery-label.ts'

export function RecoveryNotice({job}:{job:Pick<LiveJob,'reviewAt'|'status'|'reviewRecovery'>}){
  const text=recoveryLabel(job)
  const r=job.reviewRecovery
  if(!text||!r)return null
  const at=r.state==='recovered'?r.recoveredAt:r.retryAt
  return <p className="live-remind-at" role="status">{text}
    {at&&<> · {r.state==='recovered'?'取得记录于':'下次补查'} <time dateTime={at}>{new Date(at).toLocaleString('zh-CN',{hour12:false})}</time></>}
  </p>
}
