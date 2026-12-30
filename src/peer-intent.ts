import {hasMeetingAccess} from '../shared/meeting-links.ts'

export type PeerKind='ask'|'task'
export type PeerIntent={target:string;body:string;kind:PeerKind}
export const peerKind=(question:string):PeerKind=>question.startsWith('【委托】')?'task':'ask'
export const peerText=(body:string,kind:PeerKind)=>kind==='task'?'【委托】'+body.trim().replace(/^【委托】/,'').trim():body.trim()

// Only a direct addressee at the beginning can open a preview. A name
// appearing later in a task or a quoted instruction is never a recipient.
export function peerIntent(value:string):PeerIntent|undefined{
  const text=value.trim()
  if(!text||text.length>2000||hasMeetingAccess(text))return
  const address=text.replace(/^(?:请你|请|麻烦你|麻烦)?\s*(?:替我|帮我|帮忙)?\s*/,'')
  const action=address.match(/^(?:问一下|问下|问问|问(?!题|答|候|卷)|询问|委托|交给|让|联系|请|向(?=\s*[@＠]))\s*/)?.[0]
  const rest=address.slice(action?.length??0)
  const explicit=rest.startsWith('@')||rest.startsWith('＠')
  if(!action&&!explicit||text.startsWith('请问')&&!explicit)return
  const person=rest.match(/^[@＠]?([a-zA-Z][\w-]{1,31}(?![\w-])|[\p{Script=Han}]{2,5})(?=\s|[，,:：]|[\p{Script=Han}])/u)
  if(!person)return
  const target=person[1]
  if(!explicit&&/^(?:[我你他她它]|大家|用户|电脑|系统|模型|浏览器|程序|管家|网页|页面|工具|代码|自己|ai$|codex$|chatgpt$)/i.test(target))return
  const tail=rest.slice(person[0].length)
  // Without a Latin code or an explicit mention, require a separator.
  if(!explicit&&!/^[a-z]/i.test(target)&&!/^\s*[，,:：]/.test(tail))return
  const body=tail.replace(/^\s*(?:的管家)?\s*[，,:：]?\s*/,'')
  if(!body)return
  // An address alone is a question, just like the default in private chat.
  const kind=/^(?:委托|交给|让)/.test(action??'')?'task':peerKind(body)
  return {target,body,kind}
}

export const peerRecipient=(intent:PeerIntent,names:string[])=>names.find(n=>n===intent.target.toLowerCase())??''
