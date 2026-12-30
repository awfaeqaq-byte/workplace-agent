export type MeetingMethod='room'|'tab'|'file'|'mic'|'mac'
export type MeetingIntent={mode:'listen'|'minutes';url?:string;platform?:string;preferred?:MeetingMethod}

const links:Record<string,[string,RegExp]>={
  'meeting.tencent.com':['腾讯会议',/^\/(?:dm|d|s|p|join|webinar|meeting|user-center\/join|v2\/join)(?:[/?]|$)/i],
  'voovmeeting.com':['VooV',/^\/(?:dm|d|p|join|meeting|webinar)\//i],
  'meet.google.com':['Google Meet',/^\/(?:[a-z]{3}-[a-z]{4}-[a-z]{3}|lookup\/[\w-]+|_meet\/[\w-]+)/i],
  'teams.microsoft.com':['Teams',/^\/(?:l\/meetup-join|meet|v2\/\?meetingjoin)\b/i],
  'teams.live.com':['Teams',/^\/(?:l\/meetup-join|meet)\b/i],
  'zoom.us':['Zoom',/^\/(?:j|my|wc|s|w|join|meetings)\b/i],
  'zoom.com':['Zoom',/^\/(?:j|my|wc|s|w|join|meetings)\b/i],
  'meet.jit.si':['Jitsi',/^\/[^/?#]+/],
  'feishu.cn':['飞书',/^\/(?:j\/\d{9}|vc\/(?:meeting|join)|share\/(?:base\/)?(?:meeting|vc)|meeting)\b/i],
  'larksuite.com':['Lark',/^\/(?:vc\/(?:meeting|join)|share\/(?:base\/)?(?:meeting|vc)|meeting)\b/i],
  'webex.com':['Webex',/^\/(?:meet\/|join\/|(?:[\w-]+\/)?j\.php|wbx\/|webappng\/sites\/)/i],
  'dingtalk.com':['钉钉',/^\/(?:meeting|conference|action\/join_video_conference)\b/i]
}
const urls=/https?:\/\/[^\s，。；、）》】<>"'\\]+/gi
export function meetingLink(value:string){
  try{
    const u=new URL(value)
    if(u.protocol!=='https:'||u.port||u.username||u.password||u.href.length>2048)return
    const host=Object.keys(links).find(h=>u.hostname===h||u.hostname.endsWith('.'+h))
    if(host&&links[host][1].test(u.pathname+u.search))return {url:u.href,platform:links[host][0]}
  }catch{/* A pasted string need not be a valid URL. */}
}
function findLinks(text:string){
  return (text.match(urls)??[]).flatMap(value=>{
    const link=meetingLink(value.replace(/[.,);]+$/,''))
    return link?[link]:[]
  })
}
const number=/(?:会议(?:室)?(?:号|ID|编号|代码)|入会码|参会码|meeting[ _-]?(?:id|code))\s*(?:为|是|[:=：])?\s*[A-Z\d][A-Z\d -]{3,}/i
const code=/(?:(?:入会|会议|参会|访问)?(?:口令|密码|验证码|通行码)\s*(?:为|是|[:=：])?\s*|\b(?:passcode|password)\b[\s:=]+)[\w!@$%^*.-]{2,}/i
const query=/(?:[?&#;]|%3[fF]|%26)(?:pwd|passcode|passw(?:or)?d|password|token|authkey|join_key|meetingpasscode)(?:=|%3[dD])[^&\s]+/i
const invite=/(?:会议|入会|参会|开会|腾讯会议|飞书会议|meeting|join|zoom|teams|meetup-join)/i

function admission(text:string){
  return number.test(text)||code.test(text)||query.test(text)||
    /(?:wemeet|zoommtg|msteams|lark|dingtalk):\/\//i.test(text)||
    /https?:\/\//i.test(text)&&(findLinks(text).length>0||
      /(?:入会链接|会议链接|会议地址|邀请你参加|加入会议|join meeting|meeting link)\s*(?:是|为|[:=])?\s*https?:/i.test(text))||
    invite.test(text)&&/(?:会议|入会|参会)(?:口令|密码|验证码|通行码)\s*(?:为|是|[:=])\s*\S/.test(text)
}

// Decode defensively only for rejection. Never follow a nested redirect
// or rewrite the URL selected for the local launch button.
export function hasMeetingAccess(input:string){
  let value=input.normalize('NFKC')
  for(let pass=0;pass<=2;pass++){
    const text=value.replace(/http:\/\//gi,'https://').replace(/([=&?#])(?=https:\/\/)/gi,'$1 ')
      .replace(/(^|[^a-z0-9./-])((?:[a-z0-9-]+\.){1,6}(?:com|cn|si|us)\/)/gi,'$1https://$2')
    if(admission(text))return true
    if(pass===2||!value.includes('%'))break
    const decoded=value.replace(/(?:%[a-f0-9]{2})+/gi,chunk=>{
      try{return decodeURIComponent(chunk)}catch{return chunk}
    })
    if(decoded===value)break
    value=decoded
  }
  return false
}

export function meetingIntent(input:string):MeetingIntent|null{
  const text=input.trim(),all=findLinks(text)
  const body=text.replace(urls,'').trim()
  const prompt=body.split(/\n|[：:]/)[0]
  if(/不要|取消|停止|先别|别(?:去|帮|开会|整理|入会|参加|加入|转写)|禁止|不想|不用|不需要|无需/.test(prompt)||all.length>1)return null
  if(all.length)return {mode:'listen',...all[0]}
  if(/(?:什么|怎么|如何|能不能|可以吗|哪些|哪种|介绍|推荐|搜|查一下|对比|为什么|模板|开源项目)/.test(prompt))return null
  if(/(?:参加|加入|进入|接入|听|代我开|打开|跟随).{0,12}飞书会议|^飞书会议$/.test(prompt))return {mode:'listen',platform:'飞书'}
  if(/(?:录音|音频).{0,10}(?:转写|转成|整理|纪要|总结)|(?:整理|导入|总结|转写|上传|提取).{0,12}(?:录音|音频)/.test(prompt)){
    if(/[：:\n]\s*\S/.test(body))return {mode:'minutes'}
    return {mode:'listen',preferred:'file'}
  }
  if(/(?:现场|麦克风).{0,8}(?:听会|会议|开会|参会)/.test(prompt))return {mode:'listen',preferred:'mic'}
  if(/(?:Mac\s*应用|会议客户端|应用声音).{0,12}(?:听会|会议|入会|参会)/i.test(prompt))return {mode:'listen',preferred:'mac'}
  if(/共享(?:会议|网页|标签页)(?:声音|音频)|网页听会/.test(prompt))return {mode:'listen',preferred:'tab'}
  if(/(?:参加|加入|进入|接入|打开|跟随|旁听|听一下|听这|听下).{0,12}腾讯会议|^腾讯会议$|腾讯会议.{0,8}(?:听会|参会|入会)/.test(prompt))return {mode:'listen',platform:'腾讯会议'}
  if(/^(?:麻烦|请|帮我|给我|我们|现在|一起|来|让我们)*(?:开(?:个|一场|一个)?会|会议管家|打开会议管家)[吧啊呀啦！!。]*$/.test(prompt))return {mode:'listen'}
  if(/(?:参加|加入|拉进|拉入|进入|出席|打开|接入|旁听|跟听|听一下|听这|听下|听一听|开个|开启|发起|开一场).{0,18}(?:会议|个会|场会|这次会|本次会|这个会|早会|周会|晨会|例会|飞书会议|钉钉会议|zoom|meet|teams)|(?:入会|开会了|开始开会|开始听会|听会|代我开会|拉你进会|请你参会|管家参会|帮我参会)/i.test(prompt))return {mode:'listen'}
  if(/^(?:会议纪要|会议总结|会后总结|会议转写)|(?:总结|生成|整理|导入|分析|撰写|出一份|写|提取|记录|转写).{0,20}(?:会议|这次会|本次会|例会|周会|会后|会上的|录音|纪要)|(?:会议|例会|周会|本次会).{0,8}(?:总结|转成纪要|提取待办|整理待办)/.test(prompt))return {mode:'minutes'}
  if(/(?:记录|开始|听个).{0,8}(?:会议|例会|周会|个会)/.test(prompt))return {mode:'listen'}
  return null
}
