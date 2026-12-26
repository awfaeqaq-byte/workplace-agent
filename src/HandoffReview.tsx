import {CirclePause,Clock3,FileCheck2,LockKeyhole,RefreshCw,TriangleAlert} from 'lucide-react'
import {replyChecks,type ReplyReview} from '../shared/handoff.ts'
import './handoff.css'

const waiting={
  pending:['待本岗复核','管家会核对原职责的材料，原定复查照常进行。',Clock3],
  checking:['正在复核','管家正在核对原职责的资料。',RefreshCw],
  paused:['原职责已暂停','恢复后，若答复仍有效，管家会继续复核。',CirclePause],
  stale:['资料范围已变化','这份答复不再用于复核。请根据最新资料重新发起核查。',LockKeyhole],
  blocked:['复核已停止','参与岗位的授权已失效。请确认双方权限后重新发起核查。',LockKeyhole],
  mismatch:['单据编号不一致','答复和原资料中的编号不同。已暂停采用这份意见，请先核对是否为同一笔业务。',TriangleAlert],
  failed:['本次复核未完成','下次调查成功后，若答复仍有效，管家会再核对一次。',TriangleAlert]
} as const
const reviewed={
  local:'已重新核对本岗资料',
  snapshot:'已核对最近一次调查记录',
  merged:'已随本轮调查复核'
} as const

// This is private guidance for the sender. It lives with the revocable
// ticket, including when viewed from the original investigation.
export function HandoffReview({review}:{review?:ReplyReview}){
  if(!review)return <p className="live-fine">这份答复没有自动复核记录。请对照原职责和最新资料人工确认。</p>
  const [title,text,Icon]=review.state==='done'
    ?[reviewed[review.mode],replyChecks[review.check],FileCheck2] as const
    :waiting[review.state]
  return <div className={'ho-review '+review.state} role="status" aria-atomic="true">
    <Icon size={17} aria-hidden="true"/>
    <div>
      <div className="ho-review-title">
        <strong>{title}</strong>
        {'at' in review&&<time dateTime={review.at}>{new Date(review.at).toLocaleString('zh-CN',{
          month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false
        })}</time>}
      </div>
      <p>{text}</p>
      <small>仅本岗可见。{review.state==='done'&&<>
        {review.mode==='snapshot'?'本次未联网更新资料。':''}未代为审批或提交。资料更新后请重新核查。
      </>}</small>
    </div>
  </div>
}
