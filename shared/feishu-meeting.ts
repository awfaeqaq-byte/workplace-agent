export type FeishuJoin={
  meetingNo:string
  mode:'bot'|'follow'
  app?:{appId:string;appSecret:string}
  password?:string
  userAccessToken?:string
}
export type FeishuState={
  mode:FeishuJoin['mode']
  state:'connecting'|'joined'|'following'|'ended'|'failed'
  detail?:string
  checkRoster?:true
  skipped:number
}
export type FeishuSetup={available:boolean;configured:boolean}

// Extract only a meeting number. Never fetch pasted URLs or forward their query string.
export function feishuNumber(input:string){
  const text=input.trim()
  if(/^\d{3}[ -]?\d{3}[ -]?\d{3}$/.test(text))return text.replace(/[ -]/g,'')
  try{
    const u=new URL(text)
    if(u.protocol!=='https:'||u.port||u.username||u.password||
      !(u.hostname==='feishu.cn'||u.hostname.endsWith('.feishu.cn')))return ''
    return /^\/(?:j|vc\/(?:join|meeting)|meeting)\/(\d{9})\/?$/.exec(u.pathname)?.[1]??''
  }catch{return ''}
}
