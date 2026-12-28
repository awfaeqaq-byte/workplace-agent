// Adapted from OpenClaw src/routing/session-key.ts at 98f64c19, MIT, see LICENSE.
// Only the isolated per-account-channel-peer branch is available here. There
// is no implicit main session, channel fallback or cross-account aliasing.
function segment(s:string){
  if(!/^[a-z0-9_-]{1,128}$/i.test(s))throw Error('没有明确的会话边界。')
  return s.toLowerCase()
}
export function buildAgentPeerSessionKey(p:{agentId:string;channel:string;accountId:string;peerId:string}){
  return ['agent',segment(p.agentId),segment(p.channel),segment(p.accountId),'direct',segment(p.peerId)].join(':')
}
export function resolveThreadSessionKeys(baseSessionKey:string,threadId:string){
  return {sessionKey:baseSessionKey+':thread:'+segment(threadId),parentSessionKey:baseSessionKey}
}
