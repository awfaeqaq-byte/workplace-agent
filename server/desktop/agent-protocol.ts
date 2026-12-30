import type {DesktopObservation,FeedResult} from '../../shared/desktop.ts'

import {agentActions} from '../../shared/desktop-choice.ts'
export {agentActions}
export type AgentCall={action:typeof agentActions[number];target:string}
export type AgentState={page:DesktopObservation;history:{call:AgentCall;result:string}[];feed?:FeedResult;remaining:number}
export type AgentDecide=(state:AgentState,signal:AbortSignal,image?:Buffer,permission?:boolean)=>Promise<AgentCall>
export type AgentContext={
  host?:string;live?:boolean;image?:boolean;promptImage?:boolean
  recent?:{goal:string;result:string}[]
  clarification?:{goal:string;question:string}
}
export type AgentPlan={goal:string;view?:string;image?:true;first:AgentCall;context:AgentContext}
