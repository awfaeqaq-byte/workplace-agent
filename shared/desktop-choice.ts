// The catalog is identical for all utterances. An opaque proposal names
// the one checked first call. Neither the URL nor a command comes from the UI.
export const agentActions=['none','open','read','click','search','scroll','back','inspect','next','previous','screenshot','finish','ask','files','terminal','watch','studio'] as const
export type AgentAction=typeof agentActions[number]
export type AgentRequest={op:'agent';proposal:string;view?:string}
export type AgentChoice=(AgentRequest&{action:AgentAction})|{op:'files'|'plan'|'watch'|'studio'}|{op:'ask';reply:string}


export const agentGoalLimit=2000
export function validAgentGoal(goal:string){
  return !!goal.trim()&&goal.length<=agentGoalLimit&&goal.isWellFormed()&&
    !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(goal.replace(/[\n\r\t]/g,''))
}
