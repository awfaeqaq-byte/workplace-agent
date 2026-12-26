import {containsSecretLike} from '../upstream/orca/support.ts'
import {hasMeetingAccess} from '../../shared/meeting-links.ts'

export function sensitive(text:string){
  return containsSecretLike(text)||hasMeetingAccess(text)||/(?:密码|口令|令牌|密钥|password|api[_ -]?key|token)\s*[:：=]\s*\S/i.test(text)||
    // oxlint-disable-next-line no-control-regex -- Reject or strip control bytes at the input boundary.
    /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/u.test(text)
}

// A chunk boundary may cut through a bearer value, a credentialed URL, or
// a high surrogate. Release complete words only after checking the prefix.
export function safeEnd(text:string,final:boolean){
  if(sensitive(text))throw Error('本轮输出含受限内容，请重新生成。')
  if(final)return text.length
  let end=text.length
  while(end&&/[a-z0-9%._~+/@:=-]/i.test(text[end-1]))end--
  if(end&&/[\ud800-\udbff]/.test(text[end-1]))end--
  return end
}
