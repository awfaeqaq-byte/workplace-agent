// The catalog is identical for all utterances. An opaque proposal names
// the one checked first call. Neither the URL nor a command comes from the UI.
export const agentActions=['none','open','read','click','search','scroll','back','inspect','next','previous','screenshot','finish','ask','files','terminal','watch','studio'] as const
export type AgentAction=typeof agentActions[number]
export type AgentRequest={op:'agent';proposal:string;view?:string}
export type AgentChoice=(AgentRequest&{action:AgentAction})|{op:'files'|'plan'|'studio'}|{op:'watch';suggestedUrl?:string}|{op:'ask';reply:string}

// Only a canonical, parameter-free page may accompany a local watch receipt.
// The runtime separately verifies its origin, live document and public address.
export function isWatchSuggestion(value:unknown):value is string{
  if(typeof value!=='string'||value.length>2000||!URL.canParse(value))return false
  const url=new URL(value)
  if(!['http:','https:'].includes(url.protocol)||url.port||value!==url.origin+url.pathname||
    !url.hostname.includes('.')||/(?:^|\.)(?:local|localdomain|localhost|lan|internal|test|corp|intranet|private|\d+)$/.test(url.hostname))return false
  let path
  try{path=decodeURIComponent(url.pathname)}catch{return false}
  if(!/^[\p{L}\p{N}./_~-]+$/u.test(path)||/[\da-z]{32,}|[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}/i.test(path))return false
  return !/(?:^|[./_-])(?:accounts?|auth|oauth2?|sso|log-?in|sign-?in|private|settings|users?|profile|me|inbox|checkout|password|session|token|invite|reset|callback|verify|ticket|secret|api[-_]?key)(?:[./_-]|$)/i.test(url.hostname+path)
}


export const agentGoalLimit=2000
export function validAgentGoal(goal:string){
  return !!goal.trim()&&goal.length<=agentGoalLimit&&goal.isWellFormed()&&
    !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(goal.replace(/[\n\r\t]/g,''))
}
