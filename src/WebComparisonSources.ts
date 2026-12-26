import type {Ref,Thread,Turn} from '../shared/chat.ts'
import {sensitive} from '../server/chat/content.ts'
import {linkCarriesCredential} from '../server/upstream/orca/support.ts'
import {comparisonSheet} from './web-comparison-sheet.ts'

type Address={url:string;reason?:never}|{reason:string;url?:never}
const blockedPage=/登录|会员(?:专享|可见)|仅限内部|权限不足|没有权限|(?:安全|身份|人机|完成)验证|验证身份|身份认证|访问受限|无权访问/
const restricted=/access denied|authentication required|restricted access|verify (?:your|that)|security verification|\b(?:sign|log)[ -]?in\b|members only|subscribe to (?:read|continue|access)/i
const privateLabel=/^(?:local|localdomain|localhost|internal|invalid|onion|alt|home|corp|arpa|lan|private|test|intranet|example)$/i
const account=/(?:^|[./_-])(?:log-?(?:in|out)|sign-?(?:in|out|up)|sso|oauth2?|auth(?:orize|orization|entication)?|accounts?|users?|profile|settings|private|admin|dashboard|(?:access)?token|api[_-]?key|password|bearer|secret|session|verify|invite|share|reset)(?=[./_-]|$)/i
const action=/(?:^|[./_-])(?:track|delete|unsubscribe|checkout|purchase|sendmail|orders?|payment|transfer|confirmorder)(?=[./_-]|$)/i
const opaque=/[a-z\d]{24}|[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}/i
const unsupported=/\.(?:pdf|zip|exe|bin|dmg|msi|apk|docx?|xlsx?|jpe?g|png|gif|mp[34]|mov|webm)$/i
const unclear={reason:'无法确认是完整的公开原文网址。'}

// This never cleans a URL or looks it up. Only an exact line of a verified
// reference may be offered. Live checks DNS and redirects after approval.
export function comparisonAddress(ref:Ref):Address{
  const newline=ref.quote.indexOf('\n')
  if(newline<1||newline>2000||!ref.title.trim()||!ref.quote.slice(newline+1).trim())return unclear
  const raw=ref.quote.slice(0,newline)
  const contents=(ref.title+'\n'+ref.quote.slice(newline+1)).normalize('NFKC')
  if(blockedPage.test(contents)||restricted.test(contents))
    return {reason:'原文可能需要登录或验证。'}
  if(/[?#]/.test(raw))return {reason:'网址含参数或锚点，不能原样带入。'}
  if(!raw.startsWith('https://'))return {reason:'仅支持完整的 HTTPS 原文网址。'}
  if(!URL.canParse(raw)||linkCarriesCredential(raw)||sensitive(raw))return unclear
  const {href,hostname,pathname,port}=new URL(raw)
  const labels=hostname.split('.'),suffix=labels.at(-1)??''
  if(raw!==href||port||hostname.length>253||labels.length<2||!/^[a-z]{2,24}$/.test(suffix)||
    privateLabel.test(suffix)||labels.some(s=>s.startsWith('xn--')||!/^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/.test(s))||
    account.test(hostname+pathname)||action.test(pathname)||!/^\/[a-z\d./_-]*$/i.test(pathname)||
    /\/\/|\.\./.test(pathname)||opaque.test(hostname+pathname))return unclear
  if(unsupported.test(pathname))return {reason:'请选择网页原文。'}
  if(hostname==='www.bilibili.com'&&pathname.startsWith('/video/')&&!/^\/video\/(?:BV[a-z\d]{10}|av[1-9]\d{0,11})\/?$/i.test(pathname))return unclear
  return {url:raw}
}

// A new read of the authorized local thread must still contain the exact
// receipt shown to the user, including the raw URLs omitted from sheet IDs.
export function sameComparison(a:Turn,b:Turn){
  if(!a.key||a.key!==b.key||a.workspace!==b.workspace||a.created!==b.created||a.model!==b.model||
    a.kind!==b.kind||a.desk!==b.desk||a.refs.length!==2||b.refs.length!==2)return false
  // A just-streamed turn and its JSONB record can order fields differently.
  const x=a.steps.at(-1)?.web,y=b.steps.at(-1)?.web
  if(!x||!y||x.marker!==y.marker||x.epoch!==y.epoch||x.state!==y.state||x.scope!==y.scope||
    x.canCompare!==y.canCompare||x.selected!==y.selected||x.comparison?.length!==2||y.comparison?.length!==2)return false
  return a.refs.every((ref,i)=>{
    const other=b.refs[i],left=x.comparison?.[i],right=y.comparison?.[i]
    return !!left&&!!right&&left.rank===right.rank&&left.kind===right.kind&&left.readAt===right.readAt&&
      ref.id===other.id&&ref.title===other.title&&ref.quote===other.quote
  })
}
export async function comparisonDraft(shown:Thread,current:Thread,turn:Turn,selected:readonly string[]){
  if(shown.expired||current.expired||shown.id!==current.id||shown.rev!==current.rev||!shown.turns.includes(turn)||
    !selected.length||selected.length>2||new Set(selected).size!==selected.length)return
  const receipt=current.turns.find(t=>sameComparison(t,turn))
  if(!receipt||!await comparisonSheet(receipt))return
  const urls=receipt.refs.flatMap(ref=>{
    const {url}=comparisonAddress(ref)
    return url&&selected.includes(url)?[url]:[]
  })
  if(urls.length!==selected.length)return
  return {goal:'',urls,minutes:0,cadenceNote:'已带入所选原网址。请填写跟进目标，核对公开范围并选择复查周期。'}
}
